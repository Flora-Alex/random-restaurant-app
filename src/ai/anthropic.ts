// 几种 AI 之一：用自己的 API 钥匙直接调 Claude 的接口，按量收钱。
// 用的是 Anthropic 官方的开发包，整个项目只有这个文件用它，而且用到时才引入：
// 没跑过 npm install 的人，不开这一种 AI 就碰不到它。

import type Anthropic from '@anthropic-ai/sdk'
import { AiFailed } from './failed.ts'
import type { Ask } from './choose.ts'
import type { Said } from './index.ts'
import { REPLY_SCHEMA } from './schema.ts'

/**
 * 不让开发包自己重试。它重试前会照对面说的秒数干等，人白等不说，
 * 最后只看得到“等太久了”，真的原因（比如问得太快）反而看不到。
 */
const MAX_RETRIES = 0
/** 回话最多多长，思考的也算在里面。正常只用一两千，给宽一点，免得话说到一半被截断 */
const MAX_TOKENS = 16_000

type Sdk = typeof Anthropic

/** 引入开发包。没成的话 Sdk 是 null；要是装了却引入不成（装了一半、装坏了），problem 是原因 */
export async function load_sdk(): Promise<{ Sdk: Sdk | null; problem: string | null }> {
  // 开发包会自己去看 ANTHROPIC_ 开头的环境变量：换一个地址发、多带几个请求头、多打日志。
  // 那些多半是给 Claude Code 设的，不能让这里的钥匙照着它们发到别处去，所以在这个进程里先去掉
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('ANTHROPIC_')) delete process.env[name]
  }
  try {
    return { Sdk: (await import('@anthropic-ai/sdk')).default, problem: null }
  } catch (error) {
    const { code, message } = error as Error & { code?: string }
    // 光看 code 不够：它要用的别的包没装全，也是这个 code。要看找不到的是不是它自己
    const not_installed =
      code === 'ERR_MODULE_NOT_FOUND' && message.startsWith("Cannot find package '@anthropic-ai/sdk'")
    return { Sdk: null, problem: not_installed ? null : message }
  }
}

export function ask_anthropic(Sdk: Sdk, api_key: string, model: string): Ask {
  // 日志关掉：出错的话我们自己说，说之前要先盖掉钥匙
  const client = new Sdk({ apiKey: api_key, maxRetries: MAX_RETRIES, logLevel: 'off' })

  return async (system_prompt, question, { signal, timeout_ms }) => {
    let reply: Anthropic.Beta.BetaMessage
    try {
      reply = await client.beta.messages.create(
        {
          model,
          max_tokens: MAX_TOKENS,
          system: system_prompt,
          messages: [{ role: 'user', content: question }],
          // 这个型号的思考关不掉，深浅用 effort 管。这是个小活，用最浅的
          output_config: { effort: 'low', format: { type: 'json_schema', schema: REPLY_SCHEMA } },
          // 它的安全检查偶尔会误拦。拦下来的，让接口那边自动换一个型号再答一次
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
        },
        { signal, timeout: timeout_ms },
      )
    } catch (error) {
      throw explain(error, Sdk)
    }
    return read_reply(reply)
  }
}

/** 先看它为什么停下来，好好说完了的才读 */
function read_reply({ stop_reason, stop_details, content }: Anthropic.Beta.BetaMessage): Said {
  if (stop_reason === 'refusal') {
    const category = stop_details?.type === 'refusal' ? stop_details.category : null
    throw new AiFailed(`Claude 不肯回答（refusal），类别：${category ?? '没说'}`)
  }
  if (stop_reason === 'max_tokens') {
    throw new AiFailed(`Claude 的回话到了 ${MAX_TOKENS} 的上限（max_tokens）`)
  }
  if (stop_reason === 'schema_enforcement_failed') {
    throw new AiFailed('Claude 回的一直对不上要的格式（schema_enforcement_failed）')
  }
  if (stop_reason !== 'end_turn') {
    throw new AiFailed(`Claude 停下来的原因是 ${stop_reason}`)
  }
  // 前面可能有思考、换型号的记号，正文是最后那一段字
  const last = content.findLast((block) => block.type === 'text')
  if (!last) throw new AiFailed('Claude 什么都没回')
  return { text: last.text }
}

/** 接口报的错换成一句人话，后面接上它的原话。盖钥匙、限长由 index.ts 来做 */
function explain(error: unknown, Sdk: Sdk): AiFailed {
  // 连不上的也算 APIError，所以先看它。超时又是连不上里的一种，再往前放
  if (error instanceof Sdk.APIConnectionTimeoutError) {
    return new AiFailed(`等太久了，Claude 的接口没有回话（${error.message}）`)
  }
  if (error instanceof Sdk.APIConnectionError) {
    return new AiFailed(`连不上 Claude 的接口（${error.message}）`)
  }
  if (!(error instanceof Sdk.APIError)) {
    return new AiFailed(`叫 Claude 的接口时程序自己出了毛病：${(error as Error).message}`)
  }
  return new AiFailed(`Claude 的接口说${say_api_error(error)}。它的原话：${error.message}`)
}

/** 到了花钱的上限，回的也是 429，要靠这两个码才和“问得太快”分得开 */
const SPEND_LIMITS = ['enforced_spend_limit_reached', 'contract_spend_limit_reached']

function say_api_error({ status, errorCode }: InstanceType<Sdk['APIError']>): string {
  if (status === 402 || SPEND_LIMITS.includes(errorCode ?? '')) return '额度用完了'
  if (status === 401) return '钥匙不对'
  if (status === 403) return '不让用'
  if (status === 404) return '没有这个型号，看看设置文件里的 ai_model'
  if (status === 429) return '问得太快了，过一会儿再试'
  if (status !== undefined && status >= 500) return '它那边出了毛病，或者太忙'
  // 到了自己在后台设的月上限，回的也是 400，没有代码能认，只能提醒人看原话
  return status === 400 ? '请求不对，也可能是到了你自己设的月上限' : '这次请求没接'
}
