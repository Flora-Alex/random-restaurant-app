// 用 http 说话的那一层：发网页的文件、查令牌、读请求体、边做边推、把结果包好发回去、起服务。
// 有哪些接口、每个接口做什么，在 server.ts 里。

import { createHash, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname } from 'node:path'
import type { RawRequest } from './params.ts'
import { bad } from './params.ts'
import { is_object, parse_json } from './sources/ask.ts'
import type { ErrorKind, Reply, Step } from './types.ts'
import { AppError, at_step } from './types.ts'

/** 请求体最多多大，字节 */
const MAX_BODY = 64 * 1024
/** 一个请求最多用多久发完，毫秒。发得再慢也不许一直占着 */
const SEND_TIMEOUT_MS = 30_000
/** 其中请求头最多用多久，毫秒。连上了却一个字不说的，早点断开，把连接让给别人 */
const HEADERS_TIMEOUT_MS = 5000
/** 边做边推的时候，隔多久出一声，毫秒。等 AI 可能几十秒没有进展，手机会以为断了 */
const HEARTBEAT_MS = 10_000
/** 同时最多接多少条连接。一个人用不到这么多，再多就是有人在捣乱 */
const MAX_CONNECTIONS = 200

/** 每种错回什么 HTTP 状态码。附近没有合适的店不算出错 */
const STATUS_OF: Record<ErrorKind, number> = {
  no_place: 200,
  bad_args: 400,
  bad_token: 401,
  quota: 429,
  internal: 500,
  network: 502,
  bad_response: 502,
  no_key: 503,
}

/** 跟挑店无关、只在 HTTP 这一层才有的错，状态码要另外说 */
class HttpError extends AppError {
  status: number

  constructor(status: number, message: string) {
    super('bad_args', message)
    this.status = status
  }
}

export interface Call {
  req: IncomingMessage
  res: ServerResponse
  query: URLSearchParams
  /** 对方中途断开的信号 */
  signal: AbortSignal
}

export interface Route {
  method: 'GET' | 'POST'
  run(call: Call): unknown
}

/** /api/hello 回的：现在开没开 AI。网页照它决定显示什么 */
export interface Hello {
  ai: boolean
}

// ---------- 收和发 ----------

/** routes 是有哪些接口，都要带上 token 才进得来 */
export function make_server(routes: Record<string, Route>, token: string): Server {
  const timeouts = {
    requestTimeout: SEND_TIMEOUT_MS,
    headersTimeout: HEADERS_TIMEOUT_MS,
    // 自带的是隔 30 秒才看一次有没有超时的，那样要晚很久才断开，所以让它看得勤一点
    connectionsCheckingInterval: 1000,
  }
  const server = createServer(timeouts, (req, res) => answer(routes, token, req, res))
  server.maxConnections = MAX_CONNECTIONS
  return server
}

async function answer(
  routes: Record<string, Route>,
  token: string,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const url = URL.parse(req.url ?? '', 'http://localhost')
  const path = url?.pathname ?? ''
  const route = routes[path]
  // 每个回应都带上：别去猜文件是什么类型；从这里点链接出去时，别告诉对方是从哪来的
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  // 话还没回完连接就没了：手机锁屏、关掉页面。正在做的停下来，别让 AI 白跑
  const gone = new AbortController()
  res.on('close', () => {
    if (!res.writableFinished) gone.abort()
  })
  try {
    if (is_web_path(path)) return await at_step('发网页', () => send_file(req, res, path))
    const data = await at_step('处理这个请求', () => {
      if (path.startsWith('/api/')) check_token(req, token)
      if (!url || !route) throw new HttpError(404, '没有这个路径')
      only_method(req, res, route.method)
      return route.run({ req, res, query: url.searchParams, signal: gone.signal })
    })
    send(req, res, 200, { ok: true, data })
  } catch (error) {
    if (!(error instanceof AppError)) throw error // at_step 已经都换过了，这里只是让类型说得通
    if (gone.signal.aborted || req.socket.destroyed) return // 对方已经走了，没人听了
    const status = error instanceof HttpError ? error.status : STATUS_OF[error.kind]
    if (error.kind !== 'no_place') {
      // 只记什么时候、哪个接口、哪种错。message 里可能有地址，不认识的路径里可能有任何东西，都不记
      const known_path = route || path === '/' ? path : '不认识的路径'
      console.error(`${new Date().toISOString()} ${req.method} ${known_path} ${status} ${error.kind}`)
    }
    const { kind, message, retry } = error
    send(req, res, status, { ok: false, error: { kind, message, retry } })
  }
}

