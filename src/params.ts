// 一次请求有哪些参数，只在这里写一份：叫什么、什么类型、默认值、范围、一句说明。
// 命令行、内部 API、MCP 都从这里来：查对不对用 check_request，
// 把字变成值用 from_text（网址里的用 from_query），给外面的 AI 看的参数说明用 json_schema。
// 要加一个参数：先在 types.ts 的 PickRequest 里加一行，再在下面加一条。

import type { PickRequest } from './types.ts'
import { AppError, MAX_RADIUS_M } from './types.ts'

export type ParamName = keyof PickRequest

/** 外面刚递进来的样子：哪些给了、是不是说好的类型，都还没查 */
export type RawRequest = { [name in ParamName]?: unknown }

export interface Param {
  /** 出错时怎么称呼它，如“纬度” */
  label: string
  /** moment 是带时区的时间，写成字；list 是一串字 */
  type: 'number' | 'integer' | 'boolean' | 'text' | 'list' | 'moment'
  /** 没给的时候当它是什么。null 是“没给”本身有意思，引擎自己看着办 */
  default: string | number | boolean | null | readonly string[]
  /** 最小、最大，两头都算在内 */
  min?: number
  max?: number
  /** 要比这个数大，等于也不行 */
  more_than?: number
  unit?: string
  /** 只能是这几个里的一个 */
  choices?: readonly string[]
  /** 最多留多少个字，多了截掉，不算错 */
  cut_at?: number
  /** 最多几个字，多了算错 */
  max_length?: number
  /** 一句说明，给人看，也给外面的 AI 看 */
  say: string
  /** 只对外面的 AI 多说的几句（写进 JSON Schema），命令行的帮助里不出现 */
  tell_ai?: string
}

const WANT_MAX = 200
const ADDRESS_MAX = 100

export const PARAMS: Record<ParamName, Param> = {
  lat: {
    label: '纬度', type: 'number', default: null, min: -90, max: 90,
    say: '你在哪：纬度，手机和浏览器给的那种（WGS-84）。用样例数据时可以不给',
  },
  lng: {
    label: '经度', type: 'number', default: null, min: -180, max: 180,
    say: '你在哪：经度，和纬度一起给',
    tell_ai: '用户没给坐标就用 address，不要自己估一个坐标填进来',
  },
  address: {
    label: '地址', type: 'text', default: null, max_length: ADDRESS_MAX,
    say: `一段地址或者地名，带上城市更准，如“上海人民广场”，最多 ${ADDRESS_MAX} 个字。给了坐标就不看它`,
    tell_ai: '用户只说了“人民广场”这种很多城市都有的名字，先从对话里弄清是哪个城市，弄不清就问',
  },
  radius_m: {
    label: '半径', type: 'integer', default: null, min: 200, max: MAX_RADIUS_M, unit: '米',
    say: `找多远，200 到 ${MAX_RADIUS_M} 米。不给就从 1 公里起，不够自动放宽`,
    tell_ai: '用户没说多远就不要给',
  },
  budget_max: {
    label: '预算', type: 'number', default: null, more_than: 0,
    say: '人均最多多少，当地的钱',
    tell_ai: '在日本就是日元，在大陆就是人民币，要按店那边的钱换算好。用户没说就不要给',
  },
  want: {
    label: '想吃什么', type: 'text', default: null, cut_at: WANT_MAX,
    say: `这次想吃什么、什么场合，用自己的话说，最多 ${WANT_MAX} 个字。只有让 AI 看资料时才用得上`,
    tell_ai: 'analysis 是 none 时不用给：用户明说了想吃什么，由你从 shortlist 里挑合要求的，怎么挑见这个工具的说明',
  },
  avoid: {
    label: '不想吃的', type: 'list', default: [],
    say: '不想吃的。店名、品类、特色里含这些字的去掉',
    tell_ai: '是按字对的，不懂意思：用户说不吃辣，要拆成 ["川菜", "湘菜", "火锅", "麻辣"] 这样的词',
  },
  any_time: {
    label: '不管开没开', type: 'boolean', default: false,
    say: '不管现在开没开（今天不营业的还是不要）',
  },
  exclude_ids: {
    label: '不要的店', type: 'list', default: [],
    say: '这几家不要，写店的编号。换一家的时候，把已经给过的放进来',
    tell_ai: '编号就是结果里每家店的 id，照抄，如 "amap:B0EXAMPLE01"。这一次对话里给过的都要放，不只是上一家',
  },
  seed: {
    label: '种子', type: 'integer', default: null, min: 0, max: 0xffffffff,
    say:
      '随机种子，0 到 4294967295。种子、候选的店、“现在”、小本子这四样都一样，抽出来的才一定一样；' +
      '让真的 AI 看过资料的不保证，它每次说的不一样',
    tell_ai: '平时不要给，给了就不随机了。想重来一遍同样的结果才用',
  },
  source: {
    label: '来源', type: 'text', default: 'auto', choices: ['auto', 'amap', 'google', 'sample'],
    say: '去哪家找店：auto 按坐标选，amap 是高德，google 是 Google，sample 是编的样例',
    tell_ai: '平时不要给。用户明说要用哪家，或者要看样例，才给',
  },
  analysis: {
    // 内部 API 没给的时候，设置里开着 AI 就要当成 ai。那是它自己的事，由它填好了再交过来
    label: '要不要 AI 分析', type: 'text', default: 'none', choices: ['ai', 'none'],
    say: '要不要让 AI 看过资料再定哪家、说说它怎么看。ai 是要，none 是不要',
    tell_ai: '不用给：这一项是另外再叫一个 AI，又慢又重复。你自己就是 AI，看 shortlist 来讲理由就行',
  },
  now: {
    label: '“现在”', type: 'moment', default: null,
    say: '把“现在”定在某一刻，演示和查问题用。要带时区，比如 2026-12-29T12:10:00+08:00',
    tell_ai: '平时不要给，不给就是此刻',
  },
}

