// MCP：让同一台电脑上的 Claude Code、Codex 这些 AI 能用这个工具。
// 对方把这个程序当子进程起起来，从标准输入一行一条发 JSON 过来，我们从标准输出一行一条回过去。
// 协议的细节见官方的说明：https://modelcontextprotocol.io。挑店的逻辑都在 engine/ 里。
//
// 最要紧的一条：标准输出上只许有协议的消息。想打点什么给人看，一律用 console.error。
//
// 协议有新老两代，两边都要会：
//   新的（2026-07-28）  没有握手，每个请求自己带着版本和能力
//   老的（四个版本）    先发 initialize 商定一个版本，后面的请求都照它来

import { readFileSync } from 'node:fs'
import { stop_ai } from './ai/call.ts'
import type { Extras } from './engine/pick.ts'
import { nearby, pick } from './engine/pick.ts'
import { hide_in_nearby, hide_in_pick, SETTLED } from './hide-google.ts'
import { load_kit } from './kit.ts'
import type { ParamName, RawRequest } from './params.ts'
import { ACCEPTS, check_names, cut, json_schema } from './params.ts'
import { as_object, is_object } from './sources/ask.ts'
import { get_status } from './status.ts'
import type { Reply } from './types.ts'
import { AppError, at_step } from './types.ts'

const MODERN = '2026-07-28'
/** 老的几个版本，新的在前。版本号就是日期，所以能直接比大小 */
const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

/** 工具列表和自我介绍多久以内不用重新问，毫秒。它们写死在程序里，跑起来以后不会变 */
const CACHE_MS = 60 * 60 * 1000

const SERVER_INFO = {
  name: 'random-restaurant',
  title: '随机饭店',
  version: JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version,
}

// ---------- 说给外面的 AI 听的 ----------
// 它只能从这些字里知道工具怎么用，所以写清三件事：什么时候用、位置怎么给、结果先看哪几栏。

const INSTRUCTIONS =
  '随机饭店：按位置在附近随机挑一家饭店。用户拿不定主意吃什么，用 recommend_restaurant；' +
  '想看附近有哪些、自己比较，用 list_nearby_restaurants；想知道现在用的是不是真的地图，用 service_status。' +
  '抽签由程序来做，你负责把结果讲给用户听。讲的时候只说返回的资料里有的。'

const HOW_TO_LOCATE = `位置怎么给：
- 用户给了坐标，填 lat 和 lng。
- 只说了地方，填 address，带上城市，如“上海人民广场”。
- 都没说，先问用户在哪，不要猜。只有用编的样例数据时可以不给，那时用样例的中心点（上海人民广场）。`

const HOW_TO_READ = `- notes：提醒，要转告用户。里面有“这次用的是编的样例数据，不是真的店”时，一定要告诉用户这些店是编的，去不了。
- where.resolved：照地址查到的是哪里。不管是哪家查到的都会给，用来发现查错了地方：和用户说的对不上，就带上城市再查一次。
- 有的店多一栏 note，写着“这家是 Google 找来的，资料要点开地图看”。这种店只有 id、distance_m 和地图链接，别的都是空的，不是出错，再调一次也一样。照实告诉用户，把地图链接给他点开看；不要猜店名，也没法照用户想吃的来挑。`

const ON_FAILURE =
  'ok 是 false 就是没成，error.message 里写了为什么、接下来能怎么办；error.retry 是 true 的，过一会儿再试一次可能就好。'

interface Tool {
  name: string
  title: string
  description: string
  accepts: ParamName[]
  /** 给客户端的提示：会不会改动什么、会不会跟外面打交道 */
  annotations: Record<string, boolean>
  run(args: RawRequest, extras: Extras): Promise<unknown>
}

