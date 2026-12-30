// 令牌：后台靠它认出是你自己的手机。存在这台手机的浏览器里。

const NAME = 'random-restaurant.token'

export function load_token() {
  try {
    return localStorage.getItem(NAME) ?? ''
  } catch {
    return '' // 浏览器设成了什么都不许存，读一下都会报错。当没有，每次粘一遍也能用
  }
}

/** 给空的就是把存着的扔掉 */
export function save_token(token) {
  try {
    if (token === '') localStorage.removeItem(NAME)
    else localStorage.setItem(NAME, token)
  } catch {
    // 存不下就算了，这一次照样能用
  }
}

/**
 * 从粘进来的字里找出令牌。可以是令牌本身，也可以是 link 打出来的那条网址
 * （连着前后别的字一起粘进来也行）。找不到就是 null。
 */
export function find_token(text) {
  const link = text.match(/#(token=[^\s&]+)/)
  const token = link ? new URLSearchParams(link[1]).get('token') : text.trim()
  // 令牌要放进请求头，请求头里只能有英文、数字和标点。
  // 带 :// 的是一条没有令牌的网址，多半是少复制了后半截
  const looks_right = /^[\x21-\x7e]+$/.test(token) && !token.includes('://')
  return looks_right ? token : null
}
