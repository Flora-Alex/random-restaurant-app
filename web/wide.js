// 窗口够不够宽，要不要用左右两栏的样子。
// 排版归 style.css 管；这里是给 CSS 管不到的几件事用的：条件一直摊开、进度搬到右边、几句话换个说法。

import { ref } from './vendor/vue.esm-browser.prod.js'

// 这个条件要和 style.css 里“宽窗口”那一段的一模一样，不然会一半是宽的、一半是窄的
const query = matchMedia('(min-width: 900px)')

export const is_wide = ref(query.matches)

// 拉宽拉窄窗口时跟着变
query.addEventListener('change', () => {
  is_wide.value = query.matches
})
