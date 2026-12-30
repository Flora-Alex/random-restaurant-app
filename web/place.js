// 你在哪：要么用手机的定位，要么用你写的一段地址。
// 坐标只放在内存里，关掉页面就没了，不存进浏览器，也不写进网址。

import { computed, ref } from './vendor/vue.esm-browser.prod.js'
import { say_distance } from './say.js'
import { is_wide } from './wide.js'

/** 定位一次最多等多久。准的那种没定到，会再用不那么准的定一次 */
const WAIT_MS = 10_000
/** 问“许不许用定位”的那个框一直没人点，浏览器不会来说一声。等到这么久就不等了 */
const GIVE_UP_MS = 20_000
/** 定位过了这么久就算旧的，再用之前重新定一次：人可能已经走远了，页面也可能是昨天开着没关的 */
const FRESH_MS = 2 * 60_000
/** 走出这么远才算换了地方。人站着不动，每次定出来也会差几十米 */
const MOVED_M = 200

const NOT_HTTPS = '这个地址不是 https，浏览器不给定位，可以点“换个地方”输地址'
/** 浏览器只给一个编号：1 是没许可，2 是定不出来，3 是等太久。0 是我们自己加的：浏览器一直没回话 */
const [NO_ANSWER, DENIED] = [0, 1]
const WHY_FAILED = {
  0: '等太久了，还没定出来。可以点“换个地方”输地址',
  1: '没拿到用定位的许可。去手机的设置里打开，或者点“换个地方”输地址',
  2: '手机这会儿不知道自己在哪。可以点“换个地方”输地址',
  3: '等太久了，还没定出来。可以点“换个地方”输地址',
}
/** 宽窗口多半是电脑，上面两句里的“手机”就不对了 */
const WHY_FAILED_WIDE = {
  ...WHY_FAILED,
  1: '没拿到用定位的许可。去浏览器或者系统的设置里打开，或者点“换个地方”输地址',
  2: '电脑这会儿不知道自己在哪。可以点“换个地方”输地址',
}

export function use_place() {
  /** 'gps' 用定位，'address' 用你写的地址 */
  const mode = ref('gps')
  const address = ref('')

  /** 定到的位置：{ lat, lng, accuracy, at }。没定到是 null */
  const point = ref(null)
  const finding = ref(false)
  /** 没定到的原因，写成给人看的话。没事就是空的 */
  const problem = ref('')
  /** 再定一次有没有用：没许可、不是 https，再试多少次都一样 */
  const can_retry = ref(false)

  /** 知不知道你在哪了 */
  const is_known = computed(() =>
    mode.value === 'address' ? address.value.trim() !== '' : point.value !== null,
  )

  /** 最上面那一行 */
  const text = computed(() => {
    if (mode.value === 'address') {
      const said = address.value.trim()
      return said === '' ? '写一段地址或者地名，带上城市更准' : `在“${said}”附近`
    }
    if (finding.value) return '定位中……'
    if (problem.value !== '') return problem.value
    return point.value ? `在你附近（准到 ${say_distance(Math.round(point.value.accuracy))}）` : ''
  })

  /** 正在定的那一次。打开页面时定一次，还没定完人就点了“抽一家”，要接着等这一次，不另外再定 */
  let running = null

  function find_me() {
    running ??= try_once().finally(() => {
      running = null
    })
    return running
  }

  async function try_once() {
    point.value = null
    problem.value = ''
    can_retry.value = false
    // 只有 https 和本机地址算“安全的”。不是的话浏览器问都不问就说不行，不如直接说清楚
    if (!window.isSecureContext) {
      problem.value = NOT_HTTPS
      return
    }
    finding.value = true
    try {
      const { coords } = await ask_twice()
      const { latitude: lat, longitude: lng, accuracy } = coords
      point.value = { lat, lng, accuracy, at: Date.now() }
    } catch ({ code }) {
      const why = is_wide.value ? WHY_FAILED_WIDE : WHY_FAILED
      problem.value = `定位没成功：${why[code] ?? why[2]}`
      can_retry.value = code !== DENIED
    } finally {
      finding.value = false
    }
  }

  /** 没有位置，或者位置旧了，才重新定 */
  async function find_me_if_needed() {
    const is_fresh = point.value !== null && Date.now() - point.value.at < FRESH_MS
    if (mode.value === 'gps' && !is_fresh) await find_me()
  }

  /** 发请求时要带的位置。还不知道在哪就是 null */
  async function get_where() {
    if (mode.value === 'address') {
      const said = address.value.trim()
      return said === '' ? null : { address: said }
    }
    await find_me_if_needed()
    return point.value && { lat: point.value.lat, lng: point.value.lng }
  }

  /** 和当时比，算不算换了地方。then 是当时 get_where 给的 */
  function has_moved(then) {
    if (mode.value === 'address') return address.value.trim() !== then.address
    if (then.address !== undefined) return true // 当时用的是地址，现在用定位
    // 正在重新定位的那一会儿不知道在哪，先当没动
    if (point.value === null) return false
    // 这次要是只准到 850 米，差个几百米说明不了什么
    return distance_m(point.value, then) > Math.max(MOVED_M, point.value.accuracy)
  }

  function switch_mode() {
    mode.value = mode.value === 'gps' ? 'address' : 'gps'
    find_me_if_needed()
  }

  return {
    mode, address, text, finding, is_known, can_retry,
    switch_mode, find_me_if_needed, get_where, has_moved,
  }
}

/** 两点大概多远。只用来看有没有走开，当成平地算就够了：纬度差一度约 111 公里，经度越往两极越窄 */
function distance_m(a, b) {
  const north = (a.lat - b.lat) * 111_000
  const east = (a.lng - b.lng) * 111_000 * Math.cos((a.lat * Math.PI) / 180)
  return Math.hypot(north, east)
}

/** 先要准的：差几百米的话，“附近”就不对了。室内常常定不准，没成再要不那么准的，总比没有强 */
async function ask_twice() {
  try {
    return await ask_browser(true)
  } catch (error) {
    // 没许可、没人理那个询问框，再问一次也一样
    if (error.code === DENIED || error.code === NO_ANSWER) throw error
    return ask_browser(false)
  }
}

/** 浏览器的定位是老式的写法（做完了来叫你给的函数），包成能 await 的 */
function ask_browser(enableHighAccuracy) {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy,
      timeout: WAIT_MS,
    })
    setTimeout(() => reject({ code: NO_ANSWER }), GIVE_UP_MS)
  })
}
