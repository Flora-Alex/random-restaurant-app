// 让 AI 看资料写理由：问它、读它的回话。话交给谁照设置来，在 choose.ts 里选，这里不管。
// 最要紧的一条：AI 出什么事都不能让整次推荐失败，大不了这次不用它。

import { quote } from '../sources/ask.ts'
import type { AiView } from '../types.ts'
import { AiFailed } from './failed.ts'
import type { Question } from './prompt.ts'
import { build_question, code_of, SYSTEM_PROMPT } from './prompt.ts'
import { read_verdicts } from './read.ts'

export interface Analysis {
  /** 每家店一份，和给它的次序一样。没用上就是 null */
  verdicts: AiView[] | null
  /** 没用上时的一句说明，用上了就是 null */
  note: string | null
}

/**
 * 怎么叫 AI。引擎自己不认识任何一种 AI，要由入口把这个函数递给它，没递就是没有 AI。
 * signal 来了就把正在跑的 AI 停掉。要不要接着往下走，由叫它的那边看。
 */
export type Analyze = (question: Question, signal?: AbortSignal) => Promise<Analysis>

/** 它回的话 */
export interface Said {
  text: string
  /** 没有正常说完的，它自己说的原因，如 length（地方不够了）。话读不懂的时候一起说出来，好查 */
  cut_off?: string
}

/** 没用上 AI 时，说明里都有这半句 */
export const BY_RULES = '理由是程序按规则写的'

/**
 * 把这几家店的资料拼成话，用 ask 问出去，再把回话读成一家一份。各种 AI 只有 ask 不一样。
 * keys 是要从它的话里盖掉的钥匙。
 */
export async function analyze_with(
  ask: (system_prompt: string, question: string) => Promise<Said>,
  question: Question,
  keys: string[],
): Promise<Analysis> {
  const tidy = (text: string) => tidy_words(text, keys)
  let cut_off: string | undefined
  try {
    const said = await ask(SYSTEM_PROMPT, build_question(question))
    cut_off = said.cut_off
    const codes = question.candidates.map((_, i) => code_of(i))
    const verdicts = read_verdicts(said.text, codes, tidy)
    // 划掉的意思是“和明说的要求冲突”。没提过要求就谈不上冲突，
    // 这时还划，多半是店名里夹带的话把它带偏了，不理它
    if (question.want === null) for (const verdict of verdicts) verdict.veto = false
    return { verdicts, note: null }
  } catch (error) {
    // 连程序自己的毛病也在这里接住，店已经抽好了，不能因为 AI 这一步就不给人看
    const reason =
      error instanceof AiFailed ? error.message : `程序自己出了毛病：${(error as Error).message}`
    const why_cut = cut_off === undefined ? '' : `，它说停下来的原因是 ${cut_off}`
    return { verdicts: null, note: `AI 这次没用上（${tidy(reason + why_cut)}），${BY_RULES}` }
  }
}

/** 外面来的字往外说之前收拾一下：盖钥匙、限长，换行和看不见的控制符换成空格，免得搅乱屏幕 */
export function tidy_words(text: string, keys: string[]): string {
  return quote(text, ...keys).replace(/[\s\p{Cc}]+/gu, ' ').trim()
}
