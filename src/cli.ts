// 命令行。只做三件事：把参数读成一次请求、交给引擎、把结果打出来。
// 挑店的逻辑都在 engine/ 里，这里一点都不写。

import { readFileSync } from 'node:fs'
import type { ParseArgsOptionsConfig } from 'node:util'
import { parseArgs } from 'node:util'
import { stop_ai } from './ai/call.ts'
import { load_keys, load_or_make_token } from './config.ts'
import { locate, nearby, pick, preview, read_saved, say_distance } from './engine/pick.ts'
import type { Spot } from './geocode.ts'
import { load_kit } from './kit.ts'
import type { ParamName, RawRequest } from './params.ts'
import { ACCEPTS, bad, check_names, from_text, PARAM_NAMES, PARAMS } from './params.ts'
import type { HttpRequest } from './sources/ask.ts'
import { SOURCE_LABEL } from './sources/index.ts'
import type { Status } from './status.ts'
import { get_status } from './status.ts'
import type {
  LocateResult,
  NearbyResult,
  PickResult,
  Place,
  Reply,
  Where,
} from './types.ts'
import { AppError, at_step } from './types.ts'

interface Flag {
  /** 在命令行里叫什么，不带前面的两个减号 */
  flag: string
  /** 帮助里举的例子 */
  example?: string
  /** 后面不跟值的开关，写了就等于填上这个值 */
  turn_on?: unknown
  /** 开关的意思和 params.ts 里那句对不上时，另写一句 */
  say?: string
}

/** 每个参数在命令行里怎么写。是什么意思、默认多少、范围多大，都在 params.ts 里，这里不重复 */
const FLAGS: Record<ParamName, Flag> = {
  lat: { flag: 'lat', example: '31.2304' },
  lng: { flag: 'lng', example: '121.4737' },
  address: { flag: 'address', example: '上海人民广场' },
  radius_m: { flag: 'radius', example: '1000' },
  budget_max: { flag: 'budget', example: '100' },
  want: { flag: 'want', example: "'想吃点热乎的'" },
  avoid: { flag: 'avoid', example: '火锅,烧烤' },
  any_time: { flag: 'any-time', turn_on: true },
  exclude_ids: { flag: 'exclude', example: 'sample:cn-01,…' },
  seed: { flag: 'seed', example: '1' },
  source: { flag: 'source', example: 'auto' },
  analysis: {
    flag: 'ai',
    turn_on: 'ai',
    say: '让 AI 看过抽出来的几家再定哪家，再说说它怎么看。用哪种 AI 写在设置文件的 ai 里，没写就是关着',
  },
  now: { flag: 'now', example: '2026-12-29T12:10:00+08:00' },
}

const USAGE = `用法：node src/cli.ts <子命令> [参数]

子命令
  pick     抽一家
  nearby   只列出合适的店和底分，不抽。最多列底分最高的 20 家
  where    看一个坐标或者一段地址算大陆还是其余、会用哪个来源
  status   哪些来源能用、AI 能不能用、小本子里有几条
  link     打出一条带令牌的网址，在手机上打开它，手机网页就能用了，要给 --base

查问题用的子命令，都不联网。--source 要写明 amap 或 google；
看怎么查地址的，写 amap-geo 或 google-geo
  parse    把一份存好的返回读成店的列表（查地址的读成坐标），要给 --file
  request  只看会发什么请求，不发

参数
${PARAM_NAMES.map(show_flag).join('\n')}
  --base https://手机上访问的地址
      link 要用的：手机上打开这个网页时，地址是什么。写到域名和端口为止
  --file 某个.json
      parse 要读的文件。写 - 就从管道读，不用先存下来
  --json
      打印成给程序看的 JSON
  --help
      看这份用法`

function show_flag(name: ParamName): string {
  const { flag, example, say = PARAMS[name].say } = FLAGS[name]
  const many = PARAMS[name].type === 'list' ? '。可以写好几遍' : ''
  return `  --${flag}${example ? ` ${example}` : ''}\n      ${say}${many}`
}

