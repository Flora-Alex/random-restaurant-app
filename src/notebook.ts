// 小本子：记最近抽中过哪些店，免得老抽到同一家。
// 地图平台给的资料不往硬盘上存，所以这里只记地点编号和时间，店名、评分一概不记。

import { existsSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { home_dir, write_private } from './config.ts'

/** 最多留最近多少条 */
const MAX_ENTRIES = 200

export interface Entry {
  id: string
  /** 抽中的时间，ISO 字符串 */
  at: string
}

export interface Notebook {
  entries: Entry[]
  /** 读不出来时的一句提醒，没事就是 null */
  problem: string | null
  /** 记一条 */
  add(id: string, at: Date): void
}

/** 打开硬盘上的小本子。坏了几条就丢几条，整个坏了就当它是空的，不让整次推荐失败 */
export function open_notebook(): Notebook {
  const file = join(home_dir(), 'notebook.json')
  const { entries, problem } = read_entries(file)
  return {
    entries,
    problem,
    add(id, at) {
      // 打开以后可能已经过了好几秒（在等 AI），别的推荐也许记过新的了，所以重新读一遍再加，
      // 不能拿开头读的那份写回去。读、加、写都是一口气做完的，中间插不进别的事
      const latest = read_entries(file)
      const all = [...latest.entries, { id, at: at.toISOString() }]
      // 坏的先挪开。这一步没成就不往下走，免得把它盖掉
      if (latest.broken) renameSync(file, name_for_broken())
      // 只许自己读写：抽到过哪几家，看得出人常在哪一带
      write_private(file, all.slice(-MAX_ENTRIES))
    },
  }
}

function read_entries(file: string): { entries: Entry[]; problem: string | null; broken: boolean } {
  let entries: Entry[] = []
  let problem: string | null = null
  let broken = false

  if (existsSync(file)) {
    try {
      const saved: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (!Array.isArray(saved)) throw new Error('样子不对')
      entries = saved.filter(is_entry)
      const lost = saved.length - entries.length
      if (lost > 0) problem = `小本子里有 ${lost} 条坏的，丢掉了，别的照用`
    } catch {
      broken = true
      problem = '小本子读不出来，当它是空的，最近抽到过的店可能会重复。记新的之前会把坏的改个名留着'
    }
  }

  return { entries, problem, broken }
}

/** 坏掉的小本子改成什么名字，如 notebook.坏的.20261229-121000.json。同一秒里又坏一次就加个号 */
function name_for_broken(): string {
  const two = (n: number) => String(n).padStart(2, '0')
  const now = new Date()
  const day = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`
  const time = `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`
  const path = (extra: string) => join(home_dir(), `notebook.坏的.${day}-${time}${extra}.json`)
  let name = path('')
  for (let i = 2; existsSync(name); i++) name = path(`-${i}`)
  return name
}

function is_entry(value: unknown): value is Entry {
  if (typeof value !== 'object' || value === null) return false
  const { id, at } = value as Entry
  return typeof id === 'string' && typeof at === 'string' && !Number.isNaN(Date.parse(at))
}