const TOOLS: Tool[] = [
  {
    name: 'recommend_restaurant',
    title: '随机挑一家饭店',
    description: `在一个位置附近随机挑一家饭店，附上两家备选。用户说“附近吃什么”“帮我挑一家”“随便找个地方吃饭”的时候用。

${HOW_TO_LOCATE}

随机是程序做的：它按评分、远近、预算、最近抽到过没有算好了机会，再抽签。用户没说想吃什么的时候，直接把 pick 告诉用户，你不要自己再抽一次，也不要换成你觉得更好的那家。

用户明说了想吃什么（如“想吃日料”），抽签的程序听不懂这句话，由你来照顾：
1. pick 正好合要求，就告诉用户是它。
2. 不合，就从 shortlist 里挑一家合要求的，并且说清楚：这家是照用户的要求挑的，不是抽中的那一家。
3. shortlist 里一家都不合，把不合的品类放进 avoid 再调一次，或者用 list_nearby_restaurants 自己找。
不想吃的东西放 avoid，预算放 budget_max，这两样程序听得懂，不用你来挑。

结果在 data 里，先看这几栏：
- pick：定下来的那一家。why 是为什么，watch_out 是要小心什么（如快关门了），都是照资料写的事实；links.map 是地图链接。
- backups：两家备选。
- shortlist：抽出来细看的那几家的资料，pick 和 backups 都在里面。
${HOW_TO_READ}

讲理由只根据返回的资料。资料里没有的不要编，比如招牌菜、味道、环境、要不要排队。值是 null 就是不知道，照实说不知道。

用户不满意：先从 backups 里换一家。还不行，就把已经给过的店的 id 都放进 exclude_ids，再调一次。
每调一次，抽中的那家会记一笔，接下来几天不容易再抽到，所以不要为了试试看反复调。

${ON_FAILURE}`,
    accepts: ACCEPTS.recommend,
    // 会往小本子里记一笔，所以不算只读；只添不改，所以不算破坏
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    async run(args, extras) {
      const kit = load_kit()
      if (kit.ai_sees_google) return pick(args, kit, extras)
      const on_step: Extras['on_step'] = (step, source) =>
        extras.on_step?.(source === 'google' ? { ...step, text: SETTLED } : step)
      return hide_in_pick(await pick(args, kit, { ...extras, on_step }))
    },
  },
  {
    name: 'list_nearby_restaurants',
    title: '列出附近的饭店',
    description: `列出一个位置附近合适的饭店，不挑。用户想看看附近有哪些、想自己比较，或者你要照几个条件对比的时候用。用户只是拿不定主意，想要一个现成的答案，用 recommend_restaurant；它抽出来的都不合用户想吃的，再回来用这个找。

关着门的、评分太低的、超预算的、咖啡甜品酒吧，已经去掉了。

${HOW_TO_LOCATE}

结果在 data 里，先看这几栏：
- places：留下来的店，score 高的在前，最多给 score 最高的 20 家。还有没列出来的，notes 里会说一共有几家。score 是 0 到 1 的底分，由评分、远近、预算、最近抽到过没有算出来，只用来排先后，不是用户打的分；用户打的分是 rating。只有地图链接的那种店 score 是空的，次序还是照底分排的。
- pool：found 是一共找到几家，dropped 是每个原因去掉了几家。
${HOW_TO_READ}

店可能有二十家，挑用户用得上的几家说，不要全念一遍。资料里没有的不要编，值是 null 就是不知道。

${ON_FAILURE}`,
    accepts: ACCEPTS.nearby,
    annotations: { readOnlyHint: true, openWorldHint: true },
    async run(args, extras) {
      const kit = load_kit()
      const result = await nearby(args, kit, extras)
      return kit.ai_sees_google ? result : hide_in_nearby(result)
    },
  },
  {
    name: 'service_status',
    title: '现在什么能用',
    description: `看看现在用的是真的地图，还是编的样例数据。用户问“这个能用吗”“这些店是真的吗”，或者别的工具说没有钥匙的时候用。平时挑店之前不用先调它。

结果在 data 里：
- sources：amap 是高德，管中国大陆；google 是 Google，管别的地方；sample 是编的样例。ready 是能不能用。amap 和 google 的 ready 都是 false 时，给出来的店全是编的，要告诉用户。
- ai：里面自带的那个 AI 能不能用。你自己就是 AI，用不着它，不用跟用户说。
- notebook：小本子里记了几条最近抽到过的店。`,
    accepts: ACCEPTS.status,
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (args) => {
      check_names(Object.keys(args), ACCEPTS.status)
      return get_status()
    },
  },
]

