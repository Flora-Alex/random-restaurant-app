// 假的 AI：没登录 Claude Code、不想花额度的时候，也能把“让 AI 看资料”这一步跑通。
// 它像 claude -p 那样从标准输入读一段 JSON，回同样样子的 JSON。内容是照固定办法算的，
// 同样的输入一定回同样的话。用法：
//   RR_AI_COMMAND="node samples/fake-ai.mjs" node src/cli.ts pick --ai
//
// 真的 AI 不一定听话，所以它还会装几种坏样子，用环境变量 FAKE_AI 选：
//   chatter     回话前后带废话（应该照常读出来）
//   codeblock   用代码块包着（应该照常读出来）
//   missing     少回一家
//   fit_string  fit 写成了字符串
//   is_error    说自己出错了
//   hang        一直不回
//   slow        好好回，但是慢三秒
//   veto        每一家都划掉

import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const MODES = [
  '', 'chatter', 'codeblock', 'missing', 'fit_string', 'is_error', 'hang', 'slow', 'veto',
]

const mode = process.env.FAKE_AI ?? ''
if (process.argv.includes('--version')) {
  console.log('假的 AI，不是真的 Claude Code')
} else if (!MODES.includes(mode)) {
  console.error(`FAKE_AI 没有 ${mode} 这一种，只有：${MODES.filter(Boolean).join('、')}`)
  process.exitCode = 1
} else if (mode === 'hang') {
  setInterval(() => {}, 1000) // 有个一直在走的计时器，程序就不会自己结束
} else {
  if (mode === 'slow') await sleep(3000)
  answer(JSON.parse(readFileSync(0, 'utf8'))) // 0 号就是标准输入
}

function answer({ want, places }) {
  const verdicts = places.map((place) => judge(place, want))
  if (mode === 'missing') verdicts.pop()

  const json = JSON.stringify({ places: verdicts })
  const said =
    {
      chatter: `好的，我看过了 {这几家}，结果是：${json} 祝你吃得开心！`,
      codeblock: `\`\`\`json\n${json}\n\`\`\``,
      is_error: '（假 AI）装作没有登录',
    }[mode] ?? json
  const is_error = mode === 'is_error'
  console.log(JSON.stringify({ type: 'result', is_error, result: said }))
  if (is_error) process.exitCode = 1 // 真的那个出错时也是一边回 JSON 一边出错退出
}

/** 只看远近：就在脚下是 1 分，3 公里以外是 0 分。评分和人均都没有的，算资料不够 */
function judge({ id, distance_m, rating, price_avg }, want) {
  const enough = rating !== null || price_avg !== null
  const near = Math.round(Math.max(0, 1 - distance_m / 3000) * 100) / 100
  const fit = enough ? near : 0.5
  return {
    id,
    fit: mode === 'fit_string' ? String(fit) : fit,
    veto: mode === 'veto',
    why: [
      `（假 AI）只看远近，给它 ${fit} 分`,
      ...(want === null ? [] : [`（假 AI）收到了你说的“${want}”`]),
    ],
    watch_out: enough ? [] : ['（假 AI）资料太少，说不准'],
    enough,
  }
}
