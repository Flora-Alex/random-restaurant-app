// 对外的数据长什么样。命令行、内部 API、MCP 都用这一套。
// 规矩：字段名小写加下划线；没有的值写 null，不省掉字段，也不拿 0 或空字符串冒充。

/** 店是谁给的：高德、Google、编的样例 */
export type SourceName = 'amap' | 'google' | 'sample'

/** cn 是中国大陆，intl 是其余（香港、澳门、台湾也算其余） */
export type Region = 'cn' | 'intl'

/** 一家店 */
export interface Place {
  /** 来源加冒号加它自己的编号，如 sample:cn-07 */
  id: string
  source: SourceName
  name: string
  /** 品类，给人看的，如“火锅店” */
  kind: string
  /** 品类，给程序比的。同一类的店这个值一样。null 是品类太笼统（如只写“中餐厅”），不拿来比 */
  kind_key: string | null
  /** 算不算正餐的地方。咖啡、甜品、酒吧这些不算 */
  is_meal: boolean
  lat: number
  lng: number
  /** 离查询点的直线距离，米 */
  distance_m: number
  address: string | null
  /** 0 到 5 */
  rating: number | null
  /** 多少人打过分。高德不给，就是 null */
  rating_count: number | null
  /** 人均，当地的钱 */
  price_avg: number | null
  /** 价位档，1 到 4，Google 给的 */
  price_level: number | null
  /** CNY、JPY 这种 */
  currency: string | null
  /** null 是不知道 */
  open_now: boolean | null
  /** 今天营业时间的说法。高德是它的原话，Google 是我们照它给的几样拼的一句 */
  open_text: string | null
  /** 几点关门，店当地的时间，HH:MM。认得出才填 */
  closes_at: string | null
  tags: string[]
  map_url: string | null
}

/** 半径最大能给多少，米 */
export const MAX_RADIUS_M = 5000

/** 一次请求。每一项都可以不给，不给就用默认值。默认值、范围、说明写在 params.ts */
export interface PickRequest {
  lat: number | null
  lng: number | null
  /** 一段地址或者地名。给了坐标就不看它 */
  address: string | null
  /** null 表示没给：从 1000 米开始找，不够再自动放宽 */
  radius_m: number | null
  budget_max: number | null
  /** 这次想吃什么、什么场合，用自己的话说的。只有 AI 分析时用得上 */
  want: string | null
  avoid: string[]
  any_time: boolean
  exclude_ids: string[]
  seed: number | null
  source: 'auto' | SourceName
  /** 要不要让 AI 看资料 */
  analysis: 'ai' | 'none'
  /** 把“现在”定在某一刻，演示和查问题用 */
  now: string | null
}

/** 做完了哪一步，和一句给人看的话。内部 API 边做边推的、MCP 发的进度就是它 */
export interface Step {
  /** 弄清在哪、找店、筛、抽几家细看、AI 看资料（要了才有）、定一家 */
  step: 'locate' | 'find' | 'filter' | 'draw' | 'ai' | 'pick'
  text: string
}

/** 每个原因筛掉了几家 */
export interface Dropped {
  excluded: number
  not_meal: number
  closed: number
  low_rating: number
  over_budget: number
  avoided: number
}

export interface Where {
  lat: number
  lng: number
  region: Region
  /** 这次实际用的半径 */
  radius_m: number
  /** 放宽过就是原来的半径，没放宽是 null */
  widened_from: number | null
  /** 请求里那句地址的原话。没用地址就是 null */
  address: string | null
  /** 照那句地址查到的地方叫什么。没用地址就是 null */
  resolved: string | null
}

/** AI 看过一家店的资料以后怎么说 */
export interface AiView {
  /** 合不合这次的要求，0 到 1 */
  fit: number
  /** 和请求里明说的要求正面冲突，被划掉了 */
  veto: boolean
  /** 资料够不够它下判断 */
  enough: boolean
  /** 它说的理由和提醒。只放在这里，不和程序写的事实混在一起，不然分不出哪句是查来的 */
  why: string[]
  watch_out: string[]
}

/** 定下来的店：Place 的全部字段，加上理由、提醒和链接 */
export interface PickedPlace extends Place {
  /** 为什么是它、要小心什么。都是程序按规则写的事实，AI 说的在 ai 那一栏 */
  why: string[]
  watch_out: string[]
  links: {
    map: string | null
    xiaohongshu: string | null
  }
  /** 没做 AI 分析就是 null */
  ai: AiView | null
}

/** 一次推荐的结果 */
export interface PickResult {
  pick: PickedPlace
  backups: PickedPlace[]
  /** 抽出来细看的那几家，按抽出来的次序。pick 和 backups 都在里面 */
  shortlist: PickedPlace[]
  pool: {
    found: number
    kept: number
    sampled: number
    dropped: Dropped
  }
  where: Where
  sources_used: SourceName[]
  seed: number
  ai_used: boolean
  notes: string[]
}

/** 只列不抽的结果：留下来的店，按底分从高到低 */
export interface NearbyResult {
  places: (Place & { score: number })[]
  pool: {
    found: number
    kept: number
    dropped: Dropped
  }
  where: Where
  sources_used: SourceName[]
  notes: string[]
}

/** 一个坐标算大陆还是其余、会去问哪个来源 */
export interface LocateResult {
  lat: number
  lng: number
  region: Region
  source: SourceName
  /** 请求里那句地址的原话，和照它查到的地方叫什么。没用地址就是 null */
  address: string | null
  resolved: string | null
  notes: string[]
}

export type ErrorKind =
  | 'no_place' // 附近一家合适的都没有
  | 'no_key' // 没配钥匙
  | 'quota' // 额度用完或问得太快
  | 'network' // 连不上
  | 'bad_response' // 对方回的东西看不懂
  | 'bad_args' // 参数不对
  | 'bad_token' // 没带令牌，或者令牌不对（只有内部 API 会回）
  | 'internal' // 程序自己出了毛病

/** 包在外面的那一层：成了带 data，没成带 error */
export type Reply<T> =
  | { ok: true; data: T }
  | { ok: false; error: { kind: ErrorKind; message: string; retry: boolean } }

/**
 * 我们自己抛的错。message 是直接给人看的大白话。
 * retry 的意思是：什么都不改，过一会儿再试一次有没有用。
 */
export class AppError extends Error {
  kind: ErrorKind
  retry: boolean

  constructor(kind: ErrorKind, message: string, retry = false) {
    super(message)
    this.kind = kind
    this.retry = retry
  }
}

/**
 * 没人等了就停在这里：对方断开了，或者这一次的时间用完了。
 * 结果反正送不出去，叫它的那边看一眼 signal 就知道是怎么回事，不会把这句话给人看。
 */
export function stop_if_gone(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new AppError('internal', '没人等了，做到一半停下来了')
}

/**
 * 做一步事。这一步里要是冒出不是我们自己抛的错，就是程序有毛病：
 * 换成一句人话，说清是哪一步，免得把一堆报错甩给对方。
 */
export async function at_step<T>(step: string, work: () => T | Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof AppError) throw error
    const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    throw new AppError(
      'internal',
      `${step}的时候程序自己出了毛病，不是你的问题。可以把这句话贴到项目的问题页：${reason.split('\n')[0]}`,
    )
  }
}