// ---------- 收消息 ----------

/** 协议这一层的错：消息本身不对。店没找到、参数越界这种不算，那些放在工具的结果里回 */
class RpcError extends Error {
  code: number
  data: unknown

  constructor(code: number, message: string, data?: unknown) {
    super(message)
    this.code = code
    this.data = data
  }
}

const BAD_JSON = -32700
const BAD_REQUEST = -32600
const NO_METHOD = -32601
const BAD_PARAMS = -32602
const BROKEN = -32603
const BAD_VERSION = -32022

type Id = string | number

/** 老客户端商定的版本。没人发过 initialize 就是 null */
let agreed: string | null = null
/** 正在做、还没回话的请求。对方要取消的时候，照编号在这里找 */
const working = new Map<Id, AbortController>()

async function on_line(line: string): Promise<void> {
  if (line.trim() === '') return
  let message: unknown
  try {
    message = JSON.parse(line)
  } catch {
    return send(fail(undefined, new RpcError(BAD_JSON, '这一行不是 JSON')))
  }

  if (!Array.isArray(message)) {
    const reply = await on_message(message)
    if (reply) send(reply)
    return
  }
  // 一行里放一批消息，只有 2025-03-26 这一版有，它的前后几版都没有
  if (agreed !== '2025-03-26' || message.length === 0) {
    return send(fail(undefined, new RpcError(BAD_REQUEST, '一行只能放一条消息')))
  }
  const replies = await Promise.all(message.map((one) => on_message(one, true)))
  const said = replies.filter((reply) => reply !== null)
  if (said.length > 0) send(said) // 全是通知的那一批，什么都不回
}

/** 做一条消息，返回要回的话。通知、被取消的请求不用回，是 null */
async function on_message(message: unknown, in_batch = false): Promise<object | null> {
  const { jsonrpc, id, method, params = {} } = as_object(message)
  const is_call = is_object(message) && typeof method === 'string'
  // 有方法没编号的是通知，不管认不认识、写得对不对，都不许回话
  if (is_call && id === undefined) {
    if (method === 'notifications/cancelled' && is_object(params)) {
      working.get(params.requestId as Id)?.abort()
    }
    return null
  }
  // 没方法却带着结果的，是对方在答话。我们从来不问它，不用理
  if (is_object(message) && !is_call && ('result' in message || 'error' in message)) return null

  if (typeof id !== 'string' && !Number.isInteger(id)) {
    return fail(undefined, new RpcError(BAD_REQUEST, '这不是一个完整的请求：要有 id 和 method'))
  }
  const call_id = id as Id
  if (!is_call || jsonrpc !== '2.0') {
    return fail(call_id, new RpcError(BAD_REQUEST, '这不是一个完整的请求：要有 method，jsonrpc 要是 "2.0"'))
  }
  if (working.has(call_id)) {
    // 不带编号回。带着的话，对方会以为是前一个失败了，等前一个真的做完，结果就对不上了
    const which = cut(String(call_id), 40)
    return fail(
      undefined,
      new RpcError(BAD_REQUEST, `编号 ${which} 的请求还没做完，又来了一个同样编号的，后来的这个没有做`),
    )
  }
  if (in_batch && method === 'initialize') {
    return fail(call_id, new RpcError(BAD_REQUEST, 'initialize 要单独发，不能和别的放在一批里'))
  }

  const controller = new AbortController()
  working.set(call_id, controller)
  try {
    if (!is_object(params)) throw new RpcError(BAD_PARAMS, 'params 要是一个对象')
    const result = await answer(method, params, controller.signal)
    return controller.signal.aborted ? null : { jsonrpc: '2.0', id: call_id, result }
  } catch (error) {
    // 取消了的，成没成都不许再为它说话
    if (controller.signal.aborted) return null
    if (error instanceof RpcError) return fail(call_id, error)
    console.error(`${method} 的时候程序自己出了毛病：${(error as Error).name}`)
    return fail(call_id, new RpcError(BROKEN, '程序自己出了毛病'))
  } finally {
    working.delete(call_id)
  }
}

