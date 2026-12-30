// 编的样例来源：没有钥匙、不联网，也能把整个流程跑通。
// 店都存在 samples/ 里，“多远”“现在开没开”“几点关门”按查询点和当时的时间现算。

import { readFileSync } from 'node:fs'
import type { Point } from '../geo.ts'
import { distance_m, region_of } from '../geo.ts'
import { local_minutes, read_hours, say_now } from '../hours.ts'
import { is_bare_company } from '../meal.ts'
import type { Place, Region } from '../types.ts'
import { MAX_RADIUS_M } from '../types.ts'
import type { FoundPlace, Source } from './index.ts'

interface SampleFile {
  center: Point
  currency: string
  utc_offset_minutes: number
  places: Omit<Place, 'distance_m' | 'open_now' | 'closes_at'>[]
}

function load(region: Region): SampleFile {
  const file = new URL(`../../samples/places-${region}.json`, import.meta.url)
  return JSON.parse(readFileSync(file, 'utf8'))
}

/** 没给坐标时，就当人站在这份样例的中心点：cn 是上海人民广场，intl 是东京站 */
export function sample_center(region: Region): Point {
  return load(region).center
}

export const sample: Source = {
  name: 'sample',
  async search({ lat, lng, radius_m, now }) {
    const file = load(region_of(lat, lng))
    const minutes = local_minutes(now, file.utc_offset_minutes)
    const all = file.places.map((place): FoundPlace => ({
      ...place,
      is_meal: place.is_meal && !is_bare_company(place),
      distance_m: distance_m({ lat, lng }, place),
      ...read_hours(place.open_text, minutes),
    }))

    const notes = ['这次用的是编的样例数据，不是真的店']
    // 比最大半径还远，怎么放宽都找不到
    if (all.every((place) => place.distance_m > MAX_RADIUS_M)) {
      notes.push('样例只有上海人民广场和东京站附近的店，离这两处远了就找不到')
    }
    return {
      places: all.filter((place) => place.distance_m <= radius_m),
      notes,
      more: false,
      local_now: say_now(now, file.utc_offset_minutes),
    }
  },
}
