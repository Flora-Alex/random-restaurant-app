// 底分：每家店值不值得去，算成一个 0 到 1 的数。抽签时分高的更容易中，但不保证中。
// 觉得抽出来的店不对味，就来调下面这些数。

import type { Entry } from '../notebook.ts'
import type { Place } from '../types.ts'

/** 底分里评分占多少、距离占多少，加起来是 1 */
const RATING_SHARE = 0.6
const DISTANCE_SHARE = 0.4

/** 没有评分的店，评分这一项给多少 */
const NO_RATING_SCORE = 0.35
/** 一家普通的店大概几分。打分的人少的时候，把评分往这个数拉一拉 */
const AVERAGE_RATING = 4.2
/** 拉的力气：相当于先垫了 20 个人打平均分 */
const AVERAGE_WEIGHT = 20
/** 不知道多少人打分时，店自己的评分占八成，平均水平占两成 */
const OWN_RATING_SHARE = 0.8
/** 几分算 0，再往上几分算满：3.5 是 0，5 是 1 */
const RATING_ZERO = 3.5
const RATING_SPAN = 1.5

/** 距离分在“半径的 1.25 倍”那么远才降到 0，所以半径边上的店还有点机会 */
const DISTANCE_STRETCH = 1.25
/** 距离分最低给多少 */
const MIN_DISTANCE_SCORE = 0.2

/** 人均在预算的七成以内不扣分 */
const CHEAP_ENOUGH = 0.7
/** 人均正好顶到预算时，乘上多少 */
const AT_BUDGET_SCORE = 0.6

/** 几天内抽到过就乘上多少，免得老是同一家。近的写前面 */
const FRESHNESS = [
  { days: 3, score: 0.2 },
  { days: 14, score: 0.6 },
]

/** 偏心程度：越大越偏向底分高的店，也就越不随机。改成 0 就是每家机会一样 */
const FAVOR_GOOD_POWER = 2
/** 底分再低也按这个数算，不让哪家店完全没机会 */
const MIN_SCORE = 0.02

/** AI 觉得完全不合适（fit 是 0）的店，权重还留多少。留一点，不让 AI 一票定生死 */
const LEFT_WHEN_UNFIT = 0.05
/** AI 给的分乘几次方。越大，它看好的和不看好的差得越开。现在 0.9 分的机会大约是 0.45 分的三倍半 */
const FIT_POWER = 2
/**
 * 没说想吃什么的时候，AI 给的分低于这个数就按这个数算。没提要求，它最多能说哪家一般，说不出哪家不合。
 * 不设这个底，店名里夹带的话要是把它带偏了（一家给 1 分，别家都给 0 分），那一家就几乎一定被抽中。
 * 试过 0.3，那一家 10 次里还是中 7 次；0.6 的话，它的机会大约是别家的两倍半，六家里中它的机会降到三成多
 */
const MIN_FIT_WITHOUT_WANT = 0.6

const DAY_MS = 24 * 60 * 60 * 1000

export interface ScoreContext {
  /** 这次实际用的半径 */
  radius_m: number
  budget_max: number | null
  /** 小本子里的记录 */
  history: Entry[]
  now: Date
}

export function score_of(place: Place, ctx: ScoreContext): number {
  const base = RATING_SHARE * rating_score(place) + DISTANCE_SHARE * distance_score(place, ctx)
  return base * price_score(place, ctx) * freshness_score(place, ctx)
}

/** 底分变成抽签的权重。平方一下，好店和一般的店差距会拉开 */
export function weight_of(score: number): number {
  return Math.max(score, MIN_SCORE) ** FAVOR_GOOD_POWER
}

/** AI 看过以后，权重再乘上它给的分：fit 是 1 不变，越低剩得越少。has_want 是这次说没说想吃什么 */
export function weight_with_fit(weight: number, fit: number, has_want: boolean): number {
  const used = has_want ? fit : Math.max(fit, MIN_FIT_WITHOUT_WANT)
  return weight * (LEFT_WHEN_UNFIT + (1 - LEFT_WHEN_UNFIT) * used ** FIT_POWER)
}

function rating_score({ rating, rating_count }: Place): number {
  if (rating === null) return NO_RATING_SCORE
  const pulled =
    rating_count === null
      ? OWN_RATING_SHARE * rating + (1 - OWN_RATING_SHARE) * AVERAGE_RATING
      : (rating * rating_count + AVERAGE_RATING * AVERAGE_WEIGHT) / (rating_count + AVERAGE_WEIGHT)
  return Math.min(1, Math.max(0, (pulled - RATING_ZERO) / RATING_SPAN))
}

function distance_score(place: Place, ctx: ScoreContext): number {
  return Math.max(MIN_DISTANCE_SCORE, 1 - place.distance_m / (DISTANCE_STRETCH * ctx.radius_m))
}

function price_score(place: Place, ctx: ScoreContext): number {
  if (ctx.budget_max === null || place.price_avg === null) return 1
  const used = place.price_avg / ctx.budget_max
  if (used <= CHEAP_ENOUGH) return 1
  // 从七成到十成，分数从 1 直线降到 0.6
  return 1 - ((used - CHEAP_ENOUGH) / (1 - CHEAP_ENOUGH)) * (1 - AT_BUDGET_SCORE)
}

function freshness_score(place: Place, ctx: ScoreContext): number {
  // 只看“现在”之前的记录：“现在”可以被定在过去，那之后的事就当还没发生。
  // 正好等于“现在”的也不算，这样把时间定住，同一个种子可以一遍一遍重来
  const ages = ctx.history
    .filter((entry) => entry.id === place.id)
    .map((entry) => (ctx.now.getTime() - Date.parse(entry.at)) / DAY_MS)
    .filter((days) => days > 0)
  const latest = Math.min(...ages) // 一条都没有时是无穷大，下面自然一档都不中
  return FRESHNESS.find(({ days }) => latest <= days)?.score ?? 1
}
