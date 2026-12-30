// 几种 AI 之一：问跑在这台电脑上的模型（Ollama），不花钱，资料也不出这台电脑。
// 不走 sources/ask.ts：那是问地图用的，只等 8 秒，模型要慢得多。

import { as_object, as_text, is_object, parse_json } from '../sources/ask.ts'
import { AiFailed } from './failed.ts'
import type { Ask } from './choose.ts'
import { REPLY_SCHEMA } from './schema.ts'

/**
 * 它一次最多看多少字（按 token 算，提问和回话加在一起）。
 * 默认值官方有三种说法，小的只有两千多，我们的规矩加六家店的资料就差不多满了，装不下的会丢掉，所以写明。
 * 越大越占内存。
 */
const CONTEXT_TOKENS = 8192

export function ask_local(base_url: string, model: string): Ask {
  return async (system_prompt, question, { signal }) => {
    let status: number
    let text: string
    try {
      const response = await fetch(new URL('/api/chat', base_url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: system_prompt },
            { role: 'user', content: question },
          ],
          stream: false, // 等它说完一次给全
          think: false, // 这点小活不用它先想一大段，想了更慢
          format: REPLY_SCHEMA,
          options: { temperature: 0, num_ctx: CONTEXT_TOKENS },
        }),
        signal,
      })
      status = response.status
      text = await response.text()
    } catch {
      throw new AiFailed(`连不上本机的模型 ${base_url}，看看 Ollama 开着没有`)
    }

    const reply = parse_json(text)
    if (status !== 200) throw explain(status, as_text(as_object(reply).error), model)
    if (!is_object(reply)) throw new AiFailed('本机的模型回的东西看不懂，不是 JSON')
    const ended = as_text(reply.done_reason) ?? '没说'
    // 状态码是 200 也不一定说完了，要看这一项
    if (reply.done !== true) {
      throw new AiFailed(`本机的模型没说完（done 不是 true，done_reason：${ended}）`)
    }
    // 有的模型关不掉思考，想的那些在 message.thinking 里，不要
    const { content } = as_object(reply.message)
    const said = as_text(content)
    if (said === null) {
      throw new AiFailed(`本机的模型回的正文是空的（done_reason：${ended}）`)
    }
    return ended === 'stop' ? { text: said } : { text: said, cut_off: ended }
  }
}

function explain(status: number, said: string | null, model: string): AiFailed {
  const words = `状态码 ${status}${said ? `，它的原话：${said}` : ''}`
  if (status === 404) {
    return new AiFailed(`本机没有 ${model} 这个模型，运行 ollama pull ${model} 下载（${words}）`)
  }
  if (status === 503) return new AiFailed(`本机的模型排满了（${words}）`)
  return new AiFailed(`本机的模型出错了（${words}）`)
}
