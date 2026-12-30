// 一次推荐的整个流程：
// 查参数 → 弄清在哪（只给了地址就先查坐标）→ 选来源 → 找店、筛（不够就放宽）→ 算底分
// → 抽几家细看 → 让 AI 看资料（要了才做）→ 定一家 → 写理由。
// 命令行、内部 API、MCP 都只调这里的 pick、nearby 这几个，自己不写逻辑。

import type { Analysis, Analyze } from '../ai/index.ts'
import { BY_RULES } from '../ai/index.ts'
import type { Keys } from '../config.ts'
import type { Point } from '../geo.ts'
import { region_of, walk_minutes } from '../geo.ts'
import type { Spot } from '../geocode.ts'
import { geocode, GEOCODERS } from '../geocode.ts'
import type { Notebook } from '../notebook.ts'
import type { RawRequest } from '../params.ts'
import { ACCEPTS, bad, check_request, cut_notes } from '../params.ts'
import type { HttpRequest } from '../sources/ask.ts'
import type {
  FoundPlace,
  RealName,
  SearchQuery,
  SearchResult,
  Source,
} from '../sources/index.ts'
import {
  check_named_key,
  choose_sources,
  has_no_map,
  REAL_SOURCES,
  SOURCE_LABEL,
  uses_sample,
} from '../sources/index.ts'
import { sample_center } from '../sources/sample.ts'
import type {
  AiView,
  Dropped,
  LocateResult,
  NearbyResult,
  PickedPlace,
  PickRequest,
  PickResult,
  Place,
  SourceName,
  Step,
  Where,
} from '../types.ts'
import { AppError, at_step, MAX_RADIUS_M, stop_if_gone } from '../types.ts'
import type { Ticket } from './draw.ts'
import { draw_shortlist, draw_some, make_random } from './draw.ts'
import { filter_places } from './filter.ts'
import { score_of, weight_of, weight_with_fit } from './score.ts'

/** 没给半径时，从小到大依次试这几个 */
const RADIUS_STEPS = [1000, 2000, 3000]
/** 筛完有这么多家就不再放宽 */
const ENOUGH_PLACES = 5
/** 给几家备选 */
const BACKUP_COUNT = 2
/** 只列不抽的时候最多列几家。店多的地方全给会有三万多字，外面的 AI 接不住 */
const NEARBY_MAX = 20

/** 离关门不到这么多分钟就提醒 */
const CLOSING_SOON_MINUTES = 45
/** 打分的人不到这么多就提醒 */
const FEW_RATINGS = 20
/** 人均超过预算的这个比例就提醒 */
const NEAR_BUDGET = 0.85

/** 干活要用的东西，由入口递进来，引擎自己不去拿。平常用的那一份见 kit.ts */
export interface Kit {
  keys: Keys
  notebook: Notebook
  /** 怎么叫 AI。没递就是没有 AI，漏写了也只是没有 AI，不会叫到不该叫的 */
  analyze?: Analyze
  /** Google 找来的店，资料给不给 AI 看 */
  ai_sees_google: boolean
}

/** 做的时候顺带的几样，都可以不给 */
export interface Extras {
  /** 每做完一步就叫它一次，好把进度告诉人。那句话里有店名的，source 是那家店谁给的 */
  on_step?: (step: Step, source?: SourceName) => void
  /** 没人等了的信号（手机锁屏、关掉页面、AI 客户端取消、时间用完）。来了就停在半路，不记小本子 */
  signal?: AbortSignal
}