function fail(id: Id | undefined, { code, message, data }: RpcError): object {
  // 消息坏得连编号都读不出来时，老的那几版要写 null，新版是干脆不写
  const known_id = id === undefined && agreed === null ? {} : { id: id ?? null }
  return { jsonrpc: '2.0', ...known_id, error: { code, message, ...(data !== undefined && { data }) } }
}

function send(message: object): void {
  process.stdout.write(JSON.stringify(message) + '\n')
}

// ---------- 答话 ----------

type Params = Record<string, unknown>

// 新版每个请求的 params._meta 里带的三样，斜杠是名字的一部分
const META_VERSION = 'io.modelcontextprotocol/protocolVersion'
const META_ABILITIES = 'io.modelcontextprotocol/clientCapabilities'
const META_CLIENT = 'io.modelcontextprotocol/clientInfo'

async function answer(method: string, params: Params, signal: AbortSignal): Promise<object> {
  const meta = as_object(params._meta)
  say_hello(method, params, meta)
  if (method === 'initialize') return initialize(params)

  const version = version_of(method, meta)
  const is_modern = version === MODERN
  // 新版的每个结果都要写明“做完了”，再带上我们是谁。老版没有这两样
  const complete = (result: object) =>
    is_modern
      ? {
          resultType: 'complete',
          ...result,
          _meta: { 'io.modelcontextprotocol/serverInfo': SERVER_INFO },
        }
      : result
  const cache = is_modern ? { ttlMs: CACHE_MS, cacheScope: 'public' } : {}

  if (method === 'server/discover' && is_modern) {
    return complete({
      // 只写能照新办法用的。老的那几版要先发 initialize，写在这里会让人以为也能逐个请求带着用
      supportedVersions: [MODERN],
      capabilities: { tools: {} },
      instructions: INSTRUCTIONS,
      ...cache,
    })
  }
  if (method === 'ping' && !is_modern) return {}
  if (method === 'tools/list') {
    // 三个工具一次给全，从来没给过“下一页”的记号，所以带着记号来的都不对
    if (params.cursor !== undefined) throw new RpcError(BAD_PARAMS, '没有这一页')
    return complete({ tools: TOOLS.map((tool) => show_tool(tool, version)), ...cache })
  }
  if (method === 'tools/call') return complete(await call_tool(params, meta, version, signal))
  throw new RpcError(NO_METHOD, `没有这个方法：${cut(method, 100)}`)
}

/** 老版的握手。对方要的版本我们会，就用它；不会就回我们会的最新的老版本，由对方决定接不接受 */
function initialize({ protocolVersion }: Params): object {
  if (typeof protocolVersion !== 'string') throw new RpcError(BAD_PARAMS, '要写明 protocolVersion')
  agreed = LEGACY.includes(protocolVersion) ? protocolVersion : LEGACY[0]
  const { title, ...basic } = SERVER_INFO
  return {
    protocolVersion: agreed,
    capabilities: { tools: {} },
    serverInfo: agreed >= '2025-06-18' ? { ...basic, title } : basic, // title 是这一版才有的
    instructions: INSTRUCTIONS,
  }
}

/** 这个请求照哪一版来。带着新版那几样的照新版，不管之前握没握过手 */
function version_of(method: string, meta: Params): string {
  // 不能光看有没有 _meta：老版也用它，放进度标记
  const is_modern =
    method === 'server/discover' || [META_VERSION, META_ABILITIES, META_CLIENT].some((key) => key in meta)
  if (is_modern) {
    const asked = meta[META_VERSION]
    if (typeof asked !== 'string') throw new RpcError(BAD_PARAMS, `params._meta 里少了 ${META_VERSION}`)
    if (asked !== MODERN) {
      throw new RpcError(BAD_VERSION, '不支持这个协议版本', { supported: [MODERN], requested: asked })
    }
    if (!is_object(meta[META_ABILITIES])) {
      throw new RpcError(BAD_PARAMS, `params._meta 里少了 ${META_ABILITIES}`)
    }
    return MODERN
  }
  if (agreed !== null) return agreed
  if (method === 'ping') return LEGACY[0] // 老版在握手之前也许 ping
  throw new RpcError(
    BAD_PARAMS,
    `不知道该照哪一版来：新版要在 params._meta 里带上 ${META_VERSION} 和 ${META_ABILITIES}，老版要先发 initialize`,
  )
}

