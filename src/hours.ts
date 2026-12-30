// 把营业时间的原话（如“11:00-14:00 17:00-21:30”）认成“现在开没开、几点关门、几点开门”。
// 样例来源和高德来源共用。
//
// 最要紧的一条：只认写得干净的，别的都算不知道。
// 所以下面列的是“认得的”，不是“要小心的”：要小心的写法永远列不完，
// “下午5:00-9:00”“周二休息，10:00-22:00”“外卖24小时”都会认错。
// 把开着的店当成关着，它会悄悄被筛掉；把关着的当成开着，会把人带到关门的店。
// 算不知道的会留下，并提醒去之前看一眼。
//
// 这里的时间都用“从今天零点起过了多少分钟”表示：12:10 是 730，明天零点是 1440。

const DAY = 24 * 60

export interface Hours {
  /** null 是认不出来 */
  open_now: boolean | null
  /** 明说了今天不营业（暂停营业这一类），晚点去也没用 */
  closed_today: boolean
  /** 正开着：眼下这一段的结尾。没开：今天最后一段的结尾。全天营业、今天不营业、只说了“休息中”、认不出来：null */
  closes_at: string | null
  /** 正开着的时候，还有几分钟关门。别的情况是 null */
  closes_in_minutes: number | null
  /** 没开的时候，今天接下来几点开。今天不会再开了就是 null */
  opens_at: string | null
}

// 下面三张单子：把空白和标点去掉以后，整条正好等于其中一句才算

/** 今天不营业 */
const CLOSED_TODAY = [
  '暂停营业', '暂停营业中', '暂不营业', '暂停服务', '停业', '已停业', '停业中', '暂时停业', '永久停业',
  '歇业', '已歇业', '歇业中', '今日休息', '今日不营业', '今日店休', '店休', '不营业',
]

/** 说的是眼下没开，可能只是午休，晚点去也许就开了 */
const CLOSED_NOW = ['休息中', '已打烊', '打烊']

/** 全天开着 */
const ALL_DAY = ['24小时', '24小时营业', '全天', '全天营业', '全天24小时营业', '24小时全天营业']

/** 一段营业时间，如“11:00-14:00”“17:00-次日02:00”。中间的连接号什么写法都有 */
const SPAN = /(\d{1,2}):(\d{2})\s*[-~～至到—–]+\s*(次日|翌日|第二天)?\s*(\d{1,2}):(\d{2})/g

/** 时间段以外，只许剩下空白、标点和这些无害的字 */
const HARMLESS =
  /^(?:营业时间|营业|今日|今天|每天|每日|周一至周日|周一到周日|星期一至星期日|全年无休|全年|无休|[\s\p{P}\p{S}])*$/u

export const UNKNOWN: Hours = {
  open_now: null,
  closed_today: false,
  closes_at: null,
  closes_in_minutes: null,
  opens_at: null,
}

export function read_hours(said: string | null, minutes: number): Hours {
  if (said === null) return UNKNOWN
  // 先把全角的数字和标点换成半角的，“１０：００－２２：００”就和“10:00-22:00”一样了
  const text = said.normalize('NFKC')

  const only_words = text.replace(/[\s\p{P}\p{S}]/gu, '') // 去掉空白和标点
  if (CLOSED_TODAY.includes(only_words)) return { ...UNKNOWN, open_now: false, closed_today: true }
  if (CLOSED_NOW.includes(only_words)) return { ...UNKNOWN, open_now: false }
  if (ALL_DAY.includes(only_words)) return { ...UNKNOWN, open_now: true }

  const spans = [...text.matchAll(SPAN)].map(([, h1, m1, next_day, h2, m2]) => {
    const start = Number(h1) * 60 + Number(m1)
    const end = Number(h2) * 60 + Number(m2)
    // 写明了“次日”，或者结尾不比开头晚，都是跨过了半夜，结尾算到明天去，如 18:00-02:00
    return { start, end: next_day || end <= start ? end + DAY : end }
  })
  // 换成空格而不是直接删掉，免得前后的字粘到一起，凑成别的词
  const rest = text.replace(SPAN, ' ')
  if (spans.length === 0 || !HARMLESS.test(rest)) return UNKNOWN

  // 昨天跨过半夜的那一段，凌晨还开着；明天的也接上，好看出是不是一直不关门
  const around = [-DAY, 0, DAY].flatMap((shift) =>
    spans.map(({ start, end }) => ({ start: start + shift, end: end + shift })),
  )
  // 几段可能重叠或者首尾相接，所以走到一段的结尾时，再看有没有别的段接着开
  let until = minutes
  while (until < minutes + DAY) {
    const next = around.find(({ start, end }) => start <= until && until < end)
    if (!next) break
    until = next.end
  }

  if (until >= minutes + DAY) return { ...UNKNOWN, open_now: true }
  if (until > minutes) {
    return {
      ...UNKNOWN,
      open_now: true,
      closes_at: to_clock(until),
      closes_in_minutes: until - minutes,
    }
  }
  const later = spans.map(({ start }) => start).filter((start) => start > minutes)
  return {
    ...UNKNOWN,
    open_now: false,
    closes_at: to_clock(Math.max(...spans.map(({ end }) => end))),
    opens_at: later.length > 0 ? to_clock(Math.min(...later)) : null,
  }
}

/** 730 写成 12:10。超过一天的绕回来，1560 写成 02:00 */
export function to_clock(minutes: number): string {
  const two = (n: number) => String(n).padStart(2, '0')
  return `${two(Math.floor(minutes / 60) % 24)}:${two(minutes % 60)}`
}

/** 店当地现在是星期几、几点，说成一句，如“星期二 12:10” */
export function say_now(now: Date, utc_offset_minutes: number): string {
  // 把时刻挪动时差那么多，再按世界标准时间去读，读出来的就是店当地的星期几
  const day = new Date(now.getTime() + utc_offset_minutes * 60_000).getUTCDay()
  return `星期${'日一二三四五六'[day]} ${to_clock(local_minutes(now, utc_offset_minutes))}`
}

/**
 * 店当地现在是几点（0 到 1439 分钟）。
 * 只看店那边比世界标准时间快几分钟，跟这台电脑的时区无关。
 */
export function local_minutes(now: Date, utc_offset_minutes: number): number {
  const utc = now.getUTCHours() * 60 + now.getUTCMinutes()
  return (((utc + utc_offset_minutes) % DAY) + DAY) % DAY
}