/** 抽一家 */
export async function pick(
  input: RawRequest,
  kit: Kit,
  extras: Extras = {},
): Promise<PickResult> {
  const { on_step, signal } = extras
  const { notebook, analyze } = kit
  const req = check_request(input)
  const { now, found, tickets, notes } = await gather(input, req, kit, extras)

  // 没给种子就用当前毫秒数的低 32 位（>>> 0 就是只留低 32 位）
  const seed = req.seed ?? Date.now() >>> 0
  const random = make_random(seed)
  const drawn = await at_step('抽签', () => draw_shortlist(tickets, random))
  on_step?.({ step: 'draw', text: `抽了 ${drawn.length} 家细看` })

  // 要了 AI 就让它看看这几家。没用上的话 verdicts 是 null，后面全照没有 AI 的办法走
  const watch_outs = drawn.map(({ place }) => what_to_watch(place, req.budget_max))
  const { verdicts, note } = await at_step('让 AI 看资料', async (): Promise<Analysis> => {
    if (req.analysis === 'none') return { verdicts: null, note: null }
    if (!analyze) return { verdicts: null, note: `AI 关着，这次的${BY_RULES}。要用，在设置文件里写 ai` }
    if (found.source.name === 'google' && !kit.ai_sees_google) return { verdicts: null, note: GOOGLE_UNSEEN }
    return analyze({
      candidates: drawn.map(({ place }, i) => ({
        place: to_public(place),
        watch_out: watch_outs[i],
      })),
      now: found.local_now,
      want: req.want,
      budget_max: req.budget_max,
    }, signal)
  })
  // 人没看到的店不能记进小本子，不然它会白白变得不容易抽到。
  // 从这里往下没有要等的事，一口气做完，所以在这里看最后一眼就够了
  stop_if_gone(signal)
  if (note !== null) notes.push(note)
  if (req.analysis === 'ai') {
    on_step?.({ step: 'ai', text: note ?? `AI 看完了这 ${drawn.length} 家的资料` })
  }
  if (verdicts === null && req.want !== null) notes.push(WANT_UNUSED)

  const [first, ...backups] = await at_step('定一家', () => {
    const last_round = verdicts === null ? drawn : weigh_in(drawn, verdicts, req.want !== null, notes)
    return draw_some(last_round, 1 + BACKUP_COUNT, random)
  })

  try {
    notebook.add(first.place.id, now)
  } catch {
    // 店已经挑好了，不能因为记不下来就不给人看
    notes.push('这次没能记进小本子，下次可能还会抽到这家')
  }
  on_step?.({ step: 'pick', text: `定了：${first.place.name}` }, first.place.source)

  const shortlist = await at_step('写理由', () =>
    drawn.map(({ place }, i) => with_reasons(place, watch_outs[i], verdicts?.[i] ?? null)),
  )
  const written = ({ place }: Ticket) => shortlist.find(({ id }) => id === place.id)!
  return {
    pick: written(first),
    backups: backups.map(written),
    shortlist,
    pool: {
      found: found.places.length,
      kept: tickets.length,
      sampled: drawn.length,
      dropped: found.dropped,
    },
    where: found.where,
    sources_used: [found.source.name],
    seed,
    ai_used: verdicts !== null,
    notes,
  }
}

const GOOGLE_UNSEEN =
  `Google 的条款没有许可把它普通接口的资料交给 AI，这次的${BY_RULES}。` +
  '要给，在设置文件里写 ai_sees_google'
const WANT_UNUSED = '这次没有 AI，“想吃什么”那句话没用上'

/** 定一家之前，照 AI 说的改签：划掉的不参加，别的权重乘上它给的分 */
function weigh_in(
  drawn: Ticket[],
  verdicts: AiView[],
  has_want: boolean,
  notes: string[],
): Ticket[] {
  const weighed = drawn.map((ticket, i) => ({
    ...ticket,
    weight: weight_with_fit(ticket.weight, verdicts[i].fit, has_want),
  }))
  const left = weighed.filter((_, i) => !verdicts[i].veto)
  if (left.length === 0) {
    notes.push('AI 觉得抽出来的这几家都和你说的要求冲突，没有别的可挑，还是从里面定了一家')
    return weighed
  }
  const out = weighed.length - left.length
  if (out > 0) notes.push(`抽出来的 ${weighed.length} 家里，AI 觉得有 ${out} 家和你说的要求冲突，划掉了`)
  return left
}