/** 工具长什么样。老版不认识的字段不给 */
function show_tool({ name, title, description, accepts, annotations }: Tool, version: string): object {
  return {
    name,
    ...(version >= '2025-06-18' && { title }),
    description,
    inputSchema: json_schema(accepts),
    ...(version >= '2025-03-26' && { annotations: { title, ...annotations } }),
  }
}

async function call_tool(
  { name, arguments: args = {} }: Params,
  { progressToken }: Params,
  version: string,
  signal: AbortSignal,
): Promise<object> {
  if (typeof name !== 'string') throw new RpcError(BAD_PARAMS, '要写明用哪个工具：name')
  const tool = TOOLS.find((one) => one.name === name)
  if (!tool) {
    throw new RpcError(
      BAD_PARAMS,
      `没有这个工具：${cut(name, 100)}。有的是：${TOOLS.map((one) => one.name).join('、')}`,
    )
  }
  if (!is_object(args)) throw new RpcError(BAD_PARAMS, 'arguments 要是一个对象')

  // 对方给了标记才能报进度，每报一次数要变大。老得最厉害的那一版没有放话的地方，只报数
  let progress = 0
  const wants_progress = typeof progressToken === 'string' || Number.isInteger(progressToken)
  const on_step: Extras['on_step'] = ({ text }) => {
    if (!wants_progress || signal.aborted) return
    progress++
    const message = version >= '2025-03-26' ? { message: text } : {}
    send({
      jsonrpc: '2.0',
      method: 'notifications/progress',
      params: { progressToken, progress, ...message },
    })
  }

  let reply: Reply<unknown>
  try {
    const data = await at_step('用这个工具', () => tool.run(args, { on_step, signal }))
    reply = { ok: true, data }
  } catch (error) {
    if (!(error instanceof AppError)) throw error // at_step 已经都换过了，这里只是让类型说得通
    const { kind, message, retry } = error
    if (!signal.aborted) console.error(`${tool.name} 没成：${kind}`) // message 里可能有地址，不打
    reply = { ok: false, error: { kind, message, retry } }
  }
  return {
    content: [{ type: 'text', text: JSON.stringify(reply) }],
    ...(version >= '2025-06-18' && { structuredContent: reply }),
    // 附近没有合适的店不是工具坏了
    isError: !reply.ok && reply.error.kind !== 'no_place',
  }
}

let said_hello = false

/** 对方发来的第一个请求记一行在标准错误上：接不上的时候，先看它说的是哪一版 */
function say_hello(method: string, params: Params, meta: Params): void {
  if (said_hello && method !== 'initialize') return
  said_hello = true
  const client = method === 'initialize' ? params.clientInfo : meta[META_CLIENT]
  const { name, version } = as_object(client)
  const asked = method === 'initialize' ? params.protocolVersion : meta[META_VERSION]
  // 都是对方自己报的，先截短、去掉控制符再打
  const tidy = (value: unknown) => cut(String(value ?? '没说'), 60).replace(/\p{Cc}/gu, ' ')
  console.error(`连上了：${tidy(name)} ${tidy(version)}，先发的是 ${tidy(method)}，要的协议版本 ${tidy(asked)}`)
}

// ---------- 起和停 ----------

/** 对方走了就停：正在跑的 AI 一起停掉，没做完的不记小本子 */
function quit(): void {
  stop_ai()
  process.exit(0)
}

// 自己按换行切，不用自带的 readline：它把另外几种少见的换行符也当换行，会把一条消息切成两半
let rest = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk: string) => {
  const lines = (rest + chunk).split('\n')
  rest = lines.pop()! // 最后一段还没等到换行，留着和下一次的接起来
  for (const line of lines) void on_line(line)
})
process.stdin.on('end', quit)
process.stdout.on('error', quit) // 对方已经不收了
process.on('SIGINT', quit)
process.on('SIGTERM', quit)