const SEE_USAGE = '跑 node src/cli.ts --help 能看到全部用法'

const OPTIONS: ParseArgsOptionsConfig = {
  ...Object.fromEntries(
    PARAM_NAMES.map((name) => [
      FLAGS[name].flag,
      {
        type: FLAGS[name].turn_on === undefined ? 'string' : 'boolean',
        multiple: PARAMS[name].type === 'list',
      },
    ]),
  ),
  base: { type: 'string' },
  file: { type: 'string' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
}

// ---------- 读参数 ----------

interface Args {
  command: string | undefined
  help: boolean
  base: string | undefined
  file: string | undefined
  /** 范围对不对由引擎统一查，这里只管把字变成值 */
  request: RawRequest
}

function read_args(argv: string[]): Args {
  const { values, positionals } = parse(argv)
  if (positionals.length > 1) {
    throw new AppError('bad_args', `多了看不懂的字：${positionals.slice(1).join(' ')}`)
  }
  return {
    command: positionals[0],
    help: values.help === true,
    base: values.base as string | undefined,
    file: values.file as string | undefined,
    request: Object.fromEntries(
      PARAM_NAMES.filter((name) => values[FLAGS[name].flag] !== undefined).map((name) => [
        name,
        read_flag(name, values[FLAGS[name].flag]),
      ]),
    ),
  }
}

/** 不是挑店的参数，各只有一个子命令用得上 */
const ONLY_FOR = { base: 'link', file: 'parse' } as const

/** 给了用不上的参数要说出来，不悄悄忽略，不然人会以为它起作用了 */
function check_flags(command: string, args: Args): void {
  for (const [name, owner] of Object.entries(ONLY_FOR) as [keyof typeof ONLY_FOR, string][]) {
    if (args[name] !== undefined && command !== owner) {
      bad(`${command} 用不上 --${name}，它是给 ${owner} 用的。${SEE_USAGE}`)
    }
  }

  const call = (name: ParamName) => `--${FLAGS[name].flag}`
  const given = Object.keys(args.request) as ParamName[]
  if (command === 'link') {
    if (given.length > 0) bad(`link 用不上 ${call(given[0])}，它只收 --base。${SEE_USAGE}`)
    return
  }
  // 引擎里也会查，在这里先查是为了用命令行的叫法说话：--radius，不是 radius_m
  const job = command === 'pick' ? 'recommend' : command
  check_names(given, ACCEPTS[job as keyof typeof ACCEPTS], call)
}

/** 命令行里的一个参数变成请求里的一项 */
function read_flag(name: ParamName, given: unknown): unknown {
  const { flag, turn_on } = FLAGS[name]
  if (turn_on !== undefined) return turn_on
  const read = (text: string) => from_text(name, text, `--${flag}`)
  // 写了好几遍的，合到一起
  return Array.isArray(given) ? given.flatMap(read) : read(given as string)
}

function parse(argv: string[]) {
  // 西经、南纬是负数。parseArgs 会把“--lng -73.9”里的 -73.9 当成另一个参数，先接成 --lng=-73.9
  const args: string[] = []
  for (const arg of argv) {
    const last = args.at(-1)
    if (/^-\.?\d/.test(arg) && last?.startsWith('--') && !last.includes('=')) {
      args[args.length - 1] = `${last}=${arg}`
    } else {
      args.push(arg)
    }
  }

  let parsed
  try {
    parsed = parseArgs({ args, options: OPTIONS, allowPositionals: true, tokens: true })
  } catch (error) {
    // 自带的报错是英文，换成大白话。报错里用单引号括着出问题的那个参数
    const { code, message } = error as Error & { code?: string }
    const name = message.match(/'(-[^\s']*)/)?.[1] ?? ''
    const reason =
      code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION'
        ? `不认识的参数 ${name}`
        : `参数 ${name} 写得不对，看看是不是漏了值，或者多给了值`
    throw new AppError('bad_args', `${reason}。${SEE_USAGE}`)
  }

  // 写了两遍时 parseArgs 只留后一个，前一个悄悄没了，所以自己查一遍
  const names = parsed.tokens.filter((token) => token.kind === 'option').map((token) => token.name)
  const twice = names.find(
    (name, i) => names.indexOf(name) !== i && !OPTIONS[name]?.multiple,
  )
  if (twice) throw new AppError('bad_args', `参数 --${twice} 写了不止一遍，只留一个。${SEE_USAGE}`)
  return parsed
}

