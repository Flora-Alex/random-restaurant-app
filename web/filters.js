// 条件：多远、多少钱、不想吃什么。记在这台手机的浏览器里，下次打开还在。
// “这次想吃点什么”不在这里，每次都不一样，不记。

import { say_distance } from './say.js'

const NAME = 'random-restaurant.filters'

/** 范围能选哪几个。null 是自动：后台从 1 公里起，不够再放宽 */
export const RADIUS_CHOICES = [
  { value: null, text: '自动' },
  { value: 500, text: '500 米' },
  { value: 1000, text: '1 公里' },
  { value: 2000, text: '2 公里' },
]

// 预算和不想吃的，存的是框里原来的字，用的时候再读成数和词。
// 不然人刚打到一半，框里的字就被改掉了
const NOTHING_SET = { radius_m: null, budget: '', avoid: '', any_time: false }

export function load_filters() {
  try {
    // 以后要是多加了一项，老手机里存的没有它，就用 NOTHING_SET 里的补上
    return { ...NOTHING_SET, ...JSON.parse(localStorage.getItem(NAME)) }
  } catch {
    return { ...NOTHING_SET }
  }
}

export function save_filters(filters) {
  try {
    localStorage.setItem(NAME, JSON.stringify(filters))
  } catch {
    // 存不下就算了，这一次照样能用
  }
}

/**
 * 变成请求里的那几项。名字要和后台的一模一样，多一个、错一个它都会说不认识。
 * 没开 AI 的时候，“想吃什么”没人看，不带；还要写明不要 AI，不然后台会说一句“这里没有 AI”。
 */
export function to_request(filters, want, has_ai) {
  return {
    radius_m: filters.radius_m,
    budget_max: read_budget(filters.budget),
    avoid: read_words(filters.avoid),
    any_time: filters.any_time,
    ...(has_ai ? { want: want.trim() || null } : { analysis: 'none' }),
  }
}

/** 收起来时露的那一行，如“1 公里内 · 人均不超过 100 · 不吃火锅” */
export function say_filters(filters, want) {
  const budget = read_budget(filters.budget)
  const words = read_words(filters.avoid)
  const parts = [filters.radius_m === null ? '范围自动' : `${say_distance(filters.radius_m)}内`]
  if (budget !== null) parts.push(`人均不超过 ${budget}`)
  if (words.length > 0) parts.push(`不吃${words.join('、')}`)
  if (filters.any_time) parts.push('没开的也算')
  if (want.trim() !== '') parts.push(`想吃“${want.trim()}”`)
  return parts.join(' · ')
}

/** 没填、填了 0 或者负数，都当没有上限 */
function read_budget(text) {
  const budget = Number(text)
  return budget > 0 ? budget : null
}

/** “火锅、烧烤”拆成一个个词。顿号、逗号、空格都认 */
function read_words(text) {
  return text.split(/[\s、,，;；]+/).filter((word) => word !== '')
}
