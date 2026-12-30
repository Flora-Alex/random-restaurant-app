// 叫 AI：在这台电脑上跑一次 claude 命令，把要问的话从标准输入喂进去，把它说的话拿回来。
// 用的是电脑上登录着的 Claude Code，不用 API 钥匙。

import type { ChildProcess, ChildProcessWithoutNullStreams } from 'node:child_process'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { is_object, parse_json } from '../sources/ask.ts'
import { AiFailed } from './failed.ts'
import { make_line } from './line.ts'

/** 同时最多跑几个。每个都是一整个 Claude Code，手机上连点几下就会起一串，电脑吃不消 */
const MAX_AT_ONCE = 2
const { take_turn, give_turn } = make_line(MAX_AT_ONCE)
/** 它打出来的东西最多收多少个字，再多就是出了毛病 */
const MAX_OUTPUT = 1024 * 1024
/**
 * 不带给它的环境变量。地图的钥匙它用不着。
 * 另外两个是按次收钱的 API 钥匙：选了这一种，就是要用登录着的账号，带着它们，它可能就改走收钱的那条路了。
 */
const KEPT_BACK = ['AMAP_KEY', 'GOOGLE_MAPS_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']
/** 问版本号用不着等那么久 */
const VERSION_TIMEOUT_MS = 5000

/** 问它一次，返回它说的话。最多等 timeout_ms 毫秒 */
export async function ask_ai(
  system_prompt: string,
  question: string,
  { command, model, timeout_ms }: { command: string; model: string; timeout_ms: number },
  signal?: AbortSignal,
): Promise<string> {
  const args = [
    '-p',
    ...['--model', model],
    ...['--system-prompt', system_prompt],
    ...['--tools', ''], // 不给任何工具：它只能读了写，资料里夹带的话指挥不动它
    '--strict-mcp-config',
    // 不带上你自己的 CLAUDE.md（会带偏它），也不触发你设的 hook（可能把店的资料存到硬盘上）
    '--safe-mode',
    '--no-session-persistence',
    ...['--output-format', 'json'],
  ]
  // 排队的时间也算在里面，不然人要等上两倍那么久
  const deadline = Date.now() + timeout_ms
  await take_turn(timeout_ms, signal)
  let output: Output
  try {
    const left = Math.max(1, deadline - Date.now()) // 0 的意思是“不限时间”，所以至少留 1 毫秒
    output = await run(command, args, question, left, signal)
  } finally {
    give_turn()
  }
  const { stdout, stderr, exit_code } = output
  if (exit_code !== 0 && /unknown option.*--safe-mode/.test(stderr)) {
    // 不去掉它重试：去掉了，店的资料就可能被存到硬盘上
    throw new AiFailed('这台电脑上的 Claude Code 太旧，不认 --safe-mode，升级以后再用')
  }

  // 出错退出的时候，它多半还是会照样回一段 JSON，里面写着为什么，所以先读，读不出来再说别的
  const reply = parse_json(stdout)
  const last = Array.isArray(reply) ? reply.at(-1) : reply // 有的版本回的是一串，最后一项才是结果
  if (is_object(last) && last.is_error === true) {
    throw new AiFailed(`它说自己出错了：${last.result ?? last.subtype ?? '没说原因'}`)
  }
  if (exit_code !== 0) {
    throw new AiFailed(`它出错退出了，退出码 ${exit_code}：${stderr.trim() || '没说原因'}`)
  }
  if (!is_object(last) || typeof last.result !== 'string') {
    throw new AiFailed('它回的东西看不懂，不是说好的 JSON 格式')
  }
  return last.result
}

/** 问版本号的结果记多久，毫秒。不然每看一次 status 就要起一个进程 */
const VERSION_FRESH_MS = 60_000
let last_version: { command: string; at: number; answer: Promise<string> } | null = null

/** 那个命令是哪个版本。找不到、跑不起来就抛 AiFailed。不会真的去问 AI */
export function ask_version(command: string): Promise<string> {
  const now = Date.now()
  if (last_version?.command !== command || now - last_version.at > VERSION_FRESH_MS) {
    // 存的是“正在问的那件事”，不是问到的字：几处同时来问，也只起一个进程
    last_version = { command, at: now, answer: run_version(command) }
  }
  return last_version.answer
}