/** 只列出留下来的店和底分，不抽，也不记小本子。最多列底分最高的 20 家 */
export async function nearby(
  input: RawRequest,
  kit: Kit,
  extras: Extras = {},
): Promise<NearbyResult> {
  const req = check_request(input, ACCEPTS.nearby)
  const { found, tickets, notes } = await gather(input, req, kit, extras)
  if (tickets.length > NEARBY_MAX) {
    notes.push(`合适的一共有 ${tickets.length} 家，只列了底分最高的 ${NEARBY_MAX} 家`)
  }
  return {
    places: tickets
      .toSorted((a, b) => b.score - a.score)
      .slice(0, NEARBY_MAX)
      .map(({ place, score }) => ({ ...to_public(place), score })),
    pool: { found: found.places.length, kept: tickets.length, dropped: found.dropped },
    where: found.where,
    sources_used: [found.source.name],
    notes,
  }
}

/** 只看一个坐标或者一段地址算大陆还是其余、会去问谁，不找店 */
export async function locate(input: RawRequest, keys: Keys): Promise<LocateResult> {
  const req = check_request(input, ACCEPTS.where)
  if (req.lat === null && req.address === null) bad('要给一个纬度和一个经度，或者一段地址')
  const { point, address, resolved, notes } = await find_out_where(req, keys)
  const region = region_of(point.lat, point.lng)
  const [source] = choose_sources(req.source, region, keys)
  if (keys.problem) notes.push(keys.problem)
  return { ...point, region, source: source.name, address, resolved, notes }
}

// ---------- 查问题用的，都不联网 ----------

// 来源后面带 -geo 的，看的是那一家怎么查地址，不是怎么找店
const GEO_SOURCES: Record<string, RealName> = { 'amap-geo': 'amap', 'google-geo': 'google' }

/** 只看会发什么请求，不发。钥匙的位置写成 <钥匙> */
export function preview(input: RawRequest): { requests: HttpRequest[]; notes: string[] } {
  const mark = '<钥匙>'
  // 放进网址时尖括号和汉字会被转码，换回来才看得懂
  const show = (one: HttpRequest) => ({ ...one, url: one.url.replace(encodeURIComponent(mark), mark) })

  const geo = GEO_SOURCES[String(input.source)]
  if (geo) {
    const { address } = check_request({ ...input, source: geo })
    if (address === null) bad('要给一段地址')
    return { requests: [show(GEOCODERS[geo](mark).request(address))], notes: [] }
  }

  const req = check_request(input)
  if (req.lat === null || req.lng === null) bad('要给一个纬度和一个经度')
  const source = REAL_SOURCES[real_name(req)](mark)
  const query = to_query(req, { lat: req.lat, lng: req.lng })
  return { requests: source.requests(query).map(show), notes: source.remind(query) }
}

/**
 * 把一份存好的返回当成来源刚回来的，读成我们的样子。查地址的返回读出来是一个地方，没查到是 null。
 * 用不着钥匙，拿来只是为了：存下来的原话里要是带着它，好盖掉。
 */
export function read_saved(
  input: RawRequest,
  text: string,
  keys: Keys,
): { places: Place[]; notes: string[] } | { spot: Spot | null; notes: string[] } {
  const reply = { status: guess_status(text), text }

  const geo = GEO_SOURCES[String(input.source)]
  if (geo) return { spot: GEOCODERS[geo](keys[geo] ?? '').read(reply), notes: [] }

  const req = check_request(input)
  const name = real_name(req)
  const given = given_point(req)
  const point = given ?? sample_center(name === 'amap' ? 'cn' : 'intl')
  const source = REAL_SOURCES[name](keys[name] ?? '')
  const query = to_query(req, point)
  const notes = source.remind(query)
  if (!given) notes.push(`没给坐标，距离是按 ${point.lat}, ${point.lng} 算的`)
  return { places: source.read(reply, query).map(to_public), notes }
}

function real_name(req: PickRequest): 'amap' | 'google' {
  if (req.source === 'amap' || req.source === 'google') return req.source
  return bad('要点名看哪一家：来源写 amap、google，看查地址的写 amap-geo、google-geo')
}

function to_query(req: PickRequest, point: Point): SearchQuery {
  return { ...point, radius_m: req.radius_m ?? RADIUS_STEPS[0], now: now_of(req) }
}

/** 文件里没有 HTTP 状态码。Google 出错时会在 error.code 里再写一遍，有就用它，没有就当成了 */
function guess_status(text: string): number {
  try {
    return Number(JSON.parse(text).error.code) || 200
  } catch {
    return 200
  }
}

