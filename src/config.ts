// 读钥匙和设置。钥匙本身不许出现在任何输出里，外面只能知道“有”还是“没有”。
// 每次用到都现读一遍，改了设置不用重起就算数。写错了的抛错，说清是哪一项，不悄悄当成别的。

import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { cut } from './params.ts'
import { as_text, is_object } from './sources/ask.ts'
import { AppError } from './types.ts'

export interface Keys {
  amap: string | null
  google: string | null
  /** 设置文件读不出来时的一句提醒，没事就是 null */
  problem: string | null
}

/** 放小本子和设置的文件夹。演示、查问题时用 RR_HOME 换到别处，免得弄脏真的 */
export function home_dir(): string {
  return process.env.RR_HOME || join(homedir(), '.random-restaurant')
}

export function config_file(): string {
  return join(home_dir(), 'config.json')
}

/** 设置文件里该写成一段字的那几项 */
const TEXT_SETTINGS = [
  'amap_key', 'google_maps_key', 'api_token', 'ai_model', 'local_ai_model', 'local_ai_url',
  'anthropic_api_key', 'openai_base_url', 'openai_model', 'openai_api_key',
]
/** 设置文件里认得的全部。要加一项设置，这里也要加，不然 status 会说不认识它 */
const KNOWN_SETTINGS = [...TEXT_SETTINGS, 'ai', 'ai_timeout_s', 'ai_sees_google', 'openai_json']

/** 设置文件有什么要提醒的，status 用。都不碍着干活，所以别的命令不说 */
export function config_notes(): string[] {
  const { saved } = read_config()
  const notes: string[] = []
  const strange = Object.keys(saved).filter((name) => !KNOWN_SETTINGS.includes(name))
  if (strange.length > 0) {
    const list = strange.map((name) => cut(name, 40)).join('、')
    notes.push(`设置文件里有几项不认识，是不是名字打错了：${list}`)
  }
  if (others_can_read(config_file())) {
    notes.push(
      '设置文件是放钥匙和令牌的，可是这台电脑上别的账号也读得到。' +
        `在终端里跑这一条，改成只有你自己能读写：chmod 600 ${shell_word(resolve(config_file()))}`,
    )
  }
  return notes
}

/** Windows 上没有这一套权限，看到的数字不作数 */
function others_can_read(file: string): boolean {
  return process.platform !== 'win32' && existsSync(file) && (statSync(file).mode & 0o077) !== 0
}

/** 路径里有空格这一类的，要用引号包起来，抄进终端才是一整个 */
function shell_word(text: string): string {
  return /^[\w./-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`
}

export function load_keys(): Keys {
  const { saved, problem } = read_config()
  // 环境变量优先；空的算没有。两头的空白去掉，不然跟别人回话里带的那把对不上，盖不住
  return {
    amap: as_text(process.env.AMAP_KEY) ?? as_text(saved.amap_key),
    google: as_text(process.env.GOOGLE_MAPS_KEY) ?? as_text(saved.google_maps_key),
    problem,
  }
}

const AI_KINDS = ['off', 'local', 'anthropic', 'openai', 'claude-code'] as const
export type AiKind = (typeof AI_KINDS)[number]

/** openai 那一种，“只回 JSON”怎么要 */
const OPENAI_JSON = ['object', 'schema', 'none'] as const
export type OpenAiJson = (typeof OPENAI_JSON)[number]

/** 没写 ai_timeout_s 的时候，一次最多等 AI 多久，秒。跑在自己电脑上的模型慢，多等一会儿 */
const AI_TIMEOUT_S: Record<AiKind, number> = {
  off: 45,
  local: 60,
  anthropic: 45,
  openai: 45,
  'claude-code': 45,
}
/** 最多能设到多久，秒 */
const MAX_AI_TIMEOUT_S = 120
const AI_MODEL = 'claude-sonnet-5-6'
const LOCAL_AI_URL = 'http://127.0.0.1:11434'

export interface AiSettings {
  /** 用哪一种 AI。没写就是关着：会把店的资料交出去的事，要人自己明着选 */
  kind: AiKind
  timeout_s: number
  /** Google 找来的店，资料给不给 AI 看。它的条款没有许可这么做，所以没写就是不给 */
  sees_google: boolean
  /** 下面两个是 local 用的 */
  local_url: string
  local_model: string | null
  /** 下面两个是 anthropic 用的。钥匙只从设置文件读，不看环境变量 */
  anthropic_api_key: string | null
  anthropic_model: string
  /** 下面四个是 openai 用的，都只从设置文件读。钥匙可以没有：本机的服务多半不要 */
  openai_base_url: string | null
  openai_model: string | null
  openai_api_key: string | null
  openai_json: OpenAiJson
  /** 下面两个是 claude-code 用的。命令在查问题时换成 samples/fake-ai.mjs 那个假的 */
  claude_command: string
  claude_model: string
}

/**
 * AI 的设置。有哪里写得不对就抛错，不许猜一个来用：
 * 把写错的 local 当成别的，人会以为资料没出电脑，其实发出去了。
 * 设置文件整个读不出来的那句提醒由 load_keys 带着，这里不重复说。
 */
export function load_ai_settings(): AiSettings {
  const { saved } = read_config()
  const file = config_file()

  const kind = read_ai_kind(saved.ai, file)
  const timeout_s = saved.ai_timeout_s ?? AI_TIMEOUT_S[kind]
  const is_seconds = typeof timeout_s === 'number' && Number.isInteger(timeout_s)
  if (!is_seconds || timeout_s < 1 || timeout_s > MAX_AI_TIMEOUT_S) {
    bad_setting(`${file} 里的 ai_timeout_s 要是 1 到 ${MAX_AI_TIMEOUT_S} 之间的整数，单位是秒，不带引号`)
  }
  const sees_google = saved.ai_sees_google ?? false
  if (typeof sees_google !== 'boolean') {
    bad_setting(`${file} 里的 ai_sees_google 只能是 true 或者 false，不带引号`)
  }
  const local_url = as_text(saved.local_ai_url) ?? LOCAL_AI_URL
  if (!is_http(local_url)) {
    bad_setting(`${file} 里的 local_ai_url 要是一个 http:// 开头的地址，比如 ${LOCAL_AI_URL}`)
  }

  const openai_base_url = as_text(saved.openai_base_url)
  if (openai_base_url !== null && !is_http(openai_base_url)) {
    bad_setting(`${file} 里的 openai_base_url 要是一个 https:// 或者 http:// 开头的地址，比如 https://api.openai.com/v1`)
  }
  const openai_json = OPENAI_JSON.find((one) => one === (saved.openai_json ?? 'object'))
  if (openai_json === undefined) {
    bad_setting(`${file} 里的 openai_json 只能是 ${OPENAI_JSON.join('、')} 这三种里的一种`)
  }

  const model = as_text(saved.ai_model) ?? AI_MODEL
  return {
    kind,
    timeout_s,
    sees_google,
    local_url,
    local_model: as_text(saved.local_ai_model),
    anthropic_api_key: as_text(saved.anthropic_api_key),
    anthropic_model: model,
    openai_base_url,
    openai_model: as_text(saved.openai_model),
    openai_api_key: as_text(saved.openai_api_key),
    openai_json,
    claude_command: as_text(process.env.RR_AI_COMMAND) ?? 'claude',
    claude_model: as_text(process.env.RR_AI_MODEL) ?? model,
  }
}