async function run_version(command: string): Promise<string> {
  const { stdout, exit_code } = await run(command, ['--version'], '', VERSION_TIMEOUT_MS)
  const version = stdout.trim().split('\n')[0]
  if (exit_code !== 0 || version === '') throw new AiFailed('命令找到了，可是跑不起来')
  return version
}

// ---------- 跑命令 ----------

/** 正在跑的命令，和它各自用的临时文件夹 */
const running = new Map<ChildProcess, string>()

/** 程序要退出了，把还在跑的都停掉，临时文件夹也收走 */
export function stop_ai(): void {
  for (const [child, folder] of running) {
    kill_group(child)
    rmSync(folder, { recursive: true, force: true })
  }
}

/**
 * 杀掉它，连它起的那些一起。命令外面包着一层脚本的话，只杀它自己的话，里面真正在跑的那个还活着。
 * 编号前面加个负号，意思就是“这一整组”。
 */
function kill_group(child: ChildProcess): void {
  if (child.pid === undefined) return // 根本没起来
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    // 已经自己结束了
  }
}

interface Output {
  stdout: string
  stderr: string
  exit_code: number
}

/** 跑一个命令，等它跑完。它自己出错退出也算跑完，由上面看退出码 */
async function run(
  command: string,
  extra_args: string[],
  input: string,
  timeout: number,
  signal?: AbortSignal,
): Promise<Output> {
  const [program, ...args] = command.split(/\s+/).map(to_full_path)
  const env = { ...process.env }
  for (const name of KEPT_BACK) delete env[name]
  // 在一个新建的空文件夹里跑。在项目文件夹里跑，它会把项目的说明文件读进去
  const cwd = mkdtempSync(join(tmpdir(), 'random-restaurant-'))
  try {
    // detached 是让它单独成一组，这样才能整组一起杀
    const child = spawn(program, [...args, ...extra_args], { cwd, env, detached: true })
    running.set(child, cwd)
    try {
      return await wait_for(child, program, input, timeout, signal)
    } finally {
      running.delete(child)
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

function wait_for(
  child: ChildProcessWithoutNullStreams,
  program: string,
  input: string,
  timeout: number,
  signal: AbortSignal | undefined,
): Promise<Output> {
  return new Promise((done, fail) => {
    const give_up = (reason: string) => {
      stop_waiting()
      kill_group(child)
      // 不再等它的输出。万一还有谁占着那一头，也不会拖住我们
      child.stdout.destroy()
      child.stderr.destroy()
      fail(new AiFailed(reason))
    }
    const on_gone = () => give_up('对方不等了')
    const timer = setTimeout(() => give_up('等太久了，没有回话'), timeout)
    signal?.addEventListener('abort', on_gone)
    const stop_waiting = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', on_gone)
    }

    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      stdout += text
      if (stdout.length > MAX_OUTPUT) give_up('它回的话太长了')
    })
    child.stderr.setEncoding('utf8').on('data', (text: string) => {
      if (stderr.length < MAX_OUTPUT) stderr += text
    })

    child.on('error', (error: Error & { code?: string }) => {
      const missing = error.code === 'ENOENT'
      give_up(missing ? `找不到 ${program} 这个命令` : `${program} 这个命令跑不起来`)
    })
    child.on('close', (exit_code) => {
      // 被人从外面杀掉的，没有退出码
      if (exit_code === null) return give_up(`${program} 跑到一半被停掉了`)
      stop_waiting()
      done({ stdout, stderr, exit_code })
    })

    // 它没读完就退出的话，往里写会报错。退出的原因上面会说，这里不用再管
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  })
}

/**
 * samples/fake-ai.mjs 这种相对的路径，是相对你敲命令的那个文件夹说的。
 * 可命令要换到空文件夹里去跑，到那里就找不着了，所以先补成完整的路径。
 */
function to_full_path(part: string): string {
  return part.includes('/') && existsSync(part) ? resolve(part) : part
}
