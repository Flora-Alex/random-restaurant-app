// 几种 AI 之一：走这台电脑上登录着的 Claude Code。真正起进程的在 call.ts。
// 用的是你自己电脑上你自己的登录，所以只给你自己用：不要把后台开给别人，让别人的请求走你的账号。

import type { AiSettings } from '../config.ts'
import { ask_ai, ask_version } from './call.ts'
import type { Analyze } from './index.ts'
import { analyze_with, tidy_words } from './index.ts'

/** secrets 是要从它的话里盖掉的几把钥匙 */
export function analyze_by_claude_code(settings: AiSettings, secrets: string[]): Analyze {
  const { claude_command: command, claude_model: model, timeout_s } = settings
  const how = { command, model, timeout_ms: timeout_s * 1000 }
  return (question, signal) => {
    const ask = async (system_prompt: string, text: string) => ({
      text: await ask_ai(system_prompt, text, how, signal),
    })
    return analyze_with(ask, question, secrets)
  }
}

/** 那个命令跑不跑得起来，跑得起来就报出版本号。登没登录要真的问一次才知道，这里不查 */
export async function check_claude_code(
  { claude_command: command }: AiSettings,
  secrets: string[],
): Promise<{ version: string | null; problem: string | null }> {
  try {
    return { version: tidy_words(await ask_version(command), secrets), problem: null }
  } catch (error) {
    return { version: null, problem: tidy_words((error as Error).message, secrets) }
  }
}
