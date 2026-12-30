// 内部 API，给手机网页用：有哪几个接口、起服务。
// 收请求、发回话、发网页文件这些在 http.ts 里，挑店的逻辑都在 engine/ 里，这里一点都不写。
//
// 起服务：node src/server.ts。默认只有这台电脑自己连得进来。
// 是给一个人自己用的，挡着外面的只有一个令牌，不要开到公网。

import { stop_ai } from './ai/call.ts'
import { config_file, load_ai_settings, load_or_make_token } from './config.ts'
import { nearby, pick } from './engine/pick.ts'
import type { Hello, Route } from './http.ts'
import {
  listen,
  make_server,
  quit_on_signal,
  read_body,
  read_port,
  start_or_quit,
  step_pusher,
} from './http.ts'
import { load_kit } from './kit.ts'
import { ACCEPTS, from_query } from './params.ts'
import { get_status } from './status.ts'

const ROUTES: Record<string, Route> = {
  '/api/hello': {
    method: 'GET',
    // 只看设置里开没开，不管东西齐不齐：缺了什么，抽的时候会在提醒里说，在这里说没有，人就不知道缺什么了
    run: (): Hello => ({ ai: load_ai_settings().kind !== 'off' }),
  },
  '/api/recommend': {
    method: 'POST',
    async run(call) {
      const body = await read_body(call.req)
      const kit = load_kit()
      return pick(
        // 引擎默认不叫 AI，网页这边是设置里开着就叫
        { ...body, analysis: body.analysis ?? (kit.analyze ? 'ai' : 'none') },
        kit,
        { signal: call.signal, on_step: step_pusher(call) },
      )
    },
  },
  '/api/nearby': {
    method: 'GET',
    run: ({ query, signal }) =>
      nearby(from_query(query, ACCEPTS.nearby), load_kit(), { signal }),
  },
  '/api/status': { method: 'GET', run: get_status },
}

const host = process.env.RR_HOST || '127.0.0.1'
const port = await start_or_quit(() => read_port('RR_PORT', 8787))
await start_or_quit(load_kit) // 设置写得不对就不起，不等到抽的时候才说
const token = await start_or_quit(load_or_make_token)

listen(make_server(ROUTES, token), { host, port, port_env: 'RR_PORT', host_env: 'RR_HOST' }, (url) => {
  console.log(`内部 API 和手机网页开着了：${url}`)
  console.log(`令牌存在 ${config_file()} 的 api_token 里`)
  if (!is_loopback(host)) {
    console.log(
      `注意：RR_HOST 是 ${host}，现在外面也连得进来，靠的只有令牌。` +
        '而且走的是不加密的 http，同一个网络里的人可能看得到令牌，只在信得过的网络里这样开',
    )
  }
  console.log('按 Ctrl+C 停')
})

// 正在跑的 AI 是另外的进程，不管它的话，服务停了它还会接着跑
quit_on_signal(stop_ai)

/** 只有这台电脑自己连得进来的地址 */
function is_loopback(name: string): boolean {
  return name === 'localhost' || name === '::1' || name.startsWith('127.')
}
