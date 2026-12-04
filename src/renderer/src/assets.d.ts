// 让 TypeScript 接受 CSS 的副作用导入（Vite 构建时会真正处理它）。
declare module '*.css' {
  const content: string
  export default content
}

// `?raw` 导入：拿到 SVG 文件里的原始标记，再由 Icon 组件套上自己的外壳。
// 这样图标是资源文件（可单独替换），颜色与尺寸仍然由组件控制。
declare module '*.svg?raw' {
  const content: string
  export default content
}

// `?url` 导入：拿到经 Vite 处理后的资源地址，给 <img src> 用。
declare module '*.svg?url' {
  const src: string
  export default src
}

// Vite 的编译期环境常量。tsconfig 只带 node 类型（主进程也要用），
// 没有引 vite/client，这里按实际用到的字段显式声明。
// DEV 是编译期字面量：正式构建里 `if (import.meta.env.DEV)` 会被整段剔除。
interface ImportMetaEnv {
  readonly DEV: boolean
  readonly PROD: boolean
  readonly MODE: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

// 打包后的资源地址：WebP 头像按 URL 交给 <img>，字体交给 CSS 的 url()。
declare module '*.webp' {
  const src: string
  export default src
}

declare module '*.woff2' {
  const src: string
  export default src
}
