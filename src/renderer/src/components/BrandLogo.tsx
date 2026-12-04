// 品牌图标：迁入的 P· 资产（.stitch/preview/brand-icon*.svg）。
//
// 三种用法：
// - tile：1024 视口的完整瓦片，用于侧栏品牌位与空状态。明暗各一版：
//   浅色下用 brand-icon-light，否则是一块黑瓦片压在白底上。
// - mark：24 视口纯 currentColor 字标，用于助手消息头/状态栏（要跟着文字变色）。
// - mini：24 视口带底瓦片的小图标，用于顶栏这类尺寸极小的位置。
//
// 资产走 `?url` 交给 Vite 出资源地址后由 <img> 显示：静态图不需要进 DOM 树，
// 也就不需要 dangerouslySetInnerHTML——渲染层不出现注入点，是这一层的硬红线。
// 颜色由 SVG 自带（tile / mini）或 currentColor（mark）决定，组件不参与配色。
import brandDarkUrl from '../assets/brand/brand-icon.svg?url'
import brandLightUrl from '../assets/brand/brand-icon-light.svg?url'
import brandMiniUrl from '../assets/brand/brand-icon-24.svg?url'

export interface BrandLogoProps {
  variant?: 'tile' | 'mark' | 'mini'
  size?: number
  className?: string
  /** 当前主题；只有 tile / mini 关心（mark 是单色的）。 */
  theme?: 'dark' | 'light'
}

/** 24 视口的纯色字标：与旧 mark 同一路径，保持小尺寸下的辨识度。 */
const MARK_PATH =
  'M4.5 3.5 H12 C16 3.5 18.5 6 18.5 9.6 C18.5 13.2 16 15.7 12 15.7 H8 V20.5 H4.5 V3.5 Z M8 6.8 V12.4 H11.7 C13.7 12.4 15 11.2 15 9.6 C15 8 13.7 6.8 11.7 6.8 H8 Z'

/** 按主题与变体取资产地址。mark 不走资产（它是单色矢量）。 */
export function brandIconSrc(
  variant: 'tile' | 'mini',
  theme: 'dark' | 'light'
): string {
  if (variant === 'mini') {
    return brandMiniUrl
  }
  return theme === 'light' ? brandLightUrl : brandDarkUrl
}

export default function BrandLogo({
  variant = 'tile',
  size = 24,
  className = '',
  theme = 'dark'
}: BrandLogoProps) {
  const classes = `brand-logo${className === '' ? '' : ` ${className}`}`

  if (variant === 'mark') {
    return (
      <svg
        className={classes}
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        focusable="false"
      >
        <path d={MARK_PATH} fill="currentColor" />
        <circle cx="16.5" cy="18" r="2.6" fill="currentColor" />
      </svg>
    )
  }

  return (
    <img
      className={classes}
      src={brandIconSrc(variant, theme)}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  )
}
