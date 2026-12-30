// 要 AI 回的那个 JSON 长什么样，写成 JSON Schema（一种写“数据长什么样”的通用格式）。
// Claude 的接口和本机的模型都能照它来约束回话。意思和 prompt.ts 里“回的样子”是同一件事，改一处要改两处。
// 回来以后照样由 read.ts 逐项检查：它管得住样子，管不住店对不对得上、fit 是不是在 0 到 1 之间。
//
// 只用最普通的几种写法：Claude 的接口不认 minimum、maxItems 这些，写了会报错；
// 而且要求每个对象都写 additionalProperties: false。

const LINES = { type: 'array', items: { type: 'string' } }

export const REPLY_SCHEMA = {
  type: 'object',
  properties: {
    places: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          fit: { type: 'number' },
          veto: { type: 'boolean' },
          why: LINES,
          watch_out: LINES,
          enough: { type: 'boolean' },
        },
        required: ['id', 'fit', 'veto', 'why', 'watch_out', 'enough'],
        additionalProperties: false,
      },
    },
  },
  required: ['places'],
  additionalProperties: false,
}
