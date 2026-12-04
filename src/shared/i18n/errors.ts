// shared/i18n/errors —— 错误码 → 人能看懂的说明。
//
// 为什么放在 shared：主进程写日志、渲染进程显示提示都要用同一套说法，
// 各写一份必然漂移（界面说"网络问题"、日志写"E_STREAM"，排查时对不上）。
//
// 约定：文案里**不出现错误码**。码是给程序看的，人只需要知道下一步怎么办。

export const ERROR_MESSAGES: Record<string, string> = {
  // 输入与通用
  E_BAD_INPUT: '请求参数不对，已拦下没有执行',
  E_INTERNAL: '程序内部出错了，可以重试一次',
  E_NOT_FOUND: '找不到对应的内容，可能已被删除',
  E_CANCELLED: '已取消',
  E_BUILTIN_PROTECTED: '这是系统内置的通用助手，不能停用或删除；可以改名、换头像和模型。',
  E_IMAGE_INVALID: '图片数据不可识别，请重新选择文件',
  E_IMAGE_TYPE: '只支持 PNG / JPEG / WebP / GIF 图片（SVG 不可用）',
  E_IMAGE_TOO_LARGE: '单张图片不能超过 10 MB',
  E_IMAGE_UNREADABLE: '读取不到图片文件，可能已被删除，请重新添加',
  E_TOO_MANY_IMAGES: '一条消息最多 6 张图片',
  E_BAD_IMAGE: '图片信息不完整，请重新添加',
  E_BAD_PATH: '路径不合法：需要绝对路径，且不能包含 ..',
  E_PATH_BLOCKED: '这个位置存放的是密钥或环境配置文件，出于安全不读取',
  E_PATH_NOT_FOUND: '路径不存在，可能已被移动或删除',
  E_NOT_A_DIRECTORY: '选中的不是文件夹',
  E_NOT_A_FILE: '选中的不是文件',
  E_WORKSPACE_EXISTS: '这个文件夹已经挂载过了',
  E_BINARY_FILE: '这是二进制文件，只能附加文本文件',
  E_FILE_UNREADABLE: '读取不到文件内容，可能没有权限',
  E_TOO_MANY_FILES: '一条消息最多附带 6 个本地文件',
  E_WORKSPACE_REQUIRED: '这个操作需要访问工作区目录：请先为当前会话选择一个本地文件夹',
  E_FILES_TOO_LARGE: '附带的文件总共超过 200 KB，请逐个发送或先精简',
  E_VISION_UNSUPPORTED:
    '当前模型不支持识图，请在右侧 Agent 设置中切换支持视觉的模型（如 kimi-k2.5 / GPT-4o / Claude / Gemini / Qwen-VL）',

  // 模型平台
  E_UPSTREAM: '模型平台出错了，稍后重试或换个平台',
  E_MISSING_KEY: '还没有配置 API Key，去设置里填一个',
  E_HTTP: '模型平台返回了错误状态码，检查 Key 与接口地址',
  E_STREAM: '连接模型平台失败，检查网络或本地服务是否启动',
  E_ABORTED: '这次回复已被中断',

  // 工具
  E_TOOL_NOT_FOUND: '找不到这个工具，可能已被移除',
  E_TOOL_BAD_ARGS: '工具参数不合法，这一步没有执行',
  E_TOOL_FAILED: '工具执行失败',
  E_TOOL_TIMEOUT: '工具执行超时，已放弃这一步',

  // 助手与校验
  E_NAME_REQUIRED: '名称不能为空',
  E_NAME_TOO_LONG: '名称太长了',
  E_PARAM_RANGE: '参数超出允许范围',
  E_TITLE_REQUIRED: '标题不能为空',
  E_TITLE_TOO_LONG: '标题太长了',
  E_EMPTY_CONTENT: '内容不能为空',
  E_BAD_ROLE: '消息角色不合法',

  // 设置
  E_KEY_REQUIRED: '这个平台需要 API Key',
  E_BASE_URL_INVALID: '接口地址不合法，需要以 http(s):// 开头',
  E_PROVIDER_UNSUPPORTED: '这个平台还不支持',
  E_PROVIDER_NOT_CONFIGURED: '还没有保存这家服务商的凭据，先在设置里填入并保存',

  // 工作区与文件
  E_PATH_UNSAFE: '路径不合法，只能使用工作区内的相对路径',
  E_FILE_EMPTY: '文件是空的，没有可导入的内容',
  // 仅用于「导入到私有目录」的旧路径；本地直读遇到大文件是截断 + 标注，
  // 单轮附带总量超预算用 E_FILES_TOO_LARGE。
  E_FILE_TOO_LARGE: '文件太大了，超过了单文件上限',
  E_FILE_EXISTS: '同名文件已存在，先删掉旧的再导入',
  E_SOURCE_UNREADABLE: '读不到源文件，可能已被移动或没有权限',
  E_WRITE_FAILED: '写入工作区失败，这次导入没有生效',

  // 备份
  E_BACKUP_NOT_JSON: '这不是有效的备份文件',
  E_BACKUP_SHAPE: '备份文件结构不对，可能已损坏',
  E_BACKUP_VERSION: '备份版本与当前程序不匹配',

  // 崩溃记录
  E_CRASH_LOG_WRITE_FAILED: '崩溃记录没能写进本地文件',

  // 计划与执行
  E_STEP_NEEDS_CONFIRMATION: '这一步风险较高，需要你确认后才会执行',
  E_PLAN_JSON_INVALID: '模型返回的计划不是有效 JSON，已重新尝试',
  E_STEP_NOT_FOUND: '找不到对应的步骤',

  // 反重力（Antigravity ACP 运行时）
  E_AGY_REGISTRY_FETCH: '连不上官方 ACP Registry，检查网络或代理后重试',
  E_AGY_REGISTRY_SHAPE: '官方 Registry 返回的结构不认识，可能是接口改版',
  E_AGY_NOT_IN_REGISTRY: '官方 Registry 里暂时没有反重力条目，稍后再试',
  E_AGY_PLATFORM_UNSUPPORTED: '官方暂未提供你这台机器的发行版（系统或处理器架构不支持）',
  E_AGY_NO_BINARY: '反重力条目缺少可用的二进制发行物，等官方补齐',
  E_AGY_DOWNLOAD: '下载运行时失败，检查网络后重试',
  E_AGY_EMPTY_ARCHIVE: '下载到的安装包是空的，重试一次',
  E_AGY_BAD_ARCHIVE: '下载到的不是安装包（可能是错误页或代理拦截），重试或换网络',
  E_AGY_CHECKSUM_MISMATCH: '安装包校验失败：内容与官方记录不一致，已拒绝安装',
  E_AGY_EXTRACT_FAILED: '解压安装包失败，可能是磁盘空间不足或系统没有解压工具',
  E_AGY_BINARY_MISSING: '安装包里找不到反重力可执行文件，官方包可能有问题',
  E_AGY_WRITE_FAILED: '写入安装目录失败，检查磁盘权限与剩余空间',
  E_AGY_INSTALL_BUSY: '已有一次安装在进行，等它结束',
  E_AGY_RUNTIME_MISSING: '还没安装反重力运行时，先在设置页点「一键下载安装」',
  E_AGY_RUNTIME_UNVERIFIED: '运行时已安装但没通过验活，重新安装一次',
  E_AGY_BAD_PATH: '路径不合法：请填绝对路径（如 C:\\Tools\\agy.exe）',
  E_AGY_PROFILE_NOT_FOUND: '找不到这个反重力账号，可能已被删除',
  E_AGY_TOO_MANY_PROFILES: '反重力账号最多 12 个，删掉不用的再加',
  E_AGY_LABEL_REQUIRED: '给账号起个名字才能保存',
  E_AGY_LABEL_TOO_LONG: '账号名字太长，60 字以内',
  E_AGY_BAD_AUTH_METHOD: '不认识的认证方式',
  E_AGY_GCP_REQUIRED: '企业 / GCP 模式必须填项目 ID 与区域',
  E_AGY_BAD_GCP_PROJECT: 'GCP 项目 ID 格式不对',
  E_AGY_BAD_GCP_LOCATION: 'GCP 区域格式不对（例如 us-central1）',
  E_AGY_BAD_API_KEY: 'API Key 格式不对',
  E_AGY_API_KEY_REQUIRED: '这个账号还没填 Gemini API Key',
  E_AGY_AUTH_IN_PROGRESS: '已经有登录在进行，先完成或取消它',
  E_AGY_NO_AUTH_FLOW: '当前没有正在进行的登录',
  E_AGY_AUTH_TIMEOUT: '登录等待超时，请重试',
  E_AGY_AUTH_CANCELLED: '已取消登录',
  E_AGY_AUTH_FAILED: '登录失败，下面有具体原因',
  E_AGY_NO_SUBSCRIPTION: '这个 Google 账号没有可用的反重力订阅',
  E_AGY_CALLBACK_NOT_LOOPBACK:
    '只接受本机回调链接（http://127.0.0.1:端口/… 或 http://localhost:端口/…）',
  E_AGY_CALLBACK_UNREACHABLE: '连接本机回调端口失败，可能登录已完成或运行时已退出',
  E_AGY_CALLBACK_REJECTED: '本机回调端口拒绝了这次验证',
  E_AGY_AUTH_URL_PENDING: '授权地址还没拿到，稍等一下再试',
  E_AGY_BAD_AUTH_URL: '运行时给的授权地址不在白名单内，已拒绝打开',
  E_AGY_OPEN_BROWSER_FAILED: '没能唤起系统浏览器，请复制链接手动打开',
  E_AGY_BAD_PROFILE_ID: '账号标识不合法',
  E_AGY_QUOTA_UNAVAILABLE: '官方 ACP 暂未开放配额查询接口',
  E_AGY_SECRETS_UNAVAILABLE: '系统加密后端不可用，凭据只能以受限权限的文件保存',
  E_ACP_TIMEOUT: '运行时没有在预期时间内回应',
  E_ACP_EXITED: '运行时进程意外退出',
  E_ACP_DISPOSED: '运行时连接已关闭',
  E_ACP_BAD_RESPONSE: '运行时返回了无法识别的结果',
  E_ACP_SPAWN_FAILED: '无法启动运行时（可执行文件不可用）',
  E_ACP_REMOTE: '运行时报告了错误'
}

const FALLBACK = '出了点问题，可以重试一次；反复失败请查看本地日志'

export function describeError(code: string): string {
  return ERROR_MESSAGES[code] ?? FALLBACK
}
