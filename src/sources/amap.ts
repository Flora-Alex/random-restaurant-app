// 高德来源，管中国大陆。用的是高德开放平台“Web 服务”的周边搜索，查地址用地理编码。
// 高德在大陆和港澳的坐标是加偏过的 GCJ-02，只在这个文件里换：发出去之前换过去，拿回来换回来。
// 查询点在别的地方时不换，发什么收什么。（港澳加偏、国外不加，是照一般的说法写的，没有逐处核对过）

import { setTimeout as sleep } from 'node:timers/promises'
import type { Point } from '../geo.ts'
import { distance_m, gcj02_to_wgs84, is_shifted, region_of, wgs84_to_gcj02 } from '../geo.ts'
import type { Geocoder } from '../geocode.ts'
import type { Hours } from '../hours.ts'
import { local_minutes, read_hours, say_now, UNKNOWN } from '../hours.ts'
import { is_bare_company, is_snack_shop } from '../meal.ts'
import type { ErrorKind } from '../types.ts'
import { AppError, stop_if_gone } from '../types.ts'
import type { HttpReply, HttpRequest } from './ask.ts'
import { as_number, as_object, as_positive, as_text, ask, quote, read_object } from './ask.ts'
import type { FoundPlace, RealSource, SearchQuery } from './index.ts'

const PAGE_SIZE = 25
const MAX_PAGES = 3
/** 两次请求的开头隔多久，毫秒。个人额度每秒只许 3 次，也就是至少隔 334；计时器会早一两毫秒，再多留一点 */
const GAP_MS = 360
/** 轮到自己要等这么久，就不排了，直接告诉人过一会儿再来，毫秒 */
const MAX_WAIT_MS = 10_000
/** 大陆和港澳都是东八区 */
const UTC_OFFSET_MINUTES = 480
const MAX_TAGS = 8

/** 休闲餐饮、咖啡、茶、冷饮、糕饼、甜品：不算正餐 */
const NOT_MEAL_CODES = ['0504', '0505', '0506', '0507', '0508', '0509']
/** 高德有一个什么都装的大类，饭馆、咖啡、甜品都可能在里面，光看类型分不出来 */
const CATCH_ALL_KIND = '餐饮相关'

export function make_amap(key: string): RealSource {
  return {
    name: 'amap',
    requests: (query) => build_requests(query, key),
    remind,
    read: (reply, query) => to_places(read_pois(reply, key), query),

    async search(query, signal) {
      const pois: unknown[] = []
      const notes = remind(query)
      // 一页一页按次序问，不同时问，不然一下子就超过每秒的次数了
      for (const [i, request] of build_requests(query, key).entries()) {
        try {
          await wait_turn(signal)
          const page = read_pois(await ask(request, '高德', signal), key)
          pois.push(...page)
          if (page.length < PAGE_SIZE) break // 没装满，后面不会再有了
        } catch (error) {
          // 第一页就没成，手里什么都没有，算失败。不是我们自己抛的错是程序有毛病，也不能盖过去
          if (i === 0 || !(error instanceof AppError)) throw error
          notes.push(`问高德第 ${i + 1} 页时没成（${error.message}），店可能不全`)
          break
        }
      }
      // 每一页都装满了，后面多半还有
      const more = pois.length === PAGE_SIZE * MAX_PAGES
      // 大陆和港澳以外，不知道店当地几点
      const local_now = is_shifted(query.lat, query.lng)
        ? say_now(query.now, UTC_OFFSET_MINUTES)
        : null
      return { places: to_places(pois, query), notes, more, local_now }
    },
  }
}

// ---------- 发出去的 ----------

/** 下一个请求最早什么时候能发。放在外面，放宽半径重新找的时候也接着算 */
let next_turn = 0

export async function wait_turn(signal?: AbortSignal): Promise<void> {
  stop_if_gone(signal) // 没人等了就别占位子
  const now = Date.now()
  const turn = Math.max(now, next_turn)
  if (turn - now >= MAX_WAIT_MS) throw new AppError('quota', '现在人多，过一会儿再试', true)
  next_turn = turn + GAP_MS
  try {
    await sleep(turn - now, undefined, { signal })
  } catch {
    stop_if_gone(signal) // 排到一半人走了。计时器只会因为这个出错
  }
}

function in_mainland(query: SearchQuery): boolean {
  return region_of(query.lat, query.lng) === 'cn'
}

