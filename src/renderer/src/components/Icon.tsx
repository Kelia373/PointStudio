// 图标：统一用 lucide-static v1.79.0（ISC）里的那套 24×24 线条图标。
//
// 用到的图标已从图标包里抄进 `assets/icons/`（构建时随包走），
// 没用到的留在工作区 `.lucide-static/`（不入库，见 .gitignore）。
// 每个图标以 `?raw` 导入，只取内部标记，外层由这里统一给出：
// 颜色跟随文字（currentColor），尺寸由 size 控制。
import arrowDown from '../assets/icons/arrow-down.svg?raw'
import chevronLeft from '../assets/icons/chevron-left.svg?raw'
import compass from '../assets/icons/compass.svg?raw'
import penLine from '../assets/icons/pen-line.svg?raw'
import x from '../assets/icons/x.svg?raw'
import chevronRight from '../assets/icons/chevron-right.svg?raw'
import download from '../assets/icons/download.svg?raw'
import filter from '../assets/icons/filter.svg?raw'
import folder from '../assets/icons/folder.svg?raw'
import image from '../assets/icons/image.svg?raw'
import panelLeft from '../assets/icons/panel-left.svg?raw'
import chevronDown from '../assets/icons/chevron-down.svg?raw'
import chartGantt from '../assets/icons/chart-no-axes-gantt.svg?raw'
import moon from '../assets/icons/moon.svg?raw'
import panelRight from '../assets/icons/panel-right.svg?raw'
import pin from '../assets/icons/pin.svg?raw'
import plus from '../assets/icons/plus.svg?raw'
import search from '../assets/icons/search.svg?raw'
import settings from '../assets/icons/settings.svg?raw'
import squareArrowLeft from '../assets/icons/square-arrow-left.svg?raw'
import squareArrowRight from '../assets/icons/square-arrow-right.svg?raw'
import sun from '../assets/icons/sun.svg?raw'
import user from '../assets/icons/user.svg?raw'
import users from '../assets/icons/users.svg?raw'
import maximize2 from '../assets/icons/maximize-2.svg?raw'
import lock from '../assets/icons/lock.svg?raw'
import gauge from '../assets/icons/gauge.svg?raw'
import refreshCw from '../assets/icons/refresh-cw.svg?raw'
import arrowUpDown from '../assets/icons/arrow-up-down.svg?raw'

const PATHS = {
  search,
  plus,
  'chevron-left': chevronLeft,
  'chevron-right': chevronRight,
  'panel-right': panelRight,
  sun,
  moon,
  user,
  folder,
  image,
  'panel-left': panelLeft,
  'chevron-down': chevronDown,
  'chart-no-axes-gantt': chartGantt,
  download,
  filter,
  users,
  settings,
  x,
  compass,
  'arrow-down': arrowDown,
  'pen-line': penLine,
  'square-arrow-left': squareArrowLeft,
  'square-arrow-right': squareArrowRight,
  pin,
  'maximize-2': maximize2,
  lock,
  gauge,
  'refresh-cw': refreshCw,
  'arrow-up-down': arrowUpDown
} as const

export type IconName = keyof typeof PATHS

export default function Icon({
  name,
  size = 16,
  className = ''
}: {
  name: IconName
  size?: number
  className?: string
}) {
  return (
    <svg
      className={`ico${className === '' ? '' : ` ${className}`}`}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      dangerouslySetInnerHTML={{ __html: PATHS[name] }}
    />
  )
}
