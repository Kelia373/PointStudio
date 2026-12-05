// lib/settingsNav —— 全局设置的一级分组与二级模块元数据（纯数据 + 纯查询）。
//
// 结构对齐 Orca：`AI Agent` 组收敛成「代理」+「AI 提供商账户」两块，
// 其余（路由 / MCP / Skills / 记忆 / 用量）保持原有位置。
//
// 为什么删掉 `default-models` / `model-services` / `local-models` 三个旧页：
// 它们的真实内容（各家账号、Key、模型、本地运行时）本来就是同一件事的三种切法，
// 三页各写一套表单的结果是「同一个 Key 在三个地方都能改」，且旧页里有 13 个
// 根本没接主进程的假 CLI、四槽位占位下拉和一个不起作用的「聊天 | CLI」开关。
// 收敛到「AI 提供商账户」一页后，每个入口都对应真实 IPC。
export type SettingsGroupId =
  | 'ai-agent'
  | 'basic'
  | 'workflow'
  | 'interface'
  | 'experimental'
  | 'privacy-security'

export type SettingsSectionId =
  | 'agents'
  | 'provider-accounts'
  | 'routing'
  | 'mcp'
  | 'skills'
  | 'memory-rag'
  | 'usage'
  | 'general'
  | 'shortcuts'
  | 'proxy'
  | 'about'
  | 'git'
  | 'automation'
  | 'terminal'
  | 'browser'
  | 'appearance'
  | 'typography'
  | 'notifications'
  | 'plugins'
  | 'feature-flags'
  | 'security-guardrails'
  | 'credentials'
  | 'data-backup'

/**
 * 已下线页面的兼容映射。
 *
 * 底边栏「管理账户与 API Key…」、运行时用量浮层的卡片、以及用户浏览器的
 * 历史 localStorage 里都可能还留着旧 id。**不能让它断链**：查表时先过这张表，
 * 再不行才回退到默认页。
 *
 * 为什么这些旧 id 一律导向 `provider-accounts`：它们原来的内容（默认模型槽位、
 * 模型服务、本地模型）现在已经全部收进「AI 提供商账户」。
 */
export const LEGACY_SECTION_ALIASES: Readonly<Record<string, SettingsSectionId>> = {
  'default-models': 'provider-accounts',
  'model-services': 'provider-accounts',
  'local-models': 'provider-accounts'
}

export interface SettingsSectionMeta {
  id: SettingsSectionId
  groupId: SettingsGroupId
  label: string
  description: string
}

export interface SettingsGroupMeta {
  id: SettingsGroupId
  order: number
  label: string
  sections: SettingsSectionMeta[]
}

export const DEFAULT_SETTINGS_SECTION: SettingsSectionId = 'provider-accounts'

function section(
  groupId: SettingsGroupId,
  id: SettingsSectionId,
  label: string,
  description: string
): SettingsSectionMeta {
  return { id, groupId, label, description }
}

export const SETTINGS_GROUPS: readonly SettingsGroupMeta[] = [
  {
    id: 'ai-agent',
    order: 1,
    label: 'AI Agent',
    sections: [
      section('ai-agent', 'agents', '代理', '管理外部智能体运行时'),
      section('ai-agent', 'provider-accounts', 'AI 提供商账户', '统一管理 OAuth 订阅账号、API Key 与本地模型'),
      section('ai-agent', 'routing', '路由编排', '协同路由与升级阶梯'),
      section('ai-agent', 'mcp', 'MCP', '外部工具服务连接'),
      section('ai-agent', 'skills', 'Skills', '可复用的 Agent 技能'),
      section('ai-agent', 'memory-rag', '记忆与知识库', '私域记忆与检索增强'),
      section('ai-agent', 'usage', '用量', 'Token 与调用统计')
    ]
  },
  {
    id: 'basic',
    order: 2,
    label: '基本设置',
    sections: [
      section('basic', 'general', '通用设置', '启动行为、语言与更新'),
      section('basic', 'shortcuts', '快捷键', '全局键位绑定'),
      section('basic', 'proxy', '代理', '网络代理与证书'),
      section('basic', 'about', '关于 PointStudio', '版本、许可与第三方声明')
    ]
  },
  {
    id: 'workflow',
    order: 3,
    label: '工作流程',
    sections: [
      section('workflow', 'git', 'Git 和源代码控制', '提交、分支与差异查看'),
      section('workflow', 'automation', '自动化', '定时任务与触发器'),
      section('workflow', 'terminal', '终端', '默认 Shell 与启动目录'),
      section('workflow', 'browser', '浏览器', 'Agent 浏览器四层工作流')
    ]
  },
  {
    id: 'interface',
    order: 4,
    label: '界面',
    sections: [
      section('interface', 'appearance', '外观与颜色', '主题、密度与动效'),
      section('interface', 'typography', '字体与字号', '正文、等宽与字号阶梯'),
      section('interface', 'notifications', '通知', '系统通知与提示音')
    ]
  },
  {
    id: 'experimental',
    order: 5,
    label: '实验性',
    sections: [
      section('experimental', 'plugins', '插件', '插件注册表与隔离'),
      section('experimental', 'feature-flags', '实验特性开关', '未完成的实验能力')
    ]
  },
  {
    id: 'privacy-security',
    order: 6,
    label: '隐私和安全',
    sections: [
      section('privacy-security', 'security-guardrails', '全局权限护栏', '默认权限模式与高危拦截'),
      section('privacy-security', 'credentials', '凭据管理', 'API Key 与 CLI 凭据'),
      section('privacy-security', 'data-backup', '数据与备份', '导出、合并导入与恢复')
    ]
  }
]

const SECTION_INDEX = new Map<SettingsSectionId, SettingsSectionMeta>()
for (const group of SETTINGS_GROUPS) {
  for (const item of group.sections) {
    SECTION_INDEX.set(item.id, item)
  }
}

/** 把「可能是旧 id / 可能乱写」的入参归一成一个真实存在的二级页 id。 */
export function normalizeSettingsSectionId(id: string | null | undefined): SettingsSectionId {
  if (!id) {
    return DEFAULT_SETTINGS_SECTION
  }
  if (SECTION_INDEX.has(id as SettingsSectionId)) {
    return id as SettingsSectionId
  }
  const alias = LEGACY_SECTION_ALIASES[id]
  if (alias) {
    return alias
  }
  return DEFAULT_SETTINGS_SECTION
}

export function findSettingsSection(id: string | null | undefined): SettingsSectionMeta {
  return SECTION_INDEX.get(normalizeSettingsSectionId(id))!
}

/**
 * 按中文名 / 描述 / 分组名过滤；空关键字返回完整 6 组。
 * 分组名命中时保留整组，否则只保留命中的二级项。
 */
export function filterSettingsGroups(query: string): SettingsGroupMeta[] {
  const keyword = query.trim().toLowerCase()
  if (keyword === '') {
    return [...SETTINGS_GROUPS]
  }
  const result: SettingsGroupMeta[] = []
  for (const group of SETTINGS_GROUPS) {
    if (group.label.toLowerCase().includes(keyword)) {
      result.push(group)
      continue
    }
    const sections = group.sections.filter(
      (item) =>
        item.label.toLowerCase().includes(keyword) ||
        item.description.toLowerCase().includes(keyword)
    )
    if (sections.length > 0) {
      result.push({ ...group, sections })
    }
  }
  return result
}