// ---------- 弄清在哪 ----------

interface Located {
  point: Point
  address: string | null
  resolved: string | null
  notes: string[]
  /** 说给人听的一句 */
  text: string
}

/** 从哪个点找起：给了坐标就用坐标；用样例的用样例的中心点；只给了地址的先去查 */
async function find_out_where(
  req: PickRequest,
  keys: Keys,
  signal?: AbortSignal,
): Promise<Located> {
  const given = given_point(req)
  const { address } = req
  const base = { address: null, resolved: null, notes: [] as string[] }
  if (given) return { ...base, point: given, text: '就按你给的坐标找' }

  if (uses_sample(req.source, keys)) {
    const point = sample_center('cn')
    if (address === null) return { ...base, point, text: '没给位置，用的是样例的中心点' }
    // 有钥匙却点了名要样例的，不能说“没有钥匙”
    const lead = req.source === 'sample' ? '用的是编的样例' : '没有钥匙'
    const text = `${lead}，地址没有查，用的是样例的中心点`
    return { ...base, point, address, notes: [text], text }
  }

  check_named_key(req.source, keys)
  if (address === null) bad('要先告诉我你在哪：给一个纬度和一个经度，或者一段地址')
  const { spot, notes } = await at_step('查地址', () => geocode(address, keys, signal))
  const { lat, lng, name } = spot
  const text = `“${address}”查到的是：${name ?? `${lat}, ${lng}`}`
  return { point: { lat, lng }, address, resolved: name, notes, text }
}

/**
 * 一把地图钥匙都没有：不管人在哪，都当站在样例的中心点。
 * 编的店只在那附近才有，照真的位置去找一定一家都没有，头一次用的人会以为程序坏了。
 */
function stand_at_sample(req: PickRequest): Located {
  return {
    point: sample_center('cn'),
    address: given_point(req) ? null : req.address, // 给了坐标的，本来就不看地址
    resolved: null,
    notes: [],
    text: '还没配地图的钥匙，用的是样例的中心点',
  }
}

const NOT_NEAR_YOU = '还没配地图的钥匙，所以没按你的位置找；配了钥匙才是你附近的店'

// ---------- 找店和筛 ----------

interface Found extends SearchResult {
  source: Source
  kept: FoundPlace[]
  dropped: Dropped
  /** 照地址查来的那两样，找店的时候用不上，最后才填 */
  where: Omit<Where, 'address' | 'resolved'>
}

/** pick 和 nearby 共用的前半段：一直做到每家店都有底分 */
async function gather(
  input: RawRequest,
  req: PickRequest,
  { keys, notebook }: Kit,
  { on_step, signal }: Extras,
) {
  const now = now_of(req)

  const no_map = has_no_map(req.source, keys)
  const located = no_map ? stand_at_sample(req) : await find_out_where(req, keys, signal)
  const { point } = located
  stop_if_gone(signal)
  const region = region_of(point.lat, point.lng)
  on_step?.({ step: 'locate', text: located.text })
  const sources = choose_sources(req.source, region, keys)

  const notes = [...located.notes, ...cut_notes(input)]
  const find = (source: Source) =>
    at_step(`从“${SOURCE_LABEL[source.name]}”找店`, () =>
      find_places(source, point, req, now, signal),
    )
  let found = await find(sources[0])
  for (const spare of sources.slice(1)) {
    if (found.places.length > 0) break
    const [before, after] = [SOURCE_LABEL[found.source.name], SOURCE_LABEL[spare.name]]
    const switched = `“${before}”在这附近一家店都没有，换成“${after}”`
    notes.push(...found.notes, `${switched}又问了一次`)
    try {
      found = await find(spare)
    } catch (error) {
      if (!(error instanceof AppError)) throw error
      // 人在东京，却只看到“高德今天的额度用完了”，会摸不着头脑，所以把来龙去脉接在前面
      throw new AppError(error.kind, `${switched}再问的时候出了错。${error.message}`, error.retry)
    }
  }
  notes.push(...found.notes)
  if (no_map) notes.push(NOT_NEAR_YOU)
  if (found.more) notes.push(`这一带店很多，只看了排在前面的 ${found.places.length} 家`)
  if (keys.problem) notes.push(keys.problem)

  const [all, kept] = [found.places.length, found.kept.length]
  on_step?.({ step: 'find', text: `${say_distance(found.where.radius_m)}内找到 ${all} 家` })
  on_step?.({ step: 'filter', text: `筛掉 ${all - kept} 家不合适的，剩 ${kept} 家` })

  // 走到这里还是空的，就没有下文了，把来源的提醒一起放进这句话里
  if (found.kept.length === 0) {
    throw new AppError('no_place', [nothing_left(found, req), ...notes].join('。') + '。')
  }

  const { radius_m, widened_from } = found.where
  if (widened_from !== null) {
    notes.push(
      `${say_distance(widened_from)}内合适的不到 ${ENOUGH_PLACES} 家，放宽到了 ${say_distance(radius_m)}`,
    )
  }
  if (notebook.problem) notes.push(notebook.problem)

  const ctx = { radius_m, budget_max: req.budget_max, history: notebook.entries, now }
  const tickets = await at_step('算底分', () =>
    found.kept.map((place): Ticket => {
      const score = score_of(place, ctx)
      return { place, score, weight: weight_of(score) }
    }),
  )
  const { address, resolved } = located
  return { now, found: { ...found, where: { ...found.where, address, resolved } }, tickets, notes }
}