export const PARAM_NAMES = Object.keys(PARAMS) as ParamName[]

/**
 * 做哪件事收哪些参数，三个入口都照这一份。给了不收的要说出来，不悄悄忽略。
 * recommend 是抽一家（命令行里叫 pick）；parse、request 只有命令行有。
 */
export const ACCEPTS = {
  recommend: PARAM_NAMES,
  // 只列不抽，所以种子、想吃什么、要不要 AI 分析都用不上
  nearby: [
    'lat', 'lng', 'address', 'radius_m', 'budget_max', 'avoid', 'any_time', 'exclude_ids', 'source',
    'now',
  ],
  where: ['lat', 'lng', 'address', 'source'],
  status: [],
  parse: ['source', 'lat', 'lng', 'now'],
  request: ['source', 'lat', 'lng', 'address', 'radius_m'],
} satisfies Record<string, ParamName[]>

// ---------- 查对不对 ----------

/** 补上默认值，不对的当场说清楚。三个入口递进来的都要过这一道 */
export function check_request(
  input: RawRequest,
  known: ParamName[] = PARAM_NAMES,
): PickRequest {
  check_names(Object.keys(input), known)
  const values = PARAM_NAMES.map((name) => [name, check_value(PARAMS[name], input[name])])
  // 每一项都照上面那份定义查过了，所以可以放心说它就是 PickRequest
  const req = Object.fromEntries(values) as PickRequest

  if ((req.lat === null) !== (req.lng === null)) bad('纬度和经度要一起给，现在只有一个')
  return req
}

/**
 * 名字写错的（如把 radius_m 写成 radius）、这里不收的，都要说出来。悄悄忽略的话，人会以为它起作用了。
 * call 是把名字换成对方眼里的叫法，命令行用它换成 --radius 这种。
 */
export function check_names(
  given: string[],
  known: ParamName[],
  call: (name: ParamName) => string = (name) => name,
): void {
  const strange = given.find((name) => !known.includes(name as ParamName))
  if (strange === undefined) return
  const list = known.length > 0 ? `这里认得的有：${known.map(call).join('、')}` : '这里一个参数都不收'
  bad(`不认识的参数 ${cut(call(strange as ParamName), 40)}。${list}`)
}

/** 哪几句话太长被截掉了，各说一句，免得人以为全看进去了 */
export function cut_notes(input: RawRequest): string[] {
  return PARAM_NAMES.flatMap((name) => {
    const { label, cut_at } = PARAMS[name]
    const said = input[name]
    if (cut_at === undefined || typeof said !== 'string' || [...said.trim()].length <= cut_at) return []
    return [`“${label}”那句话太长，只看了前 ${cut_at} 个字`]
  })
}

function check_value(param: Param, value: unknown): unknown {
  const { label, type, choices, cut_at, max_length = Infinity } = param
  // 复制一份再给出去，免得谁往默认的那个空数组里加东西，下一次请求也带上了
  if (value === undefined || value === null) return structuredClone(param.default)

  if (type === 'number' || type === 'integer') return check_number(param, value)
  if (type === 'boolean') {
    return typeof value === 'boolean' ? value : bad(`${label}只能是 true 或者 false`)
  }
  if (type === 'list') {
    if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
      bad(`${label}要是一串字，比如 ["火锅", "烧烤"]`)
    }
    // 空的词要去掉：任何店名都“包含”空字，留着会把店全筛光
    return value.map((item: string) => item.trim()).filter((item) => item !== '')
  }

  if (choices) {
    return choices.includes(value as string)
      ? value
      : bad(`${label}只能是 ${choices.join('、')} 里的一个`)
  }
  if (type === 'moment') {
    return typeof value === 'string' && is_moment(value)
      ? value
      : bad(`${label}要写成真有的、带时区的时间，比如 2026-12-29T12:10:00+08:00`)
  }
  if (typeof value !== 'string') bad(`${label}要是一段字`)
  const text = value.trim()
  const length = [...text].length
  if (length > max_length) bad(`${label}最多 ${max_length} 个字，现在有 ${length} 个`)
  // 只有空格的等于没说
  return cut(text, cut_at ?? Infinity) || null
}