function read_file(path: string | undefined): string {
  if (path === undefined) throw new AppError('bad_args', '要用 --file 告诉我读哪个文件')
  try {
    return readFileSync(path === '-' ? 0 : path, 'utf8') // 0 号就是管道进来的那一头
  } catch {
    throw new AppError('bad_args', `读不到这个文件：${path}。看看路径写得对不对`)
  }
}

// ---------- 带令牌的网址 ----------

interface Link {
  url: string
  notes: string[]
}

/** 令牌放在 # 后面：这一段浏览器只留给网页自己看，不发给服务器，也就不会进谁的访问记录 */
function make_link({ base }: Args): Link {
  const example = '比如 node src/cli.ts link --base https://手机上访问的地址'
  if (base === undefined) bad(`要用 --base 告诉我手机上打开这个网页时，地址是什么，${example}`)
  const url = URL.parse(base)
  // 网页固定在最外面那一层，所以后面不能再带别的
  const is_plain = url !== null && /^https?:$/.test(url.protocol) && url.href === `${url.origin}/`
  if (!is_plain) {
    bad(`--base 要写成 https:// 开头的地址，写到域名和端口为止，后面不要带别的，${example}`)
  }

  const notes = ['下面这条网址里有令牌，只在你自己的设备上打开']
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    notes.push('这个地址不是 https：浏览器不给定位，只能输地址；同一个网络里的人也可能看得到令牌')
  }
  return { url: `${url.origin}/#token=${encodeURIComponent(load_or_make_token())}`, notes }
}

function show_link({ url, notes }: Link): string {
  return [...show_notes(notes), url].join('\n')
}

// ---------- 打给人看 ----------

function show_pick(result: PickResult): string {
  const { pick: chosen, backups, pool, where, notes, seed, ai_used } = result
  const lines = [
    ...show_notes(notes),
    ...show_spot(where),
    `就去这家：${chosen.name}`,
    `  ${facts(chosen)}`,
  ]
  if (chosen.links.map !== null) lines.push(`  地图：${chosen.links.map}`)
  if (chosen.links.xiaohongshu !== null) lines.push(`  小红书：${chosen.links.xiaohongshu}`)
  lines.push('', '为什么是它', ...chosen.why.map((text) => `  - ${text}`))
  if (chosen.watch_out.length > 0) {
    lines.push('', '要小心', ...chosen.watch_out.map((text) => `  - ${text}`))
  }
  const { why = [], watch_out = [] } = chosen.ai ?? {}
  if (why.length + watch_out.length > 0) {
    lines.push('', 'AI 怎么看', ...why.map((text) => `  - ${text}`))
    lines.push(...watch_out.map((text) => `  - 要小心：${text}`))
  }
  if (backups.length > 0) {
    lines.push('', '备选', ...backups.map((place) => `  - ${place.name}：${facts(place)}`))
  }
  lines.push(
    '',
    `找到 ${pool.found} 家，筛完剩 ${pool.kept} 家，抽了 ${pool.sampled} 家细看，种子 ${seed}`,
  )
  if (ai_used) lines.push(`AI 看过抽出来的这 ${pool.sampled} 家的资料，它看好的更容易抽中`)
  return lines.join('\n')
}

