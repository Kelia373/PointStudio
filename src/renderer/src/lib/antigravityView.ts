// lib/antigravityView —— 反重力运行时状态到界面文案的纯函数。
//
// 单独抽出来的理由：「已就绪 v1.5.2 / 未安装 / 异常」这类映射一旦写进组件，
// 就只能靠人眼看，改一个标签也没法单测。这里只做「状态 → 文案 + 色调」，
// 不碰 IPC、不碰 React。
import type { AntigravityRuntimeDto, AntigravityStatusDto } from '../../../shared/types/ipc.ts'

/** 胶囊色调。样式侧只认这三个值，避免组件里各写各的 class。 */
export type StatusTone = 'ok' | 'warn' | 'off'

export interface RuntimePill {
  label: string
  tone: StatusTone
  /** 界面上的补充说明；runtime 缺失时用来说明「该点哪个按钮」。 */
  detail: string | null
}

const SOURCE_LABEL: Record<AntigravityRuntimeDto['source'], string> = {
  managed: 'PointStudio 托管安装',
  path: '系统 PATH',
  custom: '自定义路径',
  missing: '未找到'
}

export function runtimeSourceLabel(source: AntigravityRuntimeDto['source']): string {
  return SOURCE_LABEL[source]
}

/**
 * 运行时状态胶囊。
 *
 * 四种情况分开说，因为它们对用户的下一步完全不同：
 * - 没装 → 点「一键下载」
 * - 装了没验活 → 点「重新验活 / 重新安装」（别让人以为已经能用）
 * - 验活过 → 显示版本
 * - 装了但报错 → 显示原因，不假装正常
 */
export function describeRuntime(runtime: AntigravityRuntimeDto | null): RuntimePill {
  if (runtime === null) {
    return { label: '读取中', tone: 'off', detail: null }
  }
  if (!runtime.installed) {
    return {
      label: '未安装',
      tone: 'off',
      detail: runtime.lastError ?? '还没有可用的 ACP 运行时，先点「一键下载安装」'
    }
  }
  if (!runtime.verified) {
    return {
      label: '异常',
      tone: 'warn',
      detail: runtime.lastError ?? '运行时已落盘但验活未通过，建议重新安装'
    }
  }
  return {
    label: runtime.version ? `已就绪 v${runtime.version}` : '已就绪',
    tone: 'ok',
    detail: runtime.lastError
  }
}

/** 当前激活账号的一行摘要：任务卡上「当前关联账号」用。 */
export function describeActiveAccount(status: AntigravityStatusDto | null): string {
  if (status === null) {
    return '读取中…'
  }
  const active = status.profiles.find((item) => item.id === status.activeProfileId) ?? null
  if (active === null) {
    return '还没有隔离账号'
  }
  if (active.signedIn) {
    return active.email ? `已登录 ${active.email}` : '已登录'
  }
  return `${active.label} · 未登录`
}

/** 账号是否「真的可用」：登录过或配过 Key。 */
export function isAccountReady(status: AntigravityStatusDto | null): boolean {
  if (status === null) {
    return false
  }
  const active = status.profiles.find((item) => item.id === status.activeProfileId) ?? null
  if (active === null) {
    return false
  }
  return active.signedIn || active.hasApiKey
}
