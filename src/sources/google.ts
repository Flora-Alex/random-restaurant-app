// Google 来源，管大陆以外。用的是 Places API (New) 的 Nearby Search，查地址用 Text Search。

import { distance_m } from '../geo.ts'
import type { Geocoder } from '../geocode.ts'
import type { Hours } from '../hours.ts'
import { local_minutes, say_now, to_clock, UNKNOWN } from '../hours.ts'
import { is_bare_company } from '../meal.ts'
import { AppError } from '../types.ts'
import type { HttpReply, HttpRequest } from './ask.ts'
import {
  as_number,
  as_object,
  as_positive,
  as_text,
  ask,
  is_object,
  parse_json,
  quote,
  read_object,
} from './ask.ts'
import type { FoundPlace, RealSource, SearchQuery } from './index.ts'

/** 要它回哪些字段。它按最贵的那个字段收钱，别加 dineIn、takeout、reviews 这一类 */
const FIELDS = [
  'places.id',
  'places.displayName',
  'places.shortFormattedAddress',
  'places.location',
  'places.primaryType',
  'places.primaryTypeDisplayName',
  'places.businessStatus',
  'places.googleMapsUri',
  'places.utcOffsetMinutes',
  'places.rating',
  'places.userRatingCount',
  'places.priceLevel',
  'places.priceRange',
  'places.currentOpeningHours.openNow',
  'places.currentOpeningHours.nextCloseTime',
  'places.currentOpeningHours.nextOpenTime',
]

/** 主业是这些的不算正餐。发请求时就不要它们，省得占掉那 20 个名额 */
const NOT_MEAL_TYPES = [
  // 咖啡、茶、果汁
  'cafe', 'cat_cafe', 'coffee_roastery', 'coffee_shop', 'coffee_stand', 'dog_cafe', 'juice_shop',
  'tea_house',
  // 烘焙和甜品
  'acai_shop', 'bagel_shop', 'bakery', 'cake_shop', 'candy_store', 'chocolate_factory',
  'chocolate_shop', 'confectionery', 'dessert_shop', 'dessert_restaurant', 'donut_shop',
  'ice_cream_shop', 'pastry_shop',
  // 酒吧。bar_and_grill、gastropub 能吃正餐，故意不在这里
  'bar', 'beer_garden', 'brewery', 'brewpub', 'cocktail_bar', 'hookah_bar', 'irish_pub',
  'lounge_bar', 'pub', 'sports_bar', 'wine_bar', 'winery',
]

const PRICE_LEVELS: Record<string, number> = {
  PRICE_LEVEL_INEXPENSIVE: 1,
  PRICE_LEVEL_MODERATE: 2,
  PRICE_LEVEL_EXPENSIVE: 3,
  PRICE_LEVEL_VERY_EXPENSIVE: 4,
}

/** 一次最多回几家，官方的上限 */
const MAX_RESULTS = 20

/** 关门还在 18 小时以后的，不算今天关门 */
const TODAY_MINUTES = 18 * 60

export function make_google(key: string): RealSource {
  return {
    name: 'google',
    requests: (query) => build_requests(query, key),
    remind: () => [],
    read: (reply, query) => to_places(read_reply(reply, key), query),

    async search(query, signal) {
      // 一次最多回 20 家，又不能翻页，所以按热度、按远近各问一次，合到一起
      const answers = await Promise.allSettled(
        build_requests(query, key).map(async (request) =>
          read_reply(await ask(request, 'Google', signal), key),
        ),
      )
      const lists = answers.filter((answer) => answer.status === 'fulfilled').map((a) => a.value)
      const failed = answers.filter((answer) => answer.status === 'rejected').map((a) => a.reason)
      // 不是我们自己抛的错，是程序有毛病，不能当成“有一次没成”盖过去
      const bug = failed.find((reason) => !(reason instanceof AppError))
      if (bug) throw bug

      const places = to_places(lists.flat(), query)
      // 一次没成、另一次是 0 家，也算失败：没问全，不能说“这附近一家店都没有”
      if (failed.length > 0 && places.length === 0) throw failed[0]
      return {
        places,
        notes: failed.map(
          (reason: AppError) => `问了 Google 两次，有一次没成（${reason.message}），店可能不全`,
        ),
        more: failed.length === 0 && lists.every((list) => list.length >= MAX_RESULTS),
        local_now: read_local_now(lists.flat(), query.now),
      }
    },
  }
}

// ---------- 发出去的 ----------

/** 两个请求，只有排法不同：先热度，后远近 */
function build_requests({ lat, lng, radius_m }: SearchQuery, key: string): HttpRequest[] {
  return ['POPULARITY', 'DISTANCE'].map((rankPreference) => ({
    method: 'POST',
    url: 'https://places.googleapis.com/v1/places:searchNearby',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': key,
      'X-Goog-FieldMask': FIELDS.join(','), // 逗号后面不许有空格
    },
    body: JSON.stringify({
      includedTypes: ['restaurant'],
      excludedPrimaryTypes: NOT_MEAL_TYPES,
      maxResultCount: MAX_RESULTS,
      rankPreference,
      languageCode: 'zh-CN',
      locationRestriction: {
        circle: { center: { latitude: lat, longitude: lng }, radius: radius_m },
      },
    }),
  }))
}

