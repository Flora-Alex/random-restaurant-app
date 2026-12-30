// 网页的主干：页面上有哪些会变的东西，点了每个按钮做什么。页面长什么样在 index.html 里。
//
//   api.js      跟后台要一家店
//   place.js    你在哪
//   filters.js  条件
//   token.js    令牌
//   say.js      把资料变成给人看的字
//   wide.js     窗口够不够宽，要不要分左右两栏

import {
  computed, createApp, nextTick, reactive, ref, watch,
} from './vendor/vue.esm-browser.prod.js'
import { ask_hello, recommend } from './api.js'
import { load_filters, RADIUS_CHOICES, save_filters, say_filters, to_request } from './filters.js'
import { use_place } from './place.js'
import { say_ai, say_facts, say_pool } from './say.js'
import { find_token, load_token, save_token } from './token.js'
import { is_wide } from './wide.js'

function setup() {
  // ---------- 令牌 ----------

  /** 空的就是还没有，页面只显示粘令牌的那个框 */
  const token = ref(load_token())
  const pasted = ref('')
  const token_problem = ref('')

  function set_token(value) {
    token.value = value
    save_token(value)
  }

  function use_pasted() {
    const found = find_token(pasted.value)
    if (found === null) {
      token_problem.value = '这里面没找到令牌，把那条网址整条复制，再粘一次'
      return
    }
    set_token(found)
    pasted.value = ''
    token_problem.value = ''
  }

  /** 用 link 打出来的网址打开时，令牌在 # 后面。存好就把那一段抹掉，免得留在地址栏里被人看到 */
  function take_token_from_url() {
    if (!location.hash.startsWith('#token=')) return
    const found = find_token(location.hash)
    if (found !== null) set_token(found)
    history.replaceState(null, '', location.pathname)
  }
  take_token_from_url()
  // 页面本来就开着、又在同一页里打开那条网址时，只有 # 后面变了，浏览器不会重新加载
  window.addEventListener('hashchange', take_token_from_url)

  /** 令牌不对：扔掉它，正在抽的也停下，页面回到粘令牌的那个框 */
  function drop_token() {
    running?.abort()
    running = null
    busy.value = false
    set_token('')
    // 不用后台的原话：它只说不对，没说接下来怎么办
    token_problem.value = '令牌不对了。在电脑上重新运行一次 link，把打出来的网址整条粘到这里'
  }

  // ---------- 有没有 AI ----------

  // AI 开没开是在电脑上设的，所以要问一声后台。没开的话，跟 AI 有关的字都不显示。
  // 问到之前先当没有：先显示再收起来，那个框会闪一下
  const has_ai = ref(false)
  /** 正在问的，或者问到了的那一次。没问过、没问到是 null */
  let greeting = null

  function greet() {
    greeting ??= try_greet(token.value)
    return greeting
  }

  async function try_greet(my_token) {
    const reply = await ask_hello(my_token)
    if (token.value !== my_token) return // 等的时候换了令牌，这个答复作废
    if (reply?.ok) has_ai.value = reply.data.ai
    else if (reply?.error?.kind === 'bad_token') drop_token()
    else greeting = null // 没问到，下次抽之前再问一次
  }

  // 一打开就问。令牌换了，后台可能也换了，重新问
  watch(token, () => {
    greeting = null
    has_ai.value = false
    if (token.value !== '') greet()
  }, { immediate: true })

  // ---------- 你在哪、条件 ----------

  const place = reactive(use_place())
  const address_box = ref(null)

  const filters = reactive(load_filters())
  /** 这次想吃点什么。不存 */
  const want = ref('')
  /** 条件那一块展开着没有。只管窄窗口，宽窗口上一直摊开 */
  const filters_open = ref(false)
  const filters_text = computed(() => say_filters(filters, has_ai.value ? want.value : ''))
  watch(filters, () => save_filters(filters))

  function switch_place() {
    error.value = null
    place.switch_mode()
    // 等框画出来了，再把光标放进去
    if (place.mode === 'address') nextTick(() => address_box.value.focus())
  }

  // 有令牌了才定位：没有令牌的时候什么都做不了，别一打开就问人要定位
  watch(token, () => token.value !== '' && place.find_me_if_needed(), { immediate: true })
  // 加到主屏幕以后，切回来不会重新加载，位置可能还是昨天的
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && token.value !== '') place.find_me_if_needed()
  })

  // ---------- 抽 ----------

  const busy = ref(false)
  /** 正在抽的那一次，“算了”靠它停。没在抽是 null */
  let running = null
  /** “算了”能不能点了 */
  const can_stop = ref(false)
  /** 后台推过来的一步步：{ step, text }，新的在最前面 */
  const steps = ref([])
  const error = ref(null)
  /** 后台最近给的那份结果，和从里面拿出来、正显示着的那一家 */
  const result = ref(null)
  const shown = ref(null)
  /** 这份结果是照什么抽的：{ where, conditions }，就是当时发出去的位置和条件 */
  const asked = ref(null)
  /** 还没给人看过的备选 */
  const backups = ref([])
  /** 这一轮给过的店的编号。点“抽一家”是新的一轮，点“换一家”是接着这一轮 */
  let given_ids = []
  /** 最近一次问后台时不要哪几家，“再试一次”要用 */
  let last_exclude_ids = []

  const facts = computed(() => say_facts(shown.value))
  const ai_words = computed(() => say_ai(shown.value))
  const pool_text = computed(() => say_pool(result.value, has_ai.value))
  /** 备选上面那句话。换过一家就少一家，后台也不一定凑得满两家，所以照实有几家说 */
  const backups_text = computed(() =>
    backups.value.length === 1
      ? '一家备选，点“换一家”先轮到它'
      : '两家备选，点“换一家”先轮到它们',
  )

  /** 现在的条件或者位置，和抽这份结果的时候不一样了 */
  const is_old = computed(() => {
    if (asked.value === null) return false
    const { where, conditions } = asked.value
    // 比的是真正会发出去的样子，所以多打一个空格、换一种逗号，不算改了条件
    const now = to_request(filters, want.value, has_ai.value)
    return place.has_moved(where) || JSON.stringify(now) !== JSON.stringify(conditions)
  })

  /** 正在等什么 */
  const waiting_for = computed(() => {
    if (place.finding) return '等定位回来……'
    // 抽好以后就轮到 AI，这一步最久，不说一声像是卡住了
    if (has_ai.value && steps.value[0]?.step === 'draw') return 'AI 在看资料，要等十来秒……'
    return '稍等……'
  })

  // 三个按钮都不先丢掉手里那一家，等新的抽成了再换。半路点了“算了”、或者出了错，原来那家还在。
  // 抽的过程中那张卡片藏着（index.html 里的 v-if="shown && !busy"），免得人以为是新抽出来的

  function draw() {
    ask([])
  }

  function change() {
    // 备选是照当时的条件和地方抽的。现在不一样了，就不能拿它们充数，要重新问
    const next = is_old.value ? undefined : backups.value.shift()
    if (!next) {
      ask(given_ids)
      return
    }
    error.value = null // 上一次抽没抽成的那句话，跟新换上来的这家没关系
    show(next)
  }

  /** 再试一次：刚才是重新开始的，就还是重新开始；是换一家的，就还是换一家 */
  function retry() {
    ask(last_exclude_ids)
  }

  function show(one) {
    shown.value = one
    given_ids.push(one.id)
    copy_text.value = ''
  }

  /** 问后台要一家。exclude_ids 是不要哪几家：重新开始就是空的，接着换就是这一轮给过的 */
  async function ask(exclude_ids) {
    if (busy.value) return // 按钮已经点不动了，这里再拦一道，保证不会同时发两个
    const job = new AbortController()
    running = job
    busy.value = true
    error.value = null
    steps.value = []
    const my_steps = steps.value
    last_exclude_ids = exclude_ids
    filters_open.value = false // 收起来，给进度腾地方
    let_stop_later(job)

    // 定位和“有没有 AI”一起等，都有了才知道请求里该带什么
    const [where] = await Promise.all([place.get_where(), greet()])
    if (running !== job) return // 等的时候就点了“算了”，或者令牌不对，请求不用发了
    const conditions = to_request(filters, want.value, has_ai.value)
    const reply =
      where === null
        ? { ok: false, error: no_place_yet() }
        : await recommend(
            { ...where, ...conditions, exclude_ids },
            token.value,
            (step) => my_steps.unshift(step),
            job.signal,
          )
    if (running !== job) return // 点过“算了”，这个答复没人要了
    running = null
    busy.value = false

    if (reply.ok) {
      result.value = reply.data
      asked.value = { where, conditions }
      backups.value = [...reply.data.backups]
      given_ids = [...exclude_ids]
      show(reply.data.pick)
    } else if (reply.error.kind === 'bad_token') {
      drop_token()
    } else {
      error.value = reply.error
    }
  }

  /** 过一秒才让“算了”出来。一点下去就冒出来的话，手快连点两下，第二下可能正好点到它 */
  function let_stop_later(job) {
    can_stop.value = false
    setTimeout(() => {
      if (running === job) can_stop.value = true
    }, 1000)
  }

  function give_up() {
    running.abort()
    running = null
    busy.value = false
  }

  function no_place_yet() {
    return { kind: 'no_place_yet', retry: place.mode === 'gps' && place.can_retry }
  }

  /**
   * 出错时给人看的那句话。后台说的原样显示；不知道你在哪的那句是这里自己写的。
   * 它要指给人看该往哪找：分两栏时在左边，一栏时在上面。窗口随时会被拉宽拉窄，
   * 所以不能在出错的那一刻就写死，要跟着窗口变
   */
  const error_text = computed(() => {
    if (error.value?.kind !== 'no_place_yet') return error.value?.message
    return place.mode === 'address'
      ? `还没写地址。在${is_wide.value ? '左边' : '上面'}的框里写一段地址或者地名，再抽`
      : `还不知道你在哪，没法抽。原因写在${is_wide.value ? '左边' : '最上面'}`
  })

  // 地址写上了，或者定到位置了，“不知道你在哪”那句话就过时了
  watch(() => place.is_known, (is_known) => {
    if (is_known && error.value?.kind === 'no_place_yet') error.value = null
  })

  // ---------- 卡片 ----------

  const copy_text = ref('')

  async function copy_name() {
    try {
      await navigator.clipboard.writeText(shown.value.name)
      copy_text.value = '已复制店名，可以去大众点评粘贴搜索'
    } catch {
      // 不是 https 的地址，浏览器不给用剪贴板
      copy_text.value = `浏览器不让复制。${is_wide.value ? '选中' : '长按'}上面的店名，自己复制一下`
    }
  }

  // ---------- 把该看的滚到眼前 ----------

  /** 正在等什么、“算了”，这一行 */
  const waiting_line = ref(null)
  const error_box = ref(null)
  const card = ref(null)

  // flush: 'post' 是等页面画好了再做，不然要滚过去的东西还没出来
  watch([busy, error, shown], (_, [was_busy, , was_shown]) => {
    // nearest：本来就看得见的话，不动
    if (busy.value) waiting_line.value?.scrollIntoView({ block: 'nearest' })
    else if (error.value) error_box.value?.scrollIntoView({ block: 'nearest' })
    // 只是报错消失了（比如正在写地址），别把人带走
    else if (was_busy || shown.value !== was_shown) card.value?.scrollIntoView()
  }, { flush: 'post' })
  // “算了”晚一秒才冒出来，等的那句话也会变长变短，都可能把“算了”挤到屏幕外面，再看一眼
  watch([can_stop, waiting_for], () => {
    if (busy.value) waiting_line.value?.scrollIntoView({ block: 'nearest' })
  }, { flush: 'post' })

  return {
    is_wide,
    token, pasted, token_problem, use_pasted,
    place, address_box, switch_place,
    has_ai, filters, want, filters_text, filters_open, RADIUS_CHOICES,
    busy, can_stop, steps, waiting_for, error, error_text, draw, change, retry, give_up,
    result, shown, is_old, facts, ai_words, pool_text, copy_text, copy_name,
    backups, backups_text, say_facts,
    waiting_line, error_box, card,
  }
}

createApp({ setup }).mount('#app')