function only_method(req: IncomingMessage, res: ServerResponse, method: string): void {
  if (req.method === method) return
  res.setHeader('Allow', method)
  throw new HttpError(405, `这个路径要用 ${method}`)
}

function check_token(req: IncomingMessage, token: string): void {
  const given = req.headers.authorization?.match(/^Bearer +(\S+)$/i)?.[1]
  if (given === undefined) {
    throw new AppError('bad_token', '没带令牌。请求头里要有 Authorization: Bearer <令牌>')
  }
  // 普通的比法，前几个字对了会比得久一点，能让人一个字一个字试出来。这个比法不管对错都一样久，
  // 但它要求两边一样长，所以先各算一个固定长度的摘要
  const digest = (text: string) => createHash('sha256').update(text).digest()
  if (!timingSafeEqual(digest(given), digest(token))) {
    throw new AppError('bad_token', '令牌不对')
  }
}

/** 把请求体读成一个 JSON 对象。里面的参数对不对，这里不管 */
export async function read_body(req: IncomingMessage): Promise<RawRequest> {
  const type = req.headers['content-type']?.split(';')[0].trim().toLowerCase()
  if (type !== 'application/json') {
    throw new HttpError(415, '请求体只认 JSON，请求头 Content-Type 要写 application/json')
  }

  const chunks: Buffer[] = []
  let size = 0
  // 太大的不等它传完就回话。默认的做法是一不读了就把连接掐断，那样话就回不出去了
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > MAX_BODY) throw new HttpError(413, `请求体太大，最多 ${MAX_BODY / 1024}KB`)
    chunks.push(chunk)
  }
  const body = parse_json(Buffer.concat(chunks).toString('utf8'))
  if (!is_object(body)) bad('请求体要是一个 JSON 对象，比如 {"lat": 31.2304, "lng": 121.4737}')
  return body
}

/** 对方要边做边推的话，给一个往外推进度的函数；不要就是 undefined */
export function step_pusher({ req, res }: Call): ((step: Step) => void) | undefined {
  if (!req.headers.accept?.includes('text/event-stream')) return undefined
  keep_alive(res)
  return (step) => push(res, 'step', step)
}

/** 推一条进度。第一次推的时候才定下来是边做边推，在那之前出的错照普通的样子回 */
function push(res: ServerResponse, event: 'step' | 'done', data: unknown): void {
  if (!res.headersSent) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
    })
  }
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

/** 隔一会儿推一行冒号开头的注释。对方会跳过它，只是让连接看着还活着 */
function keep_alive(res: ServerResponse): void {
  const timer = setInterval(() => {
    // 第一步都还没推的时候，还没定下来是边做边推，不能抢先开口
    if (res.headersSent && !res.writableEnded) res.write(': 还在做\n\n')
  }, HEARTBEAT_MS)
  res.on('close', () => clearInterval(timer))
}

/** 回最后的结果。已经在边做边推了，就当成最后一条推出去 */
function send(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  reply: Reply<unknown>,
): void {
  if (res.headersSent) {
    push(res, 'done', reply)
    res.end()
    return
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...close_if_unread(req),
  })
  res.end(JSON.stringify(reply))
}

/**
 * 请求体还没收完就回话的，回完把连接关掉，剩下的不收了。
 * 不关的话，对方可以说有 10GB 要发，被拒绝了也照样往里灌，占着家里的带宽。
 */
function close_if_unread(req: IncomingMessage): { Connection?: 'close' } {
  return req.complete ? {} : { Connection: 'close' }
}

// ---------- 网页的文件 ----------

