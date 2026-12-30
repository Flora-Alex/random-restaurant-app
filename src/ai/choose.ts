// 照设置选用哪一种 AI。命令行、内部 API、MCP 都从这里拿，不各选各的。
// 喂什么、怎么读回话，几种都是同一套（index.ts），不一样的只是把话交给谁。

import type { AiKind, AiSettings, Keys } from '../config.ts'
import { ask_anthropic, load_sdk } from './anthropic.ts'
import { analyze_by_claude_code, check_claude_code } from './claude-code.ts'
import { AiFailed } from './failed.ts'
import type { Analyze, Said } from './index.ts'
import { analyze_with, tidy_words } from './index.ts'
import type { Line } from './line.ts'
import { make_line } from './line.ts'
import { ask_local } from './local.ts'
import { ask_openai, find_endpoint } from './openai.ts'

/** 把话交给一种 AI，拿回它说的。没成就抛 AiFailed。signal 来了（人走了、时间到了）就停 */
export type Ask = (
  system_prompt: string,
  question: string,
  limits: { signal: AbortSignal; timeout_ms: number },
) => Promise<Said>

/** 发个请求就能问的几种。claude-code 要起进程，自己另有一套排队和限时 */
type Asked = Exclude<AiKind, 'off' | 'claude-code'>

/** 同时最多叫几个。跑在自己电脑上的模型一次只叫一个，两个一起跑会互相拖慢 */
const LINES: Record<Asked, Line> = {
  local: make_line(1),
  anthropic: make_line(2),
  openai: make_line(2),
}

/** 照设置选一种。关着就没有 */
export function choose_ai(settings: AiSettings, keys: Keys): Analyze | undefined {
  const { kind } = settings
  const secrets = secrets_in(settings, keys)
  if (kind === 'off') return undefined
  if (kind === 'claude-code') return analyze_by_claude_code(settings, secrets)
  const get_ready = async () => {
    const { ask, lacks } = await prepare(kind, settings)
    if (ask === null) throw new AiFailed(lacks)
    return ask
  }
  return make_analyze(get_ready, LINES[kind], settings.timeout_s * 1000, secrets)
}

export interface AiStatus {
  kind: AiKind
  /** 该配的配齐了没有。钥匙对不对、登没登录、Ollama 开没开着，要真的问一次才知道，这里不查 */
  ready: boolean
  model: string | null
  /** 用不了的原因 */
  problem: string | null
  /** 上面几样连成的一句话，给人看的 */
  say: string
}

/** 现在选的是哪种、什么型号、还缺什么。不会真的去问 AI */
export async function ai_status(settings: AiSettings, keys: Keys): Promise<AiStatus> {
  const { kind } = settings
  if (kind === 'off') {
    return { kind, ready: false, model: null, problem: null, say: '关着（设置里的 ai 是 off，或者没写）' }
  }
  const { lead, model, problem, unsure } = await look_at(kind, settings, secrets_in(settings, keys))
  const parts = [lead, model !== null && `型号 ${model}`, problem === null ? '能用' : `用不了：${problem}`]
  const say = parts.filter(Boolean).join('，') + (problem === null ? `（${unsure}）` : '')
  return { kind, ready: problem === null, model, problem, say }
}

/** 不许出现在话里的几把钥匙 */
function secrets_in({ anthropic_api_key, openai_api_key }: AiSettings, { amap, google }: Keys): string[] {
  return [amap, google, anthropic_api_key, openai_api_key].filter((key) => key !== null)
}

interface Look {
  lead: string
  model: string | null
  problem: string | null
  /** 哪些要真的问一次才知道 */
  unsure: string
}