/** 不在大陆却用了高德。边境上被那圈粗线判错的地方也会走到这里 */
function remind(query: SearchQuery): string[] {
  if (in_mainland(query)) return []
  const lead = '这里不在大陆，用的是高德'
  // 不在大陆却要换坐标的，就是香港、澳门：位置换过，时区也一样，只有人均不知道是什么钱
  if (is_shifted(query.lat, query.lng)) return [`${lead}，人均不知道`]
  return [`${lead}，位置可能偏几百米，营业时间和人均都不知道`]
}

/** 最多会发的几个请求，只有页码不同 */
function build_requests(query: SearchQuery, key: string): HttpRequest[] {
  const { lat, lng } = is_shifted(query.lat, query.lng) ? wgs84_to_gcj02(query) : query
  return Array.from({ length: MAX_PAGES }, (_, i) => ({
    method: 'GET',
    url:
      'https://restapi.amap.com/v5/place/around' +
      `?key=${encodeURIComponent(key)}` +
      `&location=${lng.toFixed(6)},${lat.toFixed(6)}` + // 高德是经度在前
      `&radius=${query.radius_m}` +
      '&types=050000' + // 餐饮服务
      '&sortrule=weight' + // 综合排序，不是只按远近
      '&show_fields=business' + // 评分、人均、营业时间都在这一类里
      `&page_size=${PAGE_SIZE}` +
      `&page_num=${i + 1}`,
    headers: {},
    body: null,
  }))
}

// ---------- 读回来的 ----------

const TOO_FAST = { kind: 'quota', retry: true, say: '问得太快，过一会儿再试' } as const
const USED_UP = { kind: 'quota', retry: false, say: '高德今天的额度用完了，明天再试' } as const
const NO_MONEY = {
  kind: 'quota',
  retry: false,
  say: '高德账号的余额用完了，要去高德开放平台充值或换套餐',
} as const
const BAD_KEY = { kind: 'no_key', retry: false, say: '高德的钥匙不对，或者不能用在这里' } as const

/** 高德的错误码是什么意思。没列的一律当“回的东西看不懂” */
const ERRORS: Record<string, { kind: ErrorKind; retry: boolean; say: string }> = {
  10001: BAD_KEY,
  10009: BAD_KEY,
  10013: BAD_KEY,
  10003: USED_UP,
  10044: USED_UP,
  10045: USED_UP,
  40000: NO_MONEY,
  10004: TOO_FAST,
  10014: TOO_FAST,
  10015: TOO_FAST,
  10019: TOO_FAST,
  10020: TOO_FAST,
  10021: TOO_FAST,
  10029: TOO_FAST,
}

/** 看高德说成没成，成了就拿出那一串店（还是它的样子） */
function read_pois(raw: HttpReply, key: string): unknown[] {
  const { pois } = read_reply(raw, key)
  return Array.isArray(pois) ? pois : []
}

/** 看高德说成没成。找店和查地址的错误码是同一套。hints 是碰上某个错误码时，话后面多加的一句 */
function read_reply(
  raw: HttpReply,
  key: string,
  hints: Record<string, string> = {},
): Record<string, unknown> {
  const reply = read_object(raw, '高德')
  if (reply.status !== '1') {
    const code = as_text(reply.infocode) ?? '没给错误码'
    const said = quote(`${as_text(reply.info) ?? '没说原因'}（${code}）`, key)
    if (['20000', '20001', '20002'].includes(code)) {
      throw new AppError('bad_args', `高德说请求的参数不对：${said}`)
    }
    const known = ERRORS[code]
    if (known) throw new AppError(known.kind, known.say, known.retry)
    throw new AppError('bad_response', `高德那边出错了：${said}${hints[code] ?? ''}`)
  }
  return reply
}

/** 高德的一串店变成我们的样子。翻页时同一家可能出现两次，按编号只留一次 */
function to_places(pois: unknown[], query: SearchQuery): FoundPlace[] {
  const places = new Map<string, FoundPlace>()
  for (const poi of pois) {
    const place = to_place(as_object(poi), query)
    if (place && !places.has(place.id)) places.set(place.id, place)
  }
  return [...places.values()]
}

