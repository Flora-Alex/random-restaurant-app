// 加权随机抽签。种子、候选的店和它们的权重都一样，结果就一定一样，方便回头查“为什么是它”。
// 权重跟“现在”和小本子有关，所以整次推荐要重来，这两样也得一样。

import type { FoundPlace } from '../sources/index.ts'

/** 每调一次给一个 0 到 1 之间的数（取不到 1） */
export type Random = () => number

/** 签筒里的一支签 */
export interface Ticket {
  place: FoundPlace
  score: number
  weight: number
}

/** 先抽几家细看 */
const SHORTLIST_SIZE = 6
/** 细看的这几家里，同一个品类最多几家，免得抽出来全是火锅。品类太笼统（kind_key 是 null）的不限 */
const MAX_SAME_KIND = 2

/**
 * mulberry32：一个很短的公开的随机数算法。
 * 不用 Math.random，因为它不能指定种子，抽过的结果没法重来一遍。
 */
export function make_random(seed: number): Random {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 抽出要细看的几家 */
export function draw_shortlist(tickets: Ticket[], random: Random): Ticket[] {
  // 先按编号排好，结果就不受来源返回次序的影响
  let left = [...tickets].sort((a, b) => (a.place.id < b.place.id ? -1 : 1))
  const drawn: Ticket[] = []
  while (drawn.length < SHORTLIST_SIZE && left.length > 0) {
    const one = draw_one(left, random)
    drawn.push(one)
    left = left.filter((t) => t !== one)

    const kind = one.place.kind_key
    const same_kind = drawn.filter((t) => t.place.kind_key === kind).length
    if (kind !== null && same_kind >= MAX_SAME_KIND) {
      left = left.filter((t) => t.place.kind_key !== kind)
    }
  }
  return drawn
}

/** 从细看的几家里不重复地抽 count 家，不够就有几家算几家 */
export function draw_some(tickets: Ticket[], count: number, random: Random): Ticket[] {
  let left = tickets
  const drawn: Ticket[] = []
  while (drawn.length < count && left.length > 0) {
    const one = draw_one(left, random)
    drawn.push(one)
    left = left.filter((t) => t !== one)
  }
  return drawn
}

/**
 * 抽一家。想象把每家店按权重画成一段线，首尾接起来，随机往上扎一针，扎中哪段就是哪家。
 * 权重大的线段长，更容易扎中。
 */
function draw_one(tickets: Ticket[], random: Random): Ticket {
  const total = tickets.reduce((sum, t) => sum + t.weight, 0)
  let needle = random() * total
  for (const ticket of tickets) {
    needle -= ticket.weight
    if (needle < 0) return ticket
  }
  // 小数加减有极小的误差，万一扎到最末尾外面，就算最后一家
  return tickets[tickets.length - 1]
}
