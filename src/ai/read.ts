// 读 AI 的回话。它不一定听话，所以逐项检查：有一项不合格，这一次就整个不用，不挑着用一半。

import { cut } from '../params.ts'
import { as_object, is_object, parse_json } from '../sources/ask.ts'
import type { AiView } from '../types.ts'
import { AiFailed } from './failed.ts'
import { MAX_LINE_LENGTH, MAX_LINES } from './prompt.ts'

/**
 * 回话最多多少个字。正常的只有一两千字。
 * 下面找 JSON 是一个个括号试过去的，回话太长、括号又多的话会算很久，整个服务都得等着它。
 */
const MAX_REPLY_LENGTH = 20_000

/**
 * codes 是问的时候用的代号，返回的次序和它一样。
 * tidy 把它的原话收拾干净（盖钥匙这些），再放进结果。
 */
export function read_verdicts(
  said: string,
  codes: string[],
  tidy: (text: string) => string,
): AiView[] {
  if (said.length > MAX_REPLY_LENGTH) throw new AiFailed('它回的话太长了')
  const found = find_places(said)
  if (!found) throw new AiFailed('它的回话里找不到说好的 JSON')
  const places = found.map(read_one)

  const ids = places.map(({ id }) => id)
  if (new Set(ids).size !== ids.length || !codes.every((code) => ids.includes(code))) {
    throw new AiFailed('它回的店和问的对不上，少了几家或者重了')
  }
  if (ids.length !== codes.length) throw new AiFailed('它回的店和问的对不上，多了没问过的')

  const to_lines = (lines: string[]) =>
    lines
      .map((line) => cut(tidy(line), MAX_LINE_LENGTH))
      .filter((line) => line !== '')
      .slice(0, MAX_LINES)
  return codes.map((code) => {
    const { id, ...verdict } = places.find((place) => place.id === code)!
    return { ...verdict, why: to_lines(verdict.why), watch_out: to_lines(verdict.watch_out) }
  })
}

function read_one(item: unknown): AiView & { id: string } {
  const { id, fit, veto, enough, why, watch_out } = as_object(item)
  if (typeof id !== 'string') throw new AiFailed('它回的店里有一家没写代号')
  if (typeof fit !== 'number' || !(fit >= 0 && fit <= 1)) {
    throw new AiFailed('它给的 fit 不是 0 到 1 的数')
  }
  if (typeof veto !== 'boolean') throw new AiFailed('它给的 veto 不是 true 或者 false')
  if (typeof enough !== 'boolean') throw new AiFailed('它给的 enough 不是 true 或者 false')
  if (!is_lines(why)) throw new AiFailed('它给的 why 不是一串字')
  if (!is_lines(watch_out)) throw new AiFailed('它给的 watch_out 不是一串字')
  return { id, fit, veto, enough, why, watch_out }
}

function is_lines(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((line) => typeof line === 'string')
}

/**
 * 找出第一个带 places 的完整 JSON 对象，拿出里面的 places。
 * 前后有废话、前面有别的 JSON、用代码块包着，都不碍事：从每个左括号试起，
 * 配得上右括号、读得成 JSON、里面又有 places 的，才是它。
 */
function find_places(text: string): unknown[] | null {
  // 有东西的对象，左括号后面一定是引号。别的左括号不用试，省得一长串括号算很久
  for (const { index: start } of text.matchAll(/\{\s*"/g)) {
    const end = find_end(text, start)
    const { places } = as_object(end === -1 ? null : parse_json(text.slice(start, end + 1)))
    if (Array.isArray(places)) return places
  }
  return null
}

/** 从一个左括号起，找到和它配对的右括号在哪，没有就是 -1。引号里面的括号不算数 */
function find_end(text: string, start: number): number {
  let depth = 0
  let in_quotes = false
  for (let i = start; i < text.length; i++) {
    const char = text[i]
    if (in_quotes) {
      if (char === '\\') i++ // 反斜杠后面那个字不管是什么都跳过，如 \"
      else if (char === '"') in_quotes = false
    } else if (char === '"') in_quotes = true
    else if (char === '{') depth++
    else if (char === '}' && --depth === 0) return i
  }
  return -1
}