const WEB_FOLDER = new URL('../web/', import.meta.url)

/** 告诉浏览器每种文件是什么。说错了它会不肯用，比如把脚本当成普通的字 */
const FILE_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
}

/**
 * 内容安全策略：告诉浏览器这个页面只许用自己这个地址上的东西，别的一律不许连。
 * 这样就算店名里混进了脚本，也跑不起来、传不出去。
 * 'unsafe-eval' 是 Vue 要的：模板写在网页里，它要在浏览器里现编成代码。
 */
const PAGE_POLICY = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-eval'",
  "style-src 'self'",
  "img-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

function is_web_path(path: string): boolean {
  return path === '/' || path.startsWith('/web/')
}

/** 发 web/ 里的一个文件。里面没有秘密，不要令牌 */
async function send_file(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  only_method(req, res, 'GET')
  const name = path === '/' ? 'index.html' : path.slice('/web/'.length)
  // 不去找“哪些写法会跳到文件夹外面”（.. 有很多种变着花样的写法），只认老实的名字：
  // 英文、数字、横线、点，而且不许点开头。别的一律当没有
  if (!/^([\w-][\w.-]*\/)*[\w-][\w.-]*$/.test(name)) throw new HttpError(404, '没有这个文件')
  let content: Buffer
  try {
    content = await readFile(new URL(name, WEB_FOLDER))
  } catch {
    throw new HttpError(404, '没有这个文件')
  }

  const type = FILE_TYPES[extname(name)] ?? 'text/plain; charset=utf-8'
  res.writeHead(200, {
    'Content-Type': type,
    'Cache-Control': 'no-cache', // 每次都来问一声，改了页面手机上马上就是新的
    ...(type.startsWith('text/html') && { 'Content-Security-Policy': PAGE_POLICY }),
    ...close_if_unread(req),
  })
  res.end(content)
}

// ---------- 起服务 ----------

export interface Address {
  host: string
  port: number
  /** 端口、地址各是用哪个环境变量改的，起不来的时候告诉人 */
  port_env: string
  host_env: string
}

/** 开始听。听上了就把网址交给 on_ready；听不上就说句人话退出 */
export function listen(
  server: Server,
  { host, port, port_env, host_env }: Address,
  on_ready: (url: string) => void,
): void {
  server.on('error', (error: Error & { code?: string }) => {
    const no_host = `这台电脑没有 ${host} 这个地址，看看 ${host_env} 写得对不对`
    const reasons: Record<string, string> = {
      EADDRINUSE: `端口 ${port} 有别的程序在用，用环境变量 ${port_env} 换一个`,
      EADDRNOTAVAIL: no_host,
      ENOTFOUND: no_host,
      EACCES: `端口 ${port} 不让普通程序用，用环境变量 ${port_env} 换一个 1024 以上的`,
    }
    console.error(`服务起不来：${reasons[error.code ?? ''] ?? error.message}`)
    process.exit(1)
  })
  server.listen(port, host, () => {
    const { port: real_port } = server.address() as AddressInfo
    const name = host.includes(':') ? `[${host}]` : host // IPv6 的地址在网址里要用方括号括起来
    on_ready(`http://${name}:${real_port}`)
  })
}

/** 从环境变量里读端口。name 是它叫什么 */
export function read_port(name: string, fallback: number): number {
  const text = process.env[name] || String(fallback)
  const value = Number(text)
  if (!Number.isInteger(value) || value < 0 || value > 65535) {
    bad(`${name} 要是 0 到 65535 之间的整数，收到的是“${text}”`)
  }
  return value
}

/** 起服务之前就出错的，说句人话再退出，不甩一堆报错 */
export async function start_or_quit<T>(work: () => T): Promise<T> {
  try {
    return await at_step('起服务', work)
  } catch (error) {
    console.error(`服务起不来：${(error as Error).message}`)
    process.exit(1)
  }
}

/** 被停掉的时候（Ctrl+C，或者别的程序让它停），先收拾再走 */
export function quit_on_signal(clean_up: () => void): void {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      clean_up()
      console.log('停了')
      process.exit(0)
    })
  }
}