/**
 * 问一个来源要店，筛一遍。没指定半径的话，不够就一圈一圈放宽。
 * 几圈找到的合到一起再筛：来源一次只给排在前面的几十家，圈大了给的是另一批，
 * 只看最后一圈的话，小圈里合适的那几家可能就不见了。
 */
async function find_places(
  source: Source,
  point: Point,
  req: PickRequest,
  now: Date,
  signal: AbortSignal | undefined,
): Promise<Found> {
  const steps = req.radius_m === null ? RADIUS_STEPS : [req.radius_m]
  const places = new Map<string, FoundPlace>()
  const notes = new Set<string>() // 每一圈都会说一样的话，只留一遍
  let found: Found | null = null

  for (const radius_m of steps) {
    let result: SearchResult
    try {
      result = await source.search({ ...point, radius_m, now }, signal)
    } catch (error) {
      // 第一圈就没成，或者是程序自己的毛病，算失败
      if (!(error instanceof AppError) || !found) throw error
      // 放宽那一次没问成，就用已经找到的。手里一家合适的都没有时才算失败，把前面找到的情况也说一声
      if (found.kept.length === 0) {
        throw new AppError(error.kind, `${error.message}。在那之前，${why_none(found)}`, error.retry)
      }
      const [wanted, got] = [say_distance(radius_m), say_distance(found.where.radius_m)]
      found.notes.push(`想放宽到 ${wanted}，没问成（${error.message}），只用了 ${got}内找到的`)
      return found
    }

    for (const place of result.places) if (!places.has(place.id)) places.set(place.id, place)
    for (const note of result.notes) notes.add(note)
    const all = [...places.values()]
    found = {
      places: all,
      ...filter_places(all, req),
      notes: [...notes],
      more: result.more,
      local_now: result.local_now,
      source,
      where: {
        ...point,
        region: region_of(point.lat, point.lng),
        radius_m,
        widened_from: radius_m === steps[0] ? null : steps[0],
      },
    }
    stop_if_gone(signal) // 没人等了，就别再放宽了接着问
    if (found.kept.length >= ENOUGH_PLACES) break
  }
  return found! // steps 至少有一个，走到这里一定问成过
}

const DROPPED_LABEL: Record<keyof Dropped, string> = {
  excluded: '你说过不要的',
  not_meal: '不是正经吃饭的地方',
  closed: '现在关着门',
  low_rating: '评分太低',
  over_budget: '超过预算',
  avoided: '有你不想吃的',
}

/** 一家都没留下时，说清楚找到几家、为什么都不行 */
function why_none({ places, dropped, where }: Found): string {
  const range = `${say_distance(where.radius_m)}内`
  if (places.length === 0) return `${range}一家店都没找到`
  const reasons = (Object.keys(dropped) as (keyof Dropped)[])
    .filter((key) => dropped[key] > 0)
    .map((key) => `${DROPPED_LABEL[key]} ${dropped[key]} 家`)
  return `${range}找到 ${places.length} 家，一家合适的都没留下：${reasons.join('，')}`
}

