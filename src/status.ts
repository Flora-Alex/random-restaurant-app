// 现在什么能用、什么不能用。命令行、内部 API、MCP 都用这一份，不各拼各的。

import type { AiStatus } from './ai/choose.ts'
import { ai_status } from './ai/choose.ts'
import { config_notes, home_dir, load_ai_settings, load_keys } from './config.ts'
import { open_notebook } from './notebook.ts'
import type { SourceName } from './types.ts'

export interface Status {
  sources: { name: SourceName; has_key: boolean | null; ready: boolean }[]
  ai: AiStatus
  notebook: { count: number; folder: string }
  notes: string[]
}

/** 设置写得不对会抛错 */
export async function get_status(): Promise<Status> {
  const keys = load_keys()
  const notebook = open_notebook()
  return {
    sources: [
      { name: 'amap', has_key: keys.amap !== null, ready: keys.amap !== null },
      { name: 'google', has_key: keys.google !== null, ready: keys.google !== null },
      { name: 'sample', has_key: null, ready: true },
    ],
    ai: await ai_status(load_ai_settings(), keys),
    notebook: { count: notebook.entries.length, folder: home_dir() },
    notes: [keys.problem, ...config_notes(), notebook.problem].filter((note) => note !== null),
  }
}
