// 筛：把不合适的店一条一条去掉，并数清楚每条去掉了几家。

import type { FoundPlace } from '../sources/index.ts'
import type { Dropped, PickRequest } from '../types.ts'

/** 评分低于这条线的不要 */
const MIN_RATING = 3.5

type Rule = [reason: keyof Dropped, is_bad: (place: FoundPlace, req: PickRequest) => boolean]

// 从上往下查，碰到第一条不合适的就记在那条头上，所以次序不能乱换。
// 拿不准的（没评分、不知道开没开、没有人均）一律留下，后面用“要小心什么”提醒。
const RULES: Rule[] = [
  ['excluded', (place, req) => req.exclude_ids.includes(place.id)],
  ['not_meal', (place) => !place.is_meal],
  // 今天不营业的，晚点去也没用，所以 any_time 也不留
  ['closed', (place, req) => place.closed_today || (!req.any_time && place.open_now === false)],
  ['low_rating', (place) => place.rating !== null && place.rating < MIN_RATING],
  [
    'over_budget',
    (place, req) =>
      req.budget_max !== null && place.price_avg !== null && place.price_avg > req.budget_max,
  ],
  [
    'avoided',
    (place, req) => {
      const words = [place.name, place.kind, ...place.tags].map((text) => text.toLowerCase())
      return req.avoid.some((bad) => words.some((text) => text.includes(bad.toLowerCase())))
    },
  ],
]

export function filter_places(
  places: FoundPlace[],
  req: PickRequest,
): { kept: FoundPlace[]; dropped: Dropped } {
  const dropped: Dropped = {
    excluded: 0,
    not_meal: 0,
    closed: 0,
    low_rating: 0,
    over_budget: 0,
    avoided: 0,
  }
  const kept = places.filter((place) => {
    const broken = RULES.find(([, is_bad]) => is_bad(place, req))
    if (broken) dropped[broken[0]] += 1
    return !broken
  })
  return { kept, dropped }
}