function is_http(text: string): boolean {
  return /^https?:$/.test(URL.parse(text)?.protocol ?? '')
}

/** 环境变量优先，空的环境变量算没设。设置文件里写了空的不算没写：多半是写到一半，要说出来 */
function read_ai_kind(saved: unknown, file: string): AiKind {
  const from_env = as_text(process.env.RR_AI)
  const given = from_env ?? saved ?? 'off'
  const kind = AI_KINDS.find((one) => one === given)
  if (kind !== undefined) return kind
  const where = from_env === null ? `${file} 里的 ai` : '环境变量 RR_AI'
  // 不把写错的那个值打出来：说不定是钥匙贴错了地方
  return bad_setting(`${where} 只能是 ${AI_KINDS.join('、')} 这五种里的一种`)
}

function bad_setting(message: string): never {
  throw new AppError('bad_args', message)
}

/** 内部 API 的令牌。设置文件里没有就生成一个存进去，别的设置原样留着 */
export function load_or_make_token(): string {
  const file = config_file()
  const { saved, problem } = read_config()
  // 读不出来的时候不能往里写，会把里面的钥匙盖掉
  if (problem !== null) throw new AppError('internal', `令牌要存在设置文件里，可是它读不出来。先把 ${file} 的格式改对`)

  const old = as_text(saved.api_token)
  if (old !== null) {
    chmodSync(file, 0o600) // 里面有令牌和钥匙，只许自己读写
    return old
  }
  const token = randomBytes(32).toString('hex')
  write_private(file, { ...saved, api_token: token })
  return token
}

/** 把一份数据写成只有自己能读写的 JSON 文件，放在 home_dir 里 */
export function write_private(file: string, data: object): void {
  try {
    mkdirSync(dirname(file), { recursive: true })
  } catch {
    throw bad_folder('建不出来')
  }
  // 先写临时文件再改名，写到一半断电也不会弄丢原来的
  const temp = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
    renameSync(temp, file)
  } catch {
    rmSync(temp, { force: true }) // 没成也别留下临时文件
    throw bad_folder('写不进去')
  }
}

/** 多半是路径写错了，不是程序的毛病，所以说清是哪个文件夹 */
function bad_folder(what: string): AppError {
  const tip = process.env.RR_HOME ? '。看看 RR_HOME 写对了没有' : ''
  return new AppError('bad_args', `放设置的文件夹${what}：${home_dir()}${tip}`)
}

/** 没有设置文件就当是空的；读不出来的，problem 里有一句提醒；该写成字的写成了别的，抛错 */
function read_config(): { saved: Record<string, unknown>; problem: string | null } {
  const file = config_file()
  if (!existsSync(file)) return { saved: {}, problem: null }
  let saved: Record<string, unknown>
  try {
    saved = JSON.parse(readFileSync(file, 'utf8'))
    if (!is_object(saved)) throw new Error('样子不对')
  } catch {
    // 故意不把原始报错带出去：JSON 的报错会附上一小段原文，里面可能正好是钥匙
    return { saved: {}, problem: `设置文件读不出来，这次当它没有。检查一下 ${file} 的格式` }
  }
  // 悄悄当成没写的话，人只看到“没有钥匙”，明明写了，却不知道错在哪
  const wrong = TEXT_SETTINGS.find((name) => typeof (saved[name] ?? '') !== 'string')
  if (wrong !== undefined) bad_setting(`${file} 里的 ${wrong} 要写成带引号的字，像 "${wrong}": "……" 这样`)
  return { saved, problem: null }
}