function show_nearby(result: NearbyResult): string {
  const { places, pool, where, notes } = result
  return [
    ...show_notes(notes),
    ...show_spot(where),
    '底分  店',
    ...places.map((place) => `${place.score.toFixed(2)}  ${place.name}：${facts(place)}`),
    '',
    `找到 ${pool.found} 家，筛完剩 ${pool.kept} 家`,
  ].join('\n')
}

function show_locate(result: LocateResult): string {
  const { lat, lng, region, source, notes } = result
  const area = region === 'cn' ? '大陆' : '其余（大陆以外）'
  const line = `${lat}, ${lng} 算${area}，会用的来源：${SOURCE_LABEL[source]}`
  return [...show_notes(notes), ...show_spot(result), line].join('\n')
}

/** 每家店先一行要点，再把每个字段原样列出来，null 和空的也看得见 */
function show_places({ places, notes }: { places: Place[]; notes: string[] }): string {
  const blocks = places.map((place) => {
    const fields = Object.entries(place).map(([name, value]) => `${name}=${JSON.stringify(value)}`)
    return `${place.name}：${facts(place)}\n  ${fields.join(' ')}\n`
  })
  return [...show_notes(notes), ...blocks, `一共读出 ${places.length} 家`].join('\n')
}

function show_saved_spot({ spot, notes }: { spot: Spot | null; notes: string[] }): string {
  const line = spot
    ? `查到的是：${spot.name ?? '（没说叫什么）'}\n坐标：${spot.lat}, ${spot.lng}（手机和浏览器用的那种）`
    : '没查到这个地方'
  return [...show_notes(notes), line].join('\n')
}

function show_requests(
  { requests, notes }: { requests: HttpRequest[]; notes: string[] },
  source: unknown,
): string {
  const blocks = requests.map(({ method, url, headers, body }, i) => {
    const lines = [`第 ${i + 1} 个请求`, `${method} ${url}`]
    lines.push(...Object.entries(headers).map(([name, value]) => `${name}: ${value}`))
    if (body !== null) lines.push('', JSON.stringify(JSON.parse(body), null, 2))
    return lines.join('\n')
  })
  const how = String(source).endsWith('-geo')
    ? '真的问的时候就发这一个'
    : source === 'google'
      ? '真的问的时候这两个会同时发，一个按热度排，一个按远近排'
      : '这些是最多会发的，一页一页按次序问，哪一页没装满就不再问下一页'
  const tip = `只是给你看，没有发出去。${how}`
  return [...notes.map((note) => `注意：${note}`), tip, ...blocks].join('\n\n')
}

function show_notes(notes: string[]): string[] {
  return notes.length === 0 ? [] : [...notes.map((note) => `注意：${note}`), '']
}

/** 照地址查的，说一声查到的是哪里：同名的地方很多，查错了人才看得出来 */
function show_spot({ address, resolved }: Pick<Where, 'address' | 'resolved'>): string[] {
  return resolved === null ? [] : [`“${address}”查到的是：${resolved}`, '']
}

/** 一家店的要点，排成一行 */
function facts(place: Place): string {
  return [
    place.kind,
    say_distance(place.distance_m),
    say_price(place),
    place.rating === null ? '没有评分' : `评分 ${place.rating.toFixed(1)}`,
    say_hours(place),
  ].join('，')
}

function say_price({ price_avg, price_level, currency }: Place): string {
  if (price_avg !== null) {
    const unit = { CNY: '元', JPY: '日元' }[currency ?? ''] ?? currency ?? ''
    return `人均 ${price_avg} ${unit}`.trim()
  }
  return price_level === null ? '人均不明' : `价位 ${price_level} 档（共 4 档）`
}

function say_hours({ source, open_now, open_text, closes_at }: Place): string {
  if (open_now === null) return '营业时间不明'
  // Google 那边的 open_text 本来就是写给人看的一句话，如“营业中，到 22:00”
  if (source === 'google' && open_text !== null) return open_text
  if (!open_now) return `现在关着门（${open_text}）`
  return closes_at === null ? '全天营业' : `营业到 ${closes_at}`
}

