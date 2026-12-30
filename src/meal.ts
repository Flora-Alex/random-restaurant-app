// 来源标的类型分不出来的时候，再看一眼店名和标签，认出两种不是正餐的店：
// 像公司的空点，和混在“餐饮相关”这个大类里的咖啡甜品。

import type { Place } from './types.ts'

/** 店名里有这些，像是一家公司，不像一家店 */
const COMPANY_WORDS = ['有限公司', '餐饮管理', '管理公司', '集团']

/**
 * 店名、特色标签里有这些，多半是喝东西、吃甜的的地方，不是吃正餐的。
 * 只用来看高德“餐饮相关”那个什么都装的大类（见 is_snack_shop），别的类型不看这些词。
 * 再看到漏网的，把词加在这里就行。英文写小写，比的时候不分大小写。
 */
const SNACK_WORDS = [
  '咖啡', '拿铁', '奶茶', '奶咖', '茶饮', '果茶', '甜品', '甜点', '蛋糕', '面包', '烘焙', '甜甜圈',
  '多拿滋', '冰淇淋', '雪糕', '酸奶', '牛奶', '果汁', '糖水', '下午茶', '热饮', '冷饮', '酒吧', '清吧',
  'coffee', 'cafe', 'café', 'donut', 'bakery', 'dessert',
]

type Facts = Pick<Place, 'name' | 'rating' | 'price_avg' | 'price_level' | 'open_text'>

/** 名字像公司，资料又全空：多半是公司登记的办公地址，去了没饭吃。几家来源都用 */
export function is_bare_company({ name, rating, price_avg, price_level, open_text }: Facts): boolean {
  const knows_nothing = [rating, price_avg, price_level, open_text].every((value) => value === null)
  return knows_nothing && has_word(name, COMPANY_WORDS)
}

/** 店名里有那些词，或者标签有一半以上（正好一半也算）带那些词 */
export function is_snack_shop({ name, tags }: Pick<Place, 'name' | 'tags'>): boolean {
  const snacks = tags.filter((tag) => has_word(tag, SNACK_WORDS))
  return has_word(name, SNACK_WORDS) || (tags.length > 0 && snacks.length * 2 >= tags.length)
}

function has_word(text: string, words: string[]): boolean {
  // 先全角转半角，“Ｃａｆｅ”才和“cafe”一样
  const plain = text.normalize('NFKC').toLowerCase()
  return words.some((word) => plain.includes(word))
}
