// 挑店要用的东西：地图的钥匙、小本子、照设置选好的 AI。
// 命令行、内部 API、MCP 三个入口都从这里拿，用的就一定是同一套。

import { choose_ai } from './ai/choose.ts'
import { load_ai_settings, load_keys } from './config.ts'
import type { Kit } from './engine/pick.ts'
import { open_notebook } from './notebook.ts'

/** 每次推荐都现拿一份：设置改了、小本子记了新的，马上就算数。设置写得不对会抛错 */
export function load_kit(): Kit {
  const keys = load_keys()
  const settings = load_ai_settings()
  return {
    keys,
    notebook: open_notebook(),
    analyze: choose_ai(settings, keys),
    ai_sees_google: settings.sees_google,
  }
}
