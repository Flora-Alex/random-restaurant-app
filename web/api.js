// 和自己的后台说话。整个页面只有这里发请求，只发两种：问后台有没有 AI、抽一家。
// 后台有哪些接口见 src/server.ts。

/** 这么久一个字都没收到，就当连不上了。等 AI 的时候后台每 10 秒会出一声，所以不用管 AI 要想多久 */
const MAX_SILENCE_MS = 60_000

/** 问一句“有没有 AI”最多等多久。很快就该回，等太久会耽误人抽 */
const HELLO_MS = 5000

/** 样子和后台回的那一层一样，用的地方就不用分是谁说的 */
const CANNOT_REACH = {
  ok: false,
  error: { kind: 'cannot_reach', message: '连不上后台，看看它开着没有', retry: true },
}

/**
 * 问后台：有没有 AI。回的是后台那一层，data 是 { ai }。
 * 连不上、等太久就回 null，由用的地方看着办。
 */
export async function ask_hello(token) {
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), HELLO_MS)
  try {
    const response = await fetch('/api/hello', {
      headers: { Authorization: `Bearer ${token}` },
      signal: stop.signal,
    })
    return await response.json()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 抽一家。后台每做完一步，就拿那一步去叫一次 on_step。
 * 不管成没成都会回来，回的是后台那一层：{ ok: true, data } 或者 { ok: false, error }。
 * signal 是“算了”的信号：来了就把连接断掉，后台发现没人听了，也会跟着停。
 */
export async function recommend(request, token, on_step, signal) {
  // 网断了的时候浏览器不一定会说，可能就一直等着，按钮也就一直点不动。所以自己看着表
  const stop = new AbortController()
  signal.addEventListener('abort', () => stop.abort())
  let timer
  const wait_again = () => {
    clearTimeout(timer)
    timer = setTimeout(() => stop.abort(), MAX_SILENCE_MS)
  }

  try {
    wait_again()
    const response = await fetch('/api/recommend', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream', // 要后台边做边推
      },
      body: JSON.stringify(request),
      signal: stop.signal,
    })

    // 还没开始做就出错的（令牌不对、参数不对），后台不推，直接回一段普通的 JSON。
    // 所以不看状态码，看回的是哪一种
    const type = response.headers.get('Content-Type') ?? ''
    if (!type.startsWith('text/event-stream')) return await response.json()

    for await (const { event, data } of read_events(response.body, wait_again)) {
      if (event === 'done') return data
      on_step(data)
    }
    // 走到这里是推到一半断了，没等到最后那条，也算连不上
  } catch (error) {
    // 连不上、等太久、回的不是 JSON（比如中间隔着的代理自己回了一页网页），都到这里
    if (!signal.aborted) console.error(error)
  } finally {
    clearTimeout(timer)
  }
  return CANNOT_REACH
}

/**
 * 一边收一边把消息读出来。
 * 浏览器自带的 EventSource 只会发 GET，也带不了令牌，所以只能自己读。
 * 每收到一点东西就叫一次 on_heard，哪怕还凑不成一条消息：说明那头还活着。
 */
export async function* read_events(stream, on_heard = () => {}) {
  // 用 getReader 而不是 for await 直接读：有的 Safari 还不会后一种
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let text = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) return
    on_heard()
    // 一个汉字是三个字节，可能被切在两次里。stream: true 是让它把半个字留着，等下一次凑齐
    text += decoder.decode(value, { stream: true })
    const { events, rest } = cut_events(text)
    text = rest
    yield* events
  }
}

/**
 * 从收到的字里拆出一条条完整的消息，没收全的那一段放在 rest 里，等下次接上再拆。
 * 一条消息长这样，后面跟一个空行：
 *   event: step
 *   data: {"step":"find","text":"1 公里内找到 29 家"}
 * 冒号开头的一行是注释：后台等 AI 的时候隔一会儿发一行，只为了不让连接断掉，跳过就行。
 */
export function cut_events(text) {
  const blocks = text.split('\n\n')
  const rest = blocks.pop() // 最后一个空行后面的，还没收全
  return { events: blocks.map(read_event).filter((one) => one !== null), rest }
}

/** 读一条消息。里面只有注释的，没有内容，回 null */
function read_event(block) {
  let event = null
  let data = null
  for (const line of block.split('\n')) {
    if (line.startsWith('event: ')) event = line.slice('event: '.length)
    if (line.startsWith('data: ')) data = JSON.parse(line.slice('data: '.length))
  }
  return data === null ? null : { event, data }
}