/** 上面那句，再加上能怎么办 */
function nothing_left(found: Found, req: PickRequest): string {
  const { places, dropped, where } = found
  const move = where.radius_m < MAX_RADIUS_M ? '换个位置或者把半径放大一点' : '换个位置'
  if (places.length === 0) return `${why_none(found)}，${move}再试`
  const ideas = [
    // 已经不管开没开了，或者关着的都是今天不营业的，就别再劝这一条
    !req.any_time && places.some((p) => p.open_now === false && !p.closed_today) && '不管现在开没开',
    dropped.over_budget > 0 && '把预算提高一点',
    dropped.avoided > 0 && '少写几样不想吃的',
    move,
  ].filter(Boolean)
  return `${why_none(found)}。可以试试：${ideas.join('；')}`
}

// ---------- 理由和提醒 ----------

/** 去掉只在程序里用的三样，剩下的就是对外的 Place */
function to_public({ closed_today, closes_in_minutes, opens_at, ...place }: FoundPlace): Place {
  return place
}

/** 外面的理由和提醒只放程序按规则写的，AI 说的原样待在 ai 那一栏里 */
function with_reasons(place: FoundPlace, watch_out: string[], ai: AiView | null): PickedPlace {
  return {
    ...to_public(place),
    why: why_go(place),
    watch_out,
    links: {
      map: place.map_url,
      // 小红书官方给的跳转格式，手机上装了小红书才点得开
      xiaohongshu: `xhsdiscover://search/result?keyword=${encodeURIComponent(place.name)}`,
    },
    ai,
  }
}

function why_go(place: Place): string[] {
  const why: string[] = []
  if (place.rating !== null) {
    const people = place.rating_count === null ? '' : `，${place.rating_count} 人打过分`
    why.push(`评分 ${place.rating.toFixed(1)}${people}`)
  }
  const minutes = walk_minutes(place.distance_m)
  why.push(`离你 ${say_distance(place.distance_m)}，走路约 ${minutes} 分钟`)
  if (place.tags.length > 0) why.push(`特色：${place.tags.slice(0, 3).join('、')}`)
  return why
}

function what_to_watch(place: FoundPlace, budget_max: number | null): string[] {
  const watch: string[] = []
  if (place.rating === null) {
    watch.push('没有评分')
  } else if (place.rating_count !== null && place.rating_count < FEW_RATINGS) {
    watch.push(`打分的人少，只有 ${place.rating_count} 人`)
  }
  if (place.open_now === null) watch.push('营业时间不明，去之前看一眼')
  if (place.open_now === false) {
    watch.push(place.opens_at === null ? '现在关着门' : `现在关着门，${place.opens_at} 开门`)
  }
  const left = place.closes_in_minutes
  if (left !== null && left < CLOSING_SOON_MINUTES) {
    // 不知道店那边的时差时，报不出几点，只能说还有几分钟
    const when = place.closes_at === null ? `还有约 ${left} 分钟` : `营业到 ${place.closes_at}`
    watch.push(`快关门了，${when}`)
  }
  if (budget_max !== null) {
    if (place.price_avg !== null && place.price_avg > budget_max * NEAR_BUDGET) {
      watch.push(`人均 ${place.price_avg}，贴着你的上限 ${budget_max}`)
    }
    if (place.price_avg === null) {
      watch.push(
        place.price_level === null
          ? '不知道人均'
          : `只知道价位是 ${place.price_level} 档（共 4 档），不知道人均`,
      )
    }
  }
  return watch
}

/** 420 说成“420 米”，1300 说成“1.3 公里” */
export function say_distance(meters: number): string {
  return meters < 1000 ? `${meters} 米` : `${Number((meters / 1000).toFixed(1))} 公里`
}

// ---------- 从请求里取东西 ----------

function now_of(req: PickRequest): Date {
  return req.now === null ? new Date() : new Date(req.now)
}

function given_point({ lat, lng }: PickRequest): Point | null {
  return lat !== null && lng !== null ? { lat, lng } : null
}
