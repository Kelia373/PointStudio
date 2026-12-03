import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import App from './App'
import { exposeRuntime } from './runtime/expose'
import { applyTypography, parseTypography, TYPOGRAPHY_STORAGE_KEY } from './lib/typography'
import { applyAppearance, APPEARANCE_STORAGE_KEY, parseAppearance } from './lib/appearance'
import './styles/fonts.css'
import './styles/tokens.css'
import './styles/light.css'
import './styles/app.css'

// 先挂共享运行时：渲染层各模块从这里取同一套 React。
exposeRuntime()

// 字体与外观都在首帧之前落到根元素：先闪默认字体/深色再换成用户选的，
// 是一次肉眼可见的「重排闪一下」，宁可启动快 0ms 也不要这个闪。
// 解析失败 / 没存过一律回默认，脏 localStorage 不会卡住启动。
applyTypography(
  parseTypography(window.localStorage.getItem(TYPOGRAPHY_STORAGE_KEY)),
  document.documentElement
)

// 外观四轴（明暗 / 色盘 / 光效 / 密度）写 data-*，CSS 只读属性，组件不做主题分支。
// 旧键 pointstudio.theme 在这里兜底：升级用户的主题不会被重置成深色。
applyAppearance(
  parseAppearance(
    window.localStorage.getItem(APPEARANCE_STORAGE_KEY),
    window.localStorage.getItem('pointstudio.theme')
  ),
  document.documentElement
)

const container = document.getElementById('root')
if (!container) {
  throw new Error('renderer root element #root not found')
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>
)
