// 往外发请求，和把回来的东西一个个值读出来的小函数。高德和 Google 共用。

import { AppError, stop_if_gone } from '../types.ts'

/** 最多等多久，毫秒 */
const TIMEOUT_MS = 8000

export interface HttpRequest {
  method: 'GET' | 'POST'
  url: string
  headers: Record<string, string>
  body: string | null
}

export interface HttpReply {
  status: number
  text: string
}

/**
 * 发一个请求，把回来的原文带回来。不自动重试。label 是给人看的名字，如“高德”。
 * signal 是没人等了的信号：已经来了就不发，发到一半来了就不再等。
 */
export async function ask(
  { method, url, headers, body }: HttpRequest,
  label: string,
  signal?: AbortSignal,
): Promise<HttpReply> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  const stop = signal ? AbortSignal.any([timeout, signal]) : timeout
  let request: Request
  try {
    request = new Request(url, { method, headers, body, signal: stop })
  } catch {
    // 请求头里只有钥匙是外面给的，拼不起来就是它有问题。原始报错里带着钥匙，不能往外说
    throw new AppError('no_key', `${label}：钥匙里有不该有的字（比如中文），看看是不是抄错了`)
  }

  stop_if_gone(signal) // 没人等了还发，就是白花一次额度
  try {
    const response = await fetch(request)
    return { status: response.status, text: await response.text() }
  } catch (error) {
    stop_if_gone(signal)
    const timed_out = error instanceof Error && error.name === 'TimeoutError'
    const reason = timed_out ? `等了 ${TIMEOUT_MS / 1000} 秒没有回话` : '连不上'
    throw new AppError('network', `${label}：${reason}。看看网络通不通，过一会儿再试`, true)
  }
}

/** 把回来的原文读成一个对象，读不成就是对方回的东西看不懂 */
export function read_object({ status, text }: HttpReply, label: string): Record<string, unknown> {
  const value = parse_json(text)
  if (!is_object(value)) {
    // 状态码 500 以上是对方那边临时出了毛病，过一会儿再试有用
    const retry = status >= 500
    throw new AppError('bad_response', `${label}：回的东西看不懂，不是说好的 JSON 格式`, retry)
  }
  return value
}

/** 读不成 JSON 的当 null */
export function parse_json(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** 对方的原话要给人看之前先过这里：里面可能带着我们的钥匙，盖掉；太长的截短 */
export function quote(said: string, ...keys: string[]): string {
  let safe = said
  for (const key of keys) {
    // 钥匙是空的时候不能换，不然每两个字中间都会插进一个 <钥匙>
    if (key === '') continue
    safe = safe.replaceAll(key, '<钥匙>').replaceAll(encodeURIComponent(key), '<钥匙>')
  }
  return safe.slice(0, 200)
}

// ---------- 读一个个值 ----------

// 两家都没写清没有值的时候回什么。没有这个字段、空字符串、空数组、null，下面几个都当没有值

export function as_text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

/** 数字有时候是用字符串给的（高德全是，Google 的钱也是） */
export function as_number(value: unknown): number | null {
  // Number('') 和 Number([]) 都是 0，所以先挑出真的数和有字的字符串
  const number = typeof value === 'number' ? value : Number(as_text(value) ?? NaN)
  return Number.isFinite(number) ? number : null
}

/** 评分、人均这种，不大于 0 的等于没有 */
export function as_positive(value: unknown): number | null {
  const number = as_number(value)
  return number !== null && number > 0 ? number : null
}

export function is_object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 不是对象的当成空对象，这样往里再取什么都是没有值 */
export function as_object(value: unknown): Record<string, unknown> {
  return is_object(value) ? value : {}
}