// ---------- 读回来的 ----------

/** 看 Google 说成没成，成了就拿出那一串店（还是它的样子） */
function read_reply(reply: HttpReply, key: string): unknown[] {
  if (reply.status !== 200) throw read_error(reply, key)
  const { places } = read_object(reply, 'Google')
  return Array.isArray(places) ? places : [] // 附近一家都没有时，它连 places 都不回
}

function read_error({ status, text }: HttpReply, key: string): AppError {
  // 出错时回的不一定是 JSON，看不懂原话就算了，状态码已经够分清是哪种错
  const message = as_text(as_object(as_object(parse_json(text)).error).message) ?? '没说原因'
  const said = `它的原话：${quote(message, key)}`

  if (status === 429) return new AppError('quota', 'Google 的额度用完了，或者问得太快，过一会儿再试', true)
  if (status === 400 && /api[ _]?key/i.test(message)) {
    return new AppError('no_key', `Google 的钥匙不对。${said}`)
  }
  if (status === 400) return new AppError('bad_args', `Google 说请求的参数不对。${said}`)
  if (status === 403) {
    return new AppError(
      'no_key',
      `Google 的钥匙没有权限，可能是没开 Places API (New)，或者项目没开计费。${said}`,
    )
  }
  // 500 以上是它那边临时出了毛病，过一会儿再试有用
  return new AppError('bad_response', `Google 那边出错了，状态码 ${status}。${said}`, status >= 500)
}

/** Google 的一串店变成我们的样子。两次问到的会有重的，按编号只留先来的 */
function to_places(found: unknown[], query: SearchQuery): FoundPlace[] {
  const places = new Map<string, FoundPlace>()
  for (const item of found) {
    const place = to_place(as_object(item), query)
    if (place && !places.has(place.id)) places.set(place.id, place)
  }
  return [...places.values()]
}

/** 写进了掩码的字段也可能不回，所以每一项都要先过一遍 as_text 这几个 */
function to_place(item: Record<string, unknown>, query: SearchQuery): FoundPlace | null {
  // 永久关闭的、还没开业的，不算找到
  const status = as_text(item.businessStatus)
  if (status === 'CLOSED_PERMANENTLY' || status === 'FUTURE_OPENING') return null

  const id = as_text(item.id)
  const name = as_text(as_object(item.displayName).text)
  const location = as_object(item.location)
  const lat = as_number(location.latitude)
  const lng = as_number(location.longitude)
  // 没有编号、店名或位置的，没法推荐给人，跳过
  if (id === null || name === null || lat === null || lng === null) return null

  const type = as_text(item.primaryType)
  const place: FoundPlace = {
    id: `google:${id}`,
    source: 'google',
    name,
    kind: as_text(as_object(item.primaryTypeDisplayName).text) ?? type ?? '餐厅',
    // restaurant 太笼统，什么店都可能是它，不拿来比
    kind_key: type === 'restaurant' ? null : type,
    is_meal: !NOT_MEAL_TYPES.includes(type ?? ''),
    lat,
    lng,
    distance_m: distance_m(query, { lat, lng }),
    address: as_text(item.shortFormattedAddress),
    rating: as_positive(item.rating),
    rating_count: as_number(item.userRatingCount),
    ...read_price(as_object(item.priceRange)),
    price_level: PRICE_LEVELS[as_text(item.priceLevel) ?? ''] ?? null,
    ...read_opening(item, read_offset(item, lng), query.now),
    tags: [],
    map_url: as_text(item.googleMapsUri),
  }
  return { ...place, is_meal: place.is_meal && !is_bare_company(place) }
}

/** 价格区间变成一个人均：两头都有取中间，只有下头就用下头 */
function read_price(range: Record<string, unknown>): Pick<FoundPlace, 'price_avg' | 'currency'> {
  const low = to_amount(range.startPrice)
  const high = to_amount(range.endPrice)
  // 上头不比下头大的，多半是空的，当没有上头。不然 1000 和空的一平均，人均就少了一半
  const price = low !== null && high !== null && high > low ? (low + high) / 2 : low
  // 不大于 0 的等于没说
  if (price === null || price <= 0) return { price_avg: null, currency: null }
  // 小数除不尽时会拖一长串，留两位
  return {
    price_avg: Math.round(price * 100) / 100,
    currency: as_text(as_object(range.startPrice).currencyCode),
  }
}

/** 一笔钱：units 是整数部分，nanos 是小数部分，单位十亿分之一。是 0 的那部分它会省掉 */
function to_amount(money: unknown): number | null {
  if (!is_object(money)) return null
  return (as_number(money.units) ?? 0) + (as_number(money.nanos) ?? 0) / 1e9
}

type Opening = Hours & Pick<FoundPlace, 'open_text'>

