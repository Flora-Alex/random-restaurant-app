// 把一段地址或者地名变成坐标。外面的 AI 没有定位，只能说“某某路附近”，所以要能认。
// 高德、Google 各自怎么问、怎么读，写在它们自己的文件里；这里只管先问谁、没查到再问谁。

import type { Keys } from './config.ts'
import type { Point } from './geo.ts'
import { amap_geocoder, wait_turn } from './sources/amap.ts'
import type { HttpReply, HttpRequest } from './sources/ask.ts'
import { ask } from './sources/ask.ts'
import { google_geocoder } from './sources/google.ts'
import type { RealName } from './sources/index.ts'
import { SOURCE_LABEL } from './sources/index.ts'
import { AppError } from './types.ts'

/** 照地址查到的一个地方 */
export interface Spot extends Point {
  /** 叫什么，给人看的，好让人发现查错了地方。它没说就是 null */
  name: string | null
}

/** 查地址的一家。和找店的来源一样，发什么、怎么读单独拿出来，不联网也能查对不对 */
export interface Geocoder {
  request(address: string): HttpRequest
  /** 没查到是 null */
  read(reply: HttpReply): Spot | null
}

export const GEOCODERS: Record<RealName, (key: string) => Geocoder> = {
  amap: amap_geocoder,
  google: google_geocoder,
}

/** 汉字、平假名、片假名。有这些的多半在高德管的地方，日文的地名高德查不到再去问 Google */
const HAN_OR_KANA = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u

/**
 * 先问的那家不管是没查到还是出了错，另一家有钥匙就接着问。
 * notes 里说清楚改问过谁：换了一家，查到的可能是另一个同名的地方。
 */
export async function geocode(
  address: string,
  keys: Keys,
  signal?: AbortSignal,
): Promise<{ spot: Spot; notes: string[] }> {
  const order: RealName[] = HAN_OR_KANA.test(address) ? ['amap', 'google'] : ['google', 'amap']
  const able = order.filter((name) => keys[name] !== null)

  let failed = new AppError(
    'no_key',
    '查地址要用高德或者 Google 的钥匙，可是一把都没配。也可以直接给坐标',
  )
  // 前一家是怎么没成的。先问的那家连钥匙都没有，也算没成
  let before = able[0] === order[0] ? '' : say_failed(order[0], '没有它的钥匙')
  // 有没有哪家是出了错，不只是没查到
  let troubled = before !== ''
  for (const name of able) {
    const label = SOURCE_LABEL[name]
    let reason = '没查到'
    try {
      const spot = await ask_one(name, address, keys[name]!, signal)
      if (spot) return { spot, notes: before ? [`${before}，改问了“${label}”`] : [] }
      failed = not_found(address)
    } catch (error) {
      if (!(error instanceof AppError)) throw error
      failed = error
      reason = error.message
      troubled = true
    }
    // 都只是没查到的，说一句“找不到”就够了。出过错的，要把来龙去脉接在前面：
    // 只看到“额度用完了”，人不知道是查地址这一步的事
    if (troubled) {
      const lead = before ? `${before}，再问“${label}”也没成` : `用“${label}”查地址没成`
      failed = new AppError(failed.kind, `${lead}。${failed.message}`, failed.retry)
    }
    before = say_failed(name, reason)
  }
  // 少一把钥匙、设置文件又坏了：钥匙多半就写在里面。不说的话，人会去改地址，或者重新申请钥匙
  if (able.length < order.length && keys.problem !== null) {
    failed = new AppError(failed.kind, `${failed.message}。另外，${keys.problem}`, failed.retry)
  }
  throw failed
}

async function ask_one(
  name: RealName,
  address: string,
  key: string,
  signal: AbortSignal | undefined,
): Promise<Spot | null> {
  const { request, read } = GEOCODERS[name](key)
  // 高德每秒能问几次有限制，查完地址马上要找店，所以和找店的请求排同一个队
  if (name === 'amap') await wait_turn(signal)
  return read(await ask(request(address), SOURCE_LABEL[name], signal))
}

function say_failed(name: RealName, reason: string): string {
  return `先问“${SOURCE_LABEL[name]}”没成（${reason}）`
}

function not_found(address: string): AppError {
  return new AppError('bad_args', `找不到“${address}”这个地方，换个说法，或者直接给坐标`)
}