function check_number(param: Param, value: unknown): number {
  const { label, type, min = -Infinity, max = Infinity, more_than, unit } = param
  if (typeof value !== 'number') return bad(`${label}要是一个数`)
  if (more_than !== undefined) {
    return value > more_than ? value : bad(`${label}要是一个大于 ${more_than} 的数`)
  }
  // 反过来写成“在范围里才行”，NaN 这种跟谁比都不成立的也会被拦下
  const in_range = value >= min && value <= max
  if (type === 'number') return in_range ? value : bad(`${label}要在 ${min} 到 ${max} 之间`)
  return in_range && Number.isInteger(value)
    ? value
    : bad(`${label}要是 ${min} 到 ${max} 之间的整数${unit ? `，单位是${unit}` : ''}`)
}

/** 一定要带时区：不带的话，同一句话在不同时区的电脑上会是不同的时刻 */
function is_moment(text: string): boolean {
  const parts = text.match(
    /^(\d{4})-(\d\d)-(\d\d)T\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)$/i,
  )
  if (!parts || Number.isNaN(Date.parse(text))) return false
  // 2 月 30 日这种，Date 不报错，会悄悄算成 3 月 2 日。所以再倒回来比一下月和日
  const [year, month, day] = parts.slice(1, 4).map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/** 最多留这么多个字。按一个个字数，不会把一个表情切成两半 */
export function cut(text: string, max: number): string {
  return [...text].slice(0, max).join('')
}

// ---------- 把字变成值 ----------

/**
 * 命令行和网址里的参数全是字，照定义变成该有的样子。范围对不对留给 check_request。
 * called 是对方眼里它叫什么，如 --lat，报错的时候用。
 */
export function from_text(name: ParamName, text: string, called: string): unknown {
  const { type } = PARAMS[name]
  if (type === 'number' || type === 'integer') {
    const value = Number(text)
    // Number('') 是 0，要单独拦下来
    if (text.trim() === '' || !Number.isFinite(value)) {
      bad(`${called} 后面要跟一个数，收到的是“${text}”`)
    }
    return value
  }
  if (type === 'boolean') {
    if (text !== 'true' && text !== 'false') {
      bad(`${called} 只能写 true 或者 false，收到的是“${text}”`)
    }
    return text === 'true'
  }
  if (type === 'list') return text.split(/[,，]/) // 中文逗号也认
  return text
}

/** 读网址问号后面的那一串，如 ?lat=31.2&avoid=火锅,烧烤。known 是这个接口认得哪几个参数 */
export function from_query(query: URLSearchParams, known: ParamName[]): RawRequest {
  const names = [...new Set(query.keys())] as ParamName[]
  check_names(names, known)
  return Object.fromEntries(
    names.map((name) => {
      const texts = query.getAll(name)
      const { type } = PARAMS[name]
      if (type === 'list') return [name, texts.flatMap((text) => from_text(name, text, name))]
      if (texts.length > 1) bad(`参数 ${name} 写了不止一遍，只留一个`)
      // 网址里的加号就是空格，时区前面那个加号会这样没掉。光说“时间写得不对”人看不出来
      if (type === 'moment' && texts[0].includes(' ')) {
        bad(`${name} 里的加号在网址里要写成 %2B，不然会变成空格，如 2026-12-29T12:10:00%2B08:00`)
      }
      return [name, from_text(name, texts[0], name)]
    }),
  )
}

// ---------- 给外面的 AI 看的参数说明 ----------

/** 生成 JSON Schema（一种写“参数长什么样”的通用格式，MCP 的工具要用）。可以只要其中几个参数 */
export function json_schema(names: ParamName[] = PARAM_NAMES): Record<string, unknown> {
  return {
    type: 'object',
    properties: Object.fromEntries(names.map((name) => [name, describe(PARAMS[name])])),
    additionalProperties: false,
  }
}

const SCHEMA_TYPE = {
  number: { type: 'number' },
  integer: { type: 'integer' },
  boolean: { type: 'boolean' },
  text: { type: 'string' },
  list: { type: 'array', items: { type: 'string' } },
  moment: { type: 'string', format: 'date-time' },
}

function describe(param: Param): Record<string, unknown> {
  const { type, min, max, more_than, max_length, choices, say, tell_ai } = param
  return {
    ...SCHEMA_TYPE[type],
    description: tell_ai ? `${say}。${tell_ai}` : say,
    ...(min !== undefined && { minimum: min }),
    ...(max !== undefined && { maximum: max }),
    ...(more_than !== undefined && { exclusiveMinimum: more_than }),
    ...(max_length !== undefined && { maxLength: max_length }),
    ...(choices && { enum: choices }),
    // 默认是 null 的不写：不给就是了。cut_at 也不写成上限，多了是截掉，不是错
    ...(param.default !== null && { default: param.default }),
  }
}

export function bad(message: string): never {
  throw new AppError('bad_args', message)
}
