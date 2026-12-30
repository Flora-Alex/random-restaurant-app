// 几种 AI 之一：用自己的钥匙去调一个认 OpenAI 那种对话接口格式的服务。
// OpenAI、DeepSeek、通义、Kimi，本机的 Ollama、LM Studio 都认这一种，差别只在地址、型号，和“只回 JSON”怎么要。

import type { OpenAiJson } from '../config.ts'
import { as_object, as_text, is_object, parse_json } from '../sources/ask.ts'
import type { Ask } from './choose.ts'
import { AiFailed } from './failed.ts'
import type { Said } from './index.ts'
import { REPLY_SCHEMA } from './schema.ts'

/** 请求发到哪 */
export interface Endpoint {
  url: string
  /** 给人看的那个地址：不带账号密码，也不带问号后面的，那里有人会放钥匙 */
  shown: string
  /** 地址里写了账号密码。这样的请求发不出去 */
  has_login: boolean
  /** 是不是跑在这台电脑上的 */
  is_local: boolean
}

/**
 * 从人写的基础地址算出真正发到哪。后面接一次 /chat/completions，已经写全了的不再接。
 * 不替人补 /v1：有的服务没有这一段，补了反而不通。
 */
export function find_endpoint(base_url: string): Endpoint {
  const url = new URL(base_url)
  const has_login = url.username !== '' || url.password !== ''
  const path = url.pathname.replace(/\/+$/, '')
  url.pathname = path.endsWith('/chat/completions') ? path : `${path}/chat/completions`
  const is_local = /^(localhost|127(\.\d+){3}|\[::1\])$/.test(url.hostname)
  return { url: url.href, shown: url.origin + url.pathname, has_login, is_local }
}

/**
 * “只回 JSON”怎么要，各家认的不一样，所以由设置来定。
 * 用 json_object 时，有的服务要求提示里出现“JSON”这个词，prompt.ts 里那段规矩写着，改的时候别弄丢。
 */
const JSON_FORMATS: Record<OpenAiJson, object> = {
  object: { response_format: { type: 'json_object' } },
  schema: {
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'verdicts', strict: true, schema: REPLY_SCHEMA },
    },
  },
  none: {},
}

export function ask_openai(
  { url, shown }: Endpoint,
  model: string,
  api_key: string | null,
  json: OpenAiJson,
): Ask {
  return async (system_prompt, question, { signal }) => {
    let request: Request
    try {
      request = new Request(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // 本机的服务多半不要钥匙，没写就不带
          ...(api_key !== null && { Authorization: `Bearer ${api_key}` }),
        },
        // 温度、最多回多少这些都不写：各家认的不一样，写了反而可能被退回来
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: system_prompt },
            { role: 'user', content: question },
          ],
          stream: false, // 等它说完一次给全
          ...JSON_FORMATS[json],
        }),
        signal,
      })
    } catch {
      // 地址前面查过了，拼不起来就是钥匙的事。原始报错里带着钥匙，不往外说
      throw new AiFailed('openai_api_key 里有不该有的字（比如中文），看看是不是抄错了')
    }

    let status: number
    let text: string
    try {
      const response = await fetch(request)
      status = response.status
      text = await response.text()
    } catch {
      throw new AiFailed(`连不上 ${shown}，看看地址对不对、网络通不通、那边开着没有`)
    }
    const reply = parse_json(text)
    if (status < 200 || status > 299) throw explain(status, reply, text)
    return read_reply(reply)
  }
}

function read_reply(reply: unknown): Said {
  if (!is_object(reply)) throw new AiFailed('它回的东西看不懂，不是 JSON。看看地址对不对')
  const choice = Array.isArray(reply.choices) ? reply.choices[0] : undefined
  if (!is_object(choice)) throw new AiFailed('它回的东西里没有回答（choices 是空的）')

  const { content, refusal } = as_object(choice.message)
  const ended = as_text(choice.finish_reason)
  const refused = as_text(refusal)
  if (refused !== null) throw new AiFailed(`它不肯回答。它的原话：${refused}`)
  if (ended === 'content_filter') throw new AiFailed('它不肯回答（content_filter）')
  if (ended === 'length') throw new AiFailed('它的话太长，没说完（length）')

  // 思考的字单独放在 reasoning_content、reasoning 里的，不去读就行；混在正文里的要去掉
  const said = as_text(drop_thinking(as_text(content) ?? ''))
  if (said === null) throw new AiFailed(`它什么都没回（finish_reason：${ended ?? '没说'}）`)
  // 有的本机服务不报停下来的原因，不报就当是正常说完
  return ended === null || ended === 'stop' ? { text: said } : { text: said, cut_off: ended }
}

/** 去掉正文里的 <think>…</think>。里面常有打草稿的 JSON，留着会被当成答案 */
function drop_thinking(text: string): string {
  const parts = text.split('</think>')
  const rest = parts.pop()!
  return parts.map((part) => part.split('<think>')[0]).join('') + rest
}

/** 报错换成一句人话，后面接上它的原话。盖钥匙、限长由 index.ts 来做 */
function explain(status: number, reply: unknown, raw: string): AiFailed {
  const { error, message } = as_object(reply)
  // 多数放在 error.message 里，也有的 error 直接就是一句话，或者放在最外面
  const said = as_text(as_object(error).message) ?? as_text(error) ?? as_text(message)
  // “只回 JSON”的那种要法它不认。光看原话，人想不到是设置里的哪一项
  // 在整个回话里找，不只在 said 里找：有的服务把哪一栏不对写在别的地方。放在原话前面，免得被截掉
  const about_json = [400, 422].includes(status) && raw.includes('response_format')
  const tip = about_json ? '。可以把设置里的 openai_json 换成 schema、object 或 none 试试' : ''
  return new AiFailed(
    `${say_status(status)}${tip}。状态码 ${status}${said ? `，它的原话：${said}` : ''}`,
  )
}

function say_status(status: number): string {
  if (status === 401 || status === 403) return '它不认这把钥匙，或者不让用'
  if (status === 402) return '它的余额不够了'
  if (status === 404) return '它那边没有这个型号，或者地址不对'
  if (status === 429) return '问得太快，或者额度用完了'
  if (status >= 500) return '它那边出了毛病'
  return '它没接这次请求'
}
