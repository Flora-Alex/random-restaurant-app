// 找店的来源长什么样，以及这次该问哪一个。

import type { Keys } from '../config.ts'
import { config_file } from '../config.ts'
import type { Point } from '../geo.ts'
import type { Hours } from '../hours.ts'
import type { PickRequest, Place, Region, SourceName } from '../types.ts'
import { AppError } from '../types.ts'
import { make_amap } from './amap.ts'
import type { HttpReply, HttpRequest } from './ask.ts'
import { make_google } from './google.ts'
import { sample } from './sample.ts'

export interface SearchQuery extends Point {
  radius_m: number
  now: Date
}

/**
 * 来源给引擎的一家店：比对外的 Place 多三样，只在程序里用，不往外给。
 * closed_today 明说了今天不营业；closes_in_minutes 还有几分钟关门；
 * opens_at 接下来什么时候开，给人看的，如“17:00”“12 月 30 日 11:00”。
 */
export type FoundPlace = Place & Hours

export interface SearchResult {
  places: FoundPlace[]
  /** 这个来源想让人知道的事 */
  notes: string[]
  /** 店太多，它没给全 */
  more: boolean
  /** 店当地现在是星期几、几点，如“星期二 12:10”，喂给 AI 用。不知道就是 null */
  local_now: string | null
}

/** 每个来源都要做成这个样子，引擎不关心背后是谁 */
export interface Source {
  name: SourceName
  /** signal 是没人等了的信号，来了就不再往外发请求 */
  search(query: SearchQuery, signal?: AbortSignal): Promise<SearchResult>
}

/** 真的来源多三样，都不联网，单独拿出来好查对不对 */
export interface RealSource extends Source {
  /** 在这个位置用这一家，要提醒什么 */
  remind(query: SearchQuery): string[]
  /** 要发什么 */
  requests(query: SearchQuery): HttpRequest[]
  /** 回来的怎么读 */
  read(reply: HttpReply, query: SearchQuery): FoundPlace[]
}

export type RealName = 'amap' | 'google'

/** 真的来源，拿到钥匙才能造出来 */
export const REAL_SOURCES: Record<RealName, (key: string) => RealSource> = {
  amap: make_amap,
  google: make_google,
}

export const SOURCE_LABEL: Record<SourceName, string> = {
  amap: '高德',
  google: 'Google',
  sample: '编的样例',
}

/** 钥匙的两种配法：环境变量叫什么，设置文件里叫什么 */
const KEY_NAME: Record<RealName, { env: string; saved: string }> = {
  amap: { env: 'AMAP_KEY', saved: 'amap_key' },
  google: { env: 'GOOGLE_MAPS_KEY', saved: 'google_maps_key' },
}

/** 一把钥匙都没有，也没点名用哪家：只能拿编的样例顶上，好让人头一次跑就看得到结果 */
export function has_no_map(asked: PickRequest['source'], keys: Keys): boolean {
  return asked === 'auto' && keys.amap === null && keys.google === null
}

/** 这次是不是用编的样例：点了名要它，或者没有真的地图可用 */
export function uses_sample(asked: PickRequest['source'], keys: Keys): boolean {
  return asked === 'sample' || has_no_map(asked, keys)
}

/** 点了名要用哪家、那家却没有钥匙，早点说，别白查一次地址 */
export function check_named_key(asked: PickRequest['source'], keys: Keys): void {
  if (asked === 'amap' || asked === 'google') real_source(asked, keys, '')
}

/**
 * 按坐标和请求决定问谁，按先后排好。
 * 排在后面的是替补：前一个一家店都没返回时才轮到它。只有自动选的时候才有替补。
 */
export function choose_sources(
  asked: PickRequest['source'],
  region: Region,
  keys: Keys,
): Source[] {
  if (uses_sample(asked, keys)) return [sample]
  if (asked === 'amap' || asked === 'google') return [real_source(asked, keys, '')]

  const [main, spare]: RealName[] = region === 'cn' ? ['amap', 'google'] : ['google', 'amap']
  const area = region === 'cn' ? '大陆' : '大陆以外'
  // 该用的那家没有钥匙时直接说，不悄悄换成另一家：另一家在这边的店可能很不全
  const chosen = [real_source(main, keys, `这个位置在${area}，`)]
  if (keys[spare] !== null) chosen.push(REAL_SOURCES[spare](keys[spare]))
  return chosen
}

/** lead 是报错时放在最前面的一句，说清为什么轮到这一家 */
function real_source(name: RealName, keys: Keys, lead: string): Source {
  const key = keys[name]
  if (key === null) {
    const { env, saved } = KEY_NAME[name]
    // 设置文件坏了时要直说，不然人会以为钥匙丢了，跑去重新申请
    const reason = keys.problem
      ? `可是没读到它的钥匙。${keys.problem}；或者把钥匙放进环境变量 ${env}`
      : `可是还没配它的钥匙。把钥匙放进环境变量 ${env}，或者写进 ${config_file()} 的 ${saved}，再试`
    throw new AppError('no_key', `${lead}要用“${SOURCE_LABEL[name]}”找店，${reason}`)
  }
  return REAL_SOURCES[name](key)
}