// ---------- 子命令 ----------

function show_status({ sources, ai, notebook, notes }: Status): string {
  return [
    ...show_notes(notes),
    '来源',
    ...sources.map(({ name, has_key }) => {
      // 有钥匙不等于能用：对不对要真的抽一次才知道，这里没去试
      const key = has_key === null ? '不用钥匙，能用' : has_key ? '有钥匙（没有真的去试）' : '没有钥匙，用不了'
      return `  ${SOURCE_LABEL[name]}：${key}`
    }),
    `AI：${ai.say}`,
    `小本子：${notebook.count} 条，放在 ${notebook.folder}`,
  ].join('\n')
}

const AI_NOT_ASKED = '设置里开着 AI，这次没用。要让它看，加 --ai'

const COMMANDS = ['pick', 'nearby', 'where', 'status', 'link', 'parse', 'request']

async function run(argv: string[]): Promise<{ data: unknown; text: string }> {
  const args = read_args(argv)
  const { command, help, file, request } = args
  if (help) return { data: { usage: USAGE }, text: USAGE }
  if (command === undefined) throw new AppError('bad_args', `要告诉我做什么。\n\n${USAGE}`)
  if (!COMMANDS.includes(command)) {
    throw new AppError('bad_args', `没有“${command}”这个子命令。${SEE_USAGE}`)
  }
  check_flags(command, args)

  if (command === 'pick') {
    const kit = load_kit()
    const data = await pick(request, kit)
    // 网页会自己叫 AI，命令行不会。不说一声，刚配好 AI 的人会以为没配对
    if (kit.analyze && request.analysis === undefined) data.notes.unshift(AI_NOT_ASKED)
    return { data, text: show_pick(data) }
  }
  if (command === 'nearby') {
    const data = await nearby(request, load_kit())
    return { data, text: show_nearby(data) }
  }
  if (command === 'where') {
    const data = await locate(request, load_keys())
    return { data, text: show_locate(data) }
  }
  if (command === 'status') {
    const data = await get_status()
    return { data, text: show_status(data) }
  }
  if (command === 'link') {
    const data = make_link(args)
    return { data, text: show_link(data) }
  }
  if (command === 'parse') {
    const data = read_saved(request, read_file(file), load_keys())
    return { data, text: 'spot' in data ? show_saved_spot(data) : show_places(data) }
  }
  // 前面查过一定是认得的子命令，走到这里只剩 request
  const data = preview(request)
  return { data, text: show_requests(data, request.source) }
}

// ---------- 从这里开始跑 ----------

// 半路被停掉（Ctrl+C，或者别的程序让它停）：正在等的 AI 是另外的进程，不一起停掉它会一直挂着。
// 退出码是老规矩：128 加上信号的编号
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
  process.on(signal, () => {
    stop_ai()
    process.exit(code)
  })
}

const argv = process.argv.slice(2)
// 参数本身写错时也要按 JSON 回，所以不等解析完，先看一眼有没有 --json
const as_json = argv.includes('--json')

try {
  // 引擎里已经分步接过一遍，这里兜住剩下的，保证任何毛病都用同一层回
  const { data, text } = await at_step('处理这条命令', () => run(argv))
  print_reply({ ok: true, data }, text)
} catch (error) {
  if (!(error instanceof AppError)) throw error // at_step 已经都换过了，这里只是让类型说得通
  const { kind, message, retry } = error
  print_reply({ ok: false, error: { kind, message, retry } }, message)
  // 附近没有合适的店不算出错，别的才算
  if (kind !== 'no_place') process.exitCode = 1
}

function print_reply(reply: Reply<unknown>, text: string): void {
  if (as_json) console.log(JSON.stringify(reply, null, 2))
  else if (reply.ok || reply.error.kind === 'no_place') console.log(text)
  else console.error(text)
}
