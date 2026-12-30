// 把后台给的资料变成给人看的字。这里只管怎么说，不碰页面，也不改资料。

/** 420 说成“420 米”，1300 说成“1.3 公里” */
export function say_distance(meters) {
  return meters < 1000 ? `${meters} 米` : `${Number((meters / 1000).toFixed(1))} 公里`
}

/** 走路几分钟。算法和后台的 src/geo.ts 一样：路不是直的，乘 1.3；每分钟走 80 米 */
function walk_minutes(meters) {
  return Math.ceil((meters * 1.3) / 80)
}

const MONEY = { CNY: '元', JPY: '日元' }

/** 店名下面那一行。不知道的那一样整个不写，不写“未知” */
export function say_facts(place) {
  const { kind, distance_m, price_avg, price_level, currency, rating, rating_count } = place
  const facts = [kind, say_distance(distance_m), `走路约 ${walk_minutes(distance_m)} 分钟`]
  if (price_avg !== null) facts.push(`人均 ${price_avg} ${MONEY[currency] ?? currency ?? ''}`.trim())
  else if (price_level !== null) facts.push(`价位 ${price_level} 档（共 4 档）`)
  if (rating !== null) {
    const people = rating_count === null ? '' : `（${rating_count} 人）`
    facts.push(`评分 ${rating.toFixed(1)}${people}`)
  }
  const hours = say_hours(place)
  if (hours !== null) facts.push(hours)
  return facts
}

function say_hours({ source, open_now, closes_at }) {
  // 关着门的店也有 closes_at（今天最后几点关），写“营业到”会让人以为现在开着
  if (!open_now) return null
  if (closes_at !== null) return `营业到 ${closes_at}`
  // 开着却没有关门时间：高德和样例是全天不关；Google 只是没说几点关，不能替它说全天
  return source === 'google' ? null : '全天营业'
}

/** 卡片最下面那行小字的前半段，后半段是用的哪家地图。没开 AI 就不提它 */
export function say_pool({ pool, ai_used }, has_ai) {
  const ai = ai_used ? ' · AI 看过资料' : ' · AI 没看'
  return `找到 ${pool.found} 家，筛完剩 ${pool.kept} 家${has_ai ? ai : ''}`
}

/**
 * AI 对这家店说的话。没让 AI 看就是空的。
 * 后台还没改好的时候，ai 里没有这两栏（那时 AI 的话还混在 place.why 里），也当空的，不能出错。
 */
export function say_ai({ ai }) {
  return { why: ai?.why ?? [], watch_out: ai?.watch_out ?? [] }
}