/** 它给的开门、关门时间是世界标准时间，换成店当地的。offset 是 null 就不报钟点 */
function read_opening(item: Record<string, unknown>, offset: number | null, now: Date): Opening {
  const base = { ...UNKNOWN, open_text: null }
  if (as_text(item.businessStatus) === 'CLOSED_TEMPORARILY') {
    return { ...base, open_now: false, closed_today: true, open_text: '暂停营业' }
  }
  const { openNow, nextCloseTime, nextOpenTime } = as_object(item.currentOpeningHours)
  const closes = as_time(nextCloseTime)
  const opens = as_time(nextOpenTime)
  // 值是“假”的时候它可能省掉不回，所以没说开没开时要看别的证据：
  // 关门时间只在营业时才给，开门时间只在没营业时才给。两样都没有就是不知道，不猜
  const evidence = closes !== null ? true : opens !== null ? false : null
  const open_now = typeof openNow === 'boolean' ? openNow : evidence
  if (open_now === null) return base

  if (open_now) {
    // 它最多往后看 7 天。一家周五才关门的店，周三去看时不能说“今天 22:00 关门”
    const left = closes === null ? null : Math.round((closes.getTime() - now.getTime()) / 60_000)
    if (closes === null || left === null || left < 0 || left >= TODAY_MINUTES) {
      return { ...base, open_now, open_text: '营业中' }
    }
    // 还有几分钟关门跟时差无关，照给；只有几点关门才要时差
    if (offset === null) return { ...base, open_now, closes_in_minutes: left, open_text: '营业中' }
    const closes_at = clock_at(closes, offset)
    return {
      ...base,
      open_now,
      closes_at,
      closes_in_minutes: left,
      open_text: `营业中，到 ${closes_at}`,
    }
  }
  if (opens === null || offset === null) return { ...base, open_now, open_text: '现在没开' }
  const opens_at = say_open_time(opens, offset, now)
  return { ...base, open_now, opens_at, open_text: `现在没开，${opens_at} 开门` }
}

/**
 * 店当地比世界标准时间快几分钟。
 * 没回的时候，经度在英国、葡萄牙、西非那一带的按 0 算：零值它会省掉不回，伦敦的冬天就是 0。
 * 别的地方是真不知道，返回 null。
 */
function read_offset(item: Record<string, unknown>, lng: number): number | null {
  return as_number(item.utcOffsetMinutes) ?? (lng >= -30 && lng <= 12 ? 0 : null)
}

/** 这一带现在星期几、几点。时差是一家家店给的，都在附近，拿第一家说得出来的就行 */
function read_local_now(found: unknown[], now: Date): string | null {
  for (const item of found.map(as_object)) {
    const lng = as_number(as_object(item.location).longitude)
    const offset = lng === null ? null : read_offset(item, lng)
    if (offset !== null) return say_now(now, offset)
  }
  return null
}

function as_time(value: unknown): Date | null {
  const time = new Date(as_text(value) ?? NaN)
  return Number.isNaN(time.getTime()) ? null : time
}

function clock_at(time: Date, offset: number): string {
  return to_clock(local_minutes(time, offset))
}

/** 今天开门只说几点，不是今天的带上月和日 */
function say_open_time(time: Date, offset: number, now: Date): string {
  // 把时刻挪动时差那么多，再按世界标准时间去读，读出来的就是店当地的月和日
  const local_day = (date: Date) => {
    const shifted = new Date(date.getTime() + offset * 60_000)
    return `${shifted.getUTCMonth() + 1} 月 ${shifted.getUTCDate()} 日`
  }
  const day = local_day(time)
  return day === local_day(now) ? clock_at(time, offset) : `${day} ${clock_at(time, offset)}`
}

// ---------- 查地址 ----------

/** 查地址只要这几样。别加评分、营业时间，加了就跳到更贵的计费档 */
const SPOT_FIELDS = ['places.id', 'places.displayName', 'places.formattedAddress', 'places.location']

/**
 * 用的是按字找地方（Text Search），不是专门的地址转坐标（Geocoding API）：
 * 那个是给完整的门牌地址用的，“涩谷站附近”这种它不擅长。
 */
export function google_geocoder(key: string): Geocoder {
  return {
    request: (address) => ({
      method: 'POST',
      url: 'https://places.googleapis.com/v1/places:searchText',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': key,
        'X-Goog-FieldMask': SPOT_FIELDS.join(','),
      },
      body: JSON.stringify({ textQuery: address, pageSize: 1, languageCode: 'zh-CN' }),
    }),

    read(reply) {
      const found = as_object(read_reply(reply, key)[0])
      const { latitude, longitude } = as_object(found.location)
      const lat = as_number(latitude)
      const lng = as_number(longitude)
      if (lat === null || lng === null) return null // 一个都没有、或者没给位置，都算没查到
      return {
        lat,
        lng,
        name: as_text(as_object(found.displayName).text) ?? as_text(found.formattedAddress),
      }
    },
  }
}
