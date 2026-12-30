// 从 MCP 出去的结果，看的是对面的 AI。Google 的条款没有许可把它普通接口的资料交给 AI，
// 所以设置里没明着打开（ai_sees_google）的话，Google 找来的店只留编号、多远、地图链接，让人自己点开看。
// 命令行和网页是给人看的，不经过这里。

import type { NearbyResult, PickResult, Place } from './types.ts'

const SEE_MAP = '这家是 Google 找来的，资料要点开地图看'
/** 报进度的最后一句里本来有店名，换成这一句 */
export const SETTLED = '定好了一家，资料要点开地图看'
const WHY_HIDDEN =
  'Google 的条款没有许可把它普通接口的资料交给 AI，所以这几家只有编号、距离和地图链接。' +
  '把地图链接给用户，让他点开看。要给，在设置文件里写 ai_sees_google'

/** 写的是留哪几样，不是去掉哪几样：以后 Place 里多了什么，也不会跟着漏出去 */
const KEPT = ['id', 'source', 'distance_m', 'map_url']

function hide(place: Place): object {
  if (place.source !== 'google') return place
  const left = Object.entries(place).map(([name, value]) => {
    if (KEPT.includes(name)) return [name, value]
    // 小红书的链接里就是店名
    if (name === 'links') return [name, { ...value, xiaohongshu: null }]
    return [name, Array.isArray(value) ? [] : null]
  })
  return { ...Object.fromEntries(left), note: SEE_MAP }
}

const notes_of = ({ notes, sources_used }: PickResult | NearbyResult) =>
  sources_used.includes('google') ? [...notes, WHY_HIDDEN] : notes

export function hide_in_pick(result: PickResult): object {
  const { pick, backups, shortlist } = result
  return {
    ...result,
    pick: hide(pick),
    backups: backups.map(hide),
    shortlist: shortlist.map(hide),
    notes: notes_of(result),
  }
}

export function hide_in_nearby(result: NearbyResult): object {
  return { ...result, places: result.places.map(hide), notes: notes_of(result) }
}