async function look_at(
  kind: Exclude<AiKind, 'off'>,
  settings: AiSettings,
  secrets: string[],
): Promise<Look> {
  if (kind === 'claude-code') {
    const { claude_command: command, claude_model: model } = settings
    const { version, problem } = await check_claude_code(settings, secrets)
    const lead = `用这台电脑上登录着的 Claude Code，命令 ${command}${version === null ? '' : `，版本 ${version}`}`
    return { lead, model, problem, unsure: '登没登录要真的问一次才知道' }
  }
  const { lacks } = await prepare(kind, settings)
  const problem = lacks === null ? null : tidy_words(lacks, secrets)
  if (kind === 'anthropic') {
    const lead = '用自己的 API 钥匙调 Claude 的接口'
    return { lead, model: settings.anthropic_model, problem, unsure: '钥匙对不对要真的问一次才知道' }
  }
  if (kind === 'openai') {
    const { openai_base_url: base, openai_model: model, openai_api_key: key } = settings
    const endpoint = base === null ? null : find_endpoint(base)
    const lead = `用认 OpenAI 那种格式的接口${endpoint === null ? '' : `（${endpoint.shown}）`}`
    const no_key = endpoint?.is_local ? '本机的服务一般不要钥匙' : '没写钥匙，外面的服务一般要'
    const unsure =
      key === null
        ? `${no_key}；连不连得上要真的问一次才知道`
        : '钥匙对不对、有没有这个型号，要真的问一次才知道'
    return { lead, model, problem, unsure }
  }
  const { origin } = new URL(settings.local_url) // origin 里没有账号密码
  return {
    lead: `用跑在这台电脑上的模型（${origin}）`,
    model: settings.local_model,
    problem,
    unsure: '它开没开着、型号下没下载，要真的问一次才知道',
  }
}

/** 东西齐不齐：齐了就给一个能问的，不齐就说缺什么 */
async function prepare(
  kind: Asked,
  settings: AiSettings,
): Promise<{ ask: Ask; lacks: null } | { ask: null; lacks: string }> {
  if (kind === 'anthropic') {
    const { anthropic_api_key: key, anthropic_model } = settings
    const { Sdk, problem } = await load_sdk()
    if (key !== null && Sdk) return { ask: ask_anthropic(Sdk, key, anthropic_model), lacks: null }
    const lacks = [
      key === null && '还没有钥匙，写进设置文件的 anthropic_api_key',
      !Sdk && '要用 Claude 的接口，先在项目文件夹里运行 npm install；开着服务的话，装完重起一次',
      problem !== null && `开发包装是装了，可是引入不成，原因：${problem}`,
    ].filter(Boolean)
    return { ask: null, lacks: lacks.join('；') }
  }

  if (kind === 'openai') {
    const { openai_base_url: base, openai_model: model, openai_api_key: key, openai_json } = settings
    const endpoint = base === null ? null : find_endpoint(base)
    if (endpoint !== null && !endpoint.has_login && model !== null) {
      return { ask: ask_openai(endpoint, model, key, openai_json), lacks: null }
    }
    const lacks = [
      endpoint === null && '还没写接口的地址，写进设置文件的 openai_base_url',
      endpoint?.has_login && '设置文件的 openai_base_url 里不要带账号密码，钥匙写进 openai_api_key',
      model === null && '还没写用哪个型号，写进设置文件的 openai_model',
    ].filter(Boolean)
    return { ask: null, lacks: lacks.join('；') }
  }

  const { local_url, local_model } = settings
  const { origin, href } = new URL(local_url)
  if (href !== `${origin}/`) {
    const lacks =
      `设置文件的 local_ai_url 只写到端口为止，像 ${origin} 这样，` +
      '不要带账号密码，后面也不要有别的'
    return { ask: null, lacks }
  }
  if (local_model === null) {
    return { ask: null, lacks: '还没写用哪个型号，写进设置文件的 local_ai_model' }
  }
  return { ask: ask_local(origin, local_model), lacks: null }
}

/** get_ready 是临到要问的时候才叫的：没要 AI 的那些次，不用白白去引入开发包 */
function make_analyze(
  get_ready: () => Promise<Ask>,
  line: Line,
  timeout_ms: number,
  secrets: string[],
): Analyze {
  return (question, gone) => {
    // 排队的时间也算在里面
    const clock = AbortSignal.timeout(timeout_ms)
    const signal = gone ? AbortSignal.any([gone, clock]) : clock

    const ask_in_turn = async (system_prompt: string, text: string): Promise<Said> => {
      const ask = await get_ready()
      await line.take_turn(timeout_ms, gone)
      try {
        signal.throwIfAborted()
        return await stop_waiting(ask(system_prompt, text, { signal, timeout_ms }), signal)
      } catch (error) {
        if (clock.aborted && !gone?.aborted) {
          throw new AiFailed(`等了 ${timeout_ms / 1000} 秒没有回话`)
        }
        throw error
      } finally {
        line.give_turn()
      }
    }
    return analyze_with(ask_in_turn, question, secrets)
  }
}

/** 时间到了就不等了，哪怕对方不理停下来的信号 */
function stop_waiting<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((done, fail) => {
    const give_up = () => fail(signal.reason)
    signal.addEventListener('abort', give_up, { once: true })
    work.then(done, fail).finally(() => signal.removeEventListener('abort', give_up))
  })
}