function to_place(poi: Record<string, unknown>, query: SearchQuery): FoundPlace | null {
  const id = as_text(poi.id)
  const name = as_text(poi.name)
  const location = read_location(poi.location)
  // 没有编号、店名或位置的，没法推荐给人，跳过
  if (id === null || name === null || location === null) return null

  const shifted = is_shifted(query.lat, query.lng)
  const point = shifted ? gcj02_to_wgs84(location) : location
  const business = as_object(poi.business)
  const kind = read_kind(as_text(poi.type))
  const typecode = (as_text(poi.typecode) ?? '').split('|')[0].trim()
  // 在大陆以外（港澳也算）时，不知道它说的是哪种钱，也就没法和预算比，干脆不要
  const price_avg = in_mainland(query) ? as_positive(business.cost) : null
  const open_text = as_text(business.opentime_today)
  const rating = as_positive(business.rating)
  const tags = split_tags(as_text(business.tag))
  const not_meal =
    !is_meal_code(typecode) ||
    (kind === CATCH_ALL_KIND && is_snack_shop({ name, tags })) ||
    is_bare_company({ name, rating, price_avg, price_level: null, open_text })
  return {
    id: `amap:${id}`,
    source: 'amap',
    name,
    kind,
    // 编码是六位，后两位是 00 说明只标到“中餐厅”这一层，太笼统，不拿来比。认不出来的也一样
    kind_key: /^\d{6}$/.test(typecode) && !typecode.endsWith('00') ? kind : null,
    is_meal: !not_meal,
    ...point,
    distance_m: distance_m(query, point),
    address: as_text(poi.address),
    rating,
    rating_count: null,
    price_avg,
    price_level: null,
    currency: price_avg === null ? null : 'CNY',
    open_text,
    ...read_opening(open_text, shifted, query.now),
    tags,
    map_url:
      `https://uri.amap.com/marker?poiid=${encodeURIComponent(id)}` +
      '&src=random-restaurant&callnative=1',
  }
}

/** 高德的位置是“经度,纬度”，经度在前。只有半边的也算没有 */
function read_location(value: unknown): Point | null {
  const [lng, lat] = (as_text(value) ?? '').split(',').map(as_number)
  return lat == null || lng == null ? null : { lat, lng }
}

/** 出了大陆和港澳就不知道店当地几点，开没开说不准。只有明说了今天不营业的还算数 */
function read_opening(open_text: string | null, same_zone: boolean, now: Date): Hours {
  const hours = read_hours(open_text, local_minutes(now, UTC_OFFSET_MINUTES))
  return same_zone || hours.closed_today ? hours : UNKNOWN
}

/** 05 开头的是餐饮，别的开头（如酒吧）主业就不是吃饭。没写编码、或者 05 里认不出是哪类的，算正餐 */
function is_meal_code(typecode: string): boolean {
  if (typecode === '') return true
  return typecode.startsWith('05') && !NOT_MEAL_CODES.includes(typecode.slice(0, 4))
}

/** “餐饮服务;中餐厅;火锅店|…”只看第一组，取最细的那一段 */
function read_kind(type: string | null): string {
  const parts = (type ?? '').split('|')[0].split(';')
  return parts.findLast((part) => part.trim() !== '')?.trim() ?? '餐厅'
}

/** 它给的标签里会有重复的词，只留一个 */
function split_tags(text: string | null): string[] {
  const tags = (text ?? '')
    .split(/[,，、;；]/)
    .map((tag) => tag.trim())
    .filter((tag) => tag !== '')
  return [...new Set(tags)].slice(0, MAX_TAGS)
}

// ---------- 查地址 ----------

export function amap_geocoder(key: string): Geocoder {
  return {
    request: (address) => ({
      method: 'GET',
      url:
        'https://restapi.amap.com/v3/geocode/geo' +
        `?key=${encodeURIComponent(key)}` +
        `&address=${encodeURIComponent(address)}`,
      headers: {},
      body: null,
    }),

    read(reply) {
      // 查不到地方的时候它好像也回这个码，可官方的表里没写，拿不准，所以两种可能都说
      const { geocodes } = read_reply(reply, key, { 30001: '，也可能是没有这个地方' })
      const found = as_object(Array.isArray(geocodes) ? geocodes[0] : null)
      const point = read_location(found.location)
      if (!point) return null // 一个都没有、或者没给位置，都算没查到
      return {
        ...(is_shifted(point.lat, point.lng) ? gcj02_to_wgs84(point) : point),
        name: read_spot_name(found),
      }
    },
  }
}

/** 官方的表里没列完整地址叫什么字段，所以有 formatted_address 就用，没有就一段段拼起来 */
function read_spot_name(found: Record<string, unknown>): string | null {
  const { province, city, district, street, number } = found
  const parts = [province, city, district, street, number].map(as_text)
  // 上海这种直辖市，省和市是一样的，只留一个
  const joined = [...new Set(parts.filter((part) => part !== null))].join('')
  return as_text(found.formatted_address) ?? (joined || null)
}
