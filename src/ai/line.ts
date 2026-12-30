// 排队：同时最多几个在做，多的等前面的做完。每一种 AI 各排各的队。

import { AiFailed } from './failed.ts'

export interface Line {
  /** 等到轮到自己。等过了 patience 毫秒、或者 signal 来了，就不等了 */
  take_turn(patience: number, signal?: AbortSignal): Promise<void>
  /** 做完了，把位子让给下一个。轮到过的一定要还 */
  give_turn(): void
}

export function make_line(max_at_once: number): Line {
  let busy = 0
  /** 在等的，先来的在前。轮到谁就叫一下谁 */
  const waiting: (() => void)[] = []

  return {
    async take_turn(patience, signal) {
      if (busy < max_at_once) {
        busy++
        return
      }
      await new Promise<void>((go, fail) => {
        const leave = () => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', give_up)
        }
        const my_turn = () => {
          leave()
          go()
        }
        const give_up = () => {
          leave()
          waiting.splice(waiting.indexOf(my_turn), 1)
          fail(new AiFailed('AI 正忙'))
        }
        const timer = setTimeout(give_up, patience)
        signal?.addEventListener('abort', give_up)
        waiting.push(my_turn)
      })
    },

    give_turn() {
      const next = waiting.shift()
      // 有人在等就把位子直接让给他，人数不变
      if (next) next()
      else busy--
    },
  }
}
