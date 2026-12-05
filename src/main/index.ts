import { app, BrowserWindow, Menu, nativeImage, safeStorage, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { access, mkdir, open, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { DeepSeekProvider } from './ai/providers/deepseek.ts'
import { OllamaProvider } from './ai/providers/ollama.ts'
import { OpencodeGoProvider } from './ai/providers/opencodeGo.ts'
import { OpenAiCompatibleProvider } from './ai/providers/openaiCompatible.ts'
import type { ChatProvider } from './ai/providers/types.ts'
import { protocolRequiresKey, type ProviderAccount } from './ai/domain/providerAccounts.ts'
import type { ProviderId } from './ai/domain/providerSettings.ts'
import type { Assistant } from './ai/domain/assistant.ts'
import type { Conversation, Message } from './ai/domain/conversation.ts'
import type { UsageLedgerRecord } from './ai/domain/usageLedger.ts'
import { resolveProviderConfig, type ProviderSettings } from './ai/domain/providerSettings.ts'
import { JsonFileStore } from './data/fileStore.ts'
import { buildDataPaths } from './core/paths.ts'
import { resolveAppIconPath } from './core/appIcon.ts'
import { isInternalNavigation, isSafeExternalUrl } from './core/externalLink.ts'
import { isSafeRelativePath } from './utils/paths.ts'
import { registerAssistantIpc } from './ipc/assistant.ts'
import { registerChatIpc } from './ipc/chat.ts'
import { registerConversationIpc } from './ipc/conversation.ts'
import { registerSettingsIpc } from './ipc/settings.ts'
import { registerProvidersIpc } from './ipc/providers.ts'
import { registerAgentIpc } from './ipc/agent.ts'
import { registerCliIpc } from './ipc/cli.ts'
import { CliRunService } from './services/cliRunService.ts'
import { registerAntigravityIpc } from './ipc/antigravity.ts'
import { AntigravityService } from './services/antigravityService.ts'
import { AcpJsonRpcClient } from './ai/acp/jsonRpcClient.ts'
import { resolvePathRuntime } from './ai/acp/registryInstaller.ts'
import { startCli } from './ai/cli/ptyHost.ts'
import { startHookServer } from './ai/cli/hookServer.ts'
import { installHooks, commandCodeSettingsPath } from './ai/cli/hookInstall.ts'
import { registerBackupIpc } from './ipc/backup.ts'
import { registerAttachmentsIpc } from './ipc/attachments.ts'
import { AttachmentService } from './services/attachmentService.ts'
import { collectReferencedImageIds } from './services/attachmentRetention.ts'
import { WorkspaceMountService } from './services/workspaceMountService.ts'
import { LocalFileReadService } from './services/localFileReadService.ts'
import { registerWorkspaceMountIpc } from './ipc/workspaceMount.ts'
import type { WorkspaceMount } from './ai/domain/workspaceMount.ts'
import { registerMcpIpc } from './ipc/mcp.ts'
import { registerClipboardIpc } from './ipc/clipboard.ts'
import { McpConnections } from './services/mcpConnections.ts'
import { BackupService } from './services/backupService.ts'
import { registerWorkspaceIpc } from './ipc/workspace.ts'
import { ToolRegistry } from './ai/tools/registry.ts'
import { createBuiltinTools } from './ai/tools/builtin/index.ts'
import { recordCrash } from './services/crashLogService.ts'
import { WorkspaceImportService } from './services/workspaceImportService.ts'
import { WorkspaceService } from './services/workspaceService.ts'
import { adoptUnboundConversations } from './services/assistantCleanup.ts'
import { searchWorkspaceFiles } from './services/retrievalService.ts'
import type { WorkspaceFile } from './ai/domain/workspace.ts'
import { AssistantService } from './services/assistantService.ts'
import type { ChatEngineDeps } from './services/chatEngine.ts'
import { ConversationService } from './services/conversationService.ts'
import { ProviderSettingsService } from './services/providerSettingsService.ts'
import { ProviderAccountsService } from './services/providerAccountsService.ts'
import { UsageLedgerService } from './services/usageLedgerService.ts'

// Windows 任务栏归并到 Electron 默认图标是 AppUserModelId 缺失导致的：
// 必须在 ready 之前设置，开发态（pnpm dev）才不会被并到 electron.exe 下。
if (process.platform === 'win32') {
  app.setAppUserModelId('com.pointstudio.app')
}

// 这个文件只做三件事：创建窗口、加载页面、处理平台生命周期。
// 它是组合根：负责把内核目录接起来（注册通道、注入存储与凭据），但自己不含业务逻辑。

// 主窗口引用：CLI 事件要推给它。只存一处，避免各处自己找窗口。
let mainWindow: BrowserWindow | null = null

function createWindow(): void {
  // 开发态/打包态都先解析一次图标；找不到就退回 Electron 默认图标。
  const iconPath = resolveAppIconPath({
    platform: process.platform,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    isPackaged: app.isPackaged,
    exists: existsSync
  })
  const iconImage = iconPath ? nativeImage.createFromPath(iconPath) : null
  const appIcon = iconImage && !iconImage.isEmpty() ? iconImage : null

  const window = new BrowserWindow({
    ...(appIcon ? { icon: appIcon } : {}),
    // 三栏（64 + 主区 + 320）在这个尺寸下才不会互相压扁；
    // 再小就交给 CSS 折叠：侧栏变图标轨、检查器可收起。
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    // 与默认深色主题一致，否则启动瞬间会闪一下白底。
    backgroundColor: '#0a0a0b',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  // 主窗口引用留给 CLI 事件推送用；窗口关掉就清空，避免往已销毁的窗口发。
  mainWindow = window
  window.on('closed', () => {
    if (mainWindow === window) {
      mainWindow = null
    }
  })

  // 外链统一交给系统浏览器：不额外开 Electron 子窗口，也不让页面自己导航走。
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event, url) => {
    if (isInternalNavigation(window.webContents.getURL(), url)) {
      return
    }
    event.preventDefault()
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url)
    }
  })

  // 菜单栏已移除，默认的 Ctrl+Shift+I / F12 也没了。
  // 开发态自己留一个 F12，免得每次都要去翻 devtools 端口。
  if (process.env.ELECTRON_RENDERER_URL) {
    window.webContents.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown' && input.key === 'F12') {
        window.webContents.toggleDevTools()
      }
    })
  }

  if (appIcon) {
    // Windows 任务栏/标题栏显式 setIcon 兜底；macOS 开发态更新 Dock。
    if (process.platform === 'win32') {
      window.setIcon(appIcon)
    }
    if (process.platform === 'darwin' && !app.isPackaged) {
      app.dock?.setIcon(appIcon)
    }
  }

  // 等首帧就绪再显示，避免看到白屏闪烁。
  window.on('ready-to-show', () => window.show())

  // 开发态由 electron-vite 注入 dev server 地址；生产态加载打包后的 html。
  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

/** 平台选择：新增平台只加一行。 */
function createProvider(id: ProviderId): ChatProvider {
  return id === 'ollama' ? new OllamaProvider() : new DeepSeekProvider()
}

/** 多服务商账户 → 对应的线路实现。未知协议按 OpenAI 兼容处理。 */
function createProviderForAccount(account: ProviderAccount): ChatProvider {
  switch (account.protocol) {
    case 'ollama':
      return new OllamaProvider()
    case 'opencode-go':
      return new OpencodeGoProvider()
    case 'deepseek':
      return new DeepSeekProvider()
    default:
      return new OpenAiCompatibleProvider({
        id: account.id,
        defaultBaseUrl: account.baseUrl,
        defaultModel: account.defaultModel
      })
  }
}

interface Services {
  conversations: ConversationService
  assistants: AssistantService
  settings: ProviderSettingsService
  accounts: ProviderAccountsService
  ledger: UsageLedgerService
  settingsFilePath: string
  workspace: WorkspaceService
  importer: WorkspaceImportService
  workspaceRoot: string
  backup: BackupService
  workspaceMounts: WorkspaceMountService
  localFiles: LocalFileReadService
}

/** 数据落在 userData 目录：不进仓库，也不需要用户选路径。 */
/** 延迟写盘的 store 必须在退出前冲刷，否则最后 200ms 的修改会丢。 */
const storesToFlush: Array<() => Promise<void>> = []

function buildServices(): Services {
  const paths = buildDataPaths(app.getPath('userData'))
  const deps = { newId: () => randomUUID(), now: () => new Date().toISOString() }

  const workspace = new WorkspaceService(new JsonFileStore<WorkspaceFile>(paths.workspaceIndex), deps)
  const importer = new WorkspaceImportService(workspace, {
    readSource: (absolutePath) => readFile(absolutePath, 'utf8'),
    writeStored: async (relativePath, content) => {
      await mkdir(paths.workspaceRoot, { recursive: true })
      await writeFile(join(paths.workspaceRoot, relativePath), content, 'utf8')
    },
    removeStored: async (relativePath) => {
      // 防御：登记文件被手改成 `../x` 也不许删到工作区外面去。
      if (!isSafeRelativePath(relativePath)) {
        return
      }
      // force 让「副本本来就不在」也算成功，重复点移除不会报错。
      await rm(join(paths.workspaceRoot, relativePath), { force: true })
    }
  })

  // 延迟写盘：界面操作不再同步等磁盘；退出前统一 flush（见 before-quit）。
  const conversationStore = new JsonFileStore<Conversation>(paths.conversations, { immediate: false })
  const messageStore = new JsonFileStore<Message>(paths.messages, { immediate: false })
  const assistantStore = new JsonFileStore<Assistant>(paths.assistants, { immediate: false })
  const ledgerStore = new JsonFileStore<UsageLedgerRecord>(paths.usageLedger, { immediate: false })
  const workspaceMountStore = new JsonFileStore<WorkspaceMount>(paths.workspacesIndex, {
    immediate: false
  })
  storesToFlush.push(
    () => conversationStore.flush(),
    () => messageStore.flush(),
    () => assistantStore.flush(),
    () => ledgerStore.flush(),
    () => workspaceMountStore.flush()
  )

  const settings = new ProviderSettingsService(
    new JsonFileStore<ProviderSettings>(paths.providerSettings),
    { now: () => new Date().toISOString() }
  )
  const accounts = new ProviderAccountsService(
    new JsonFileStore<ProviderAccount>(paths.providerAccounts),
    {
      now: () => new Date().toISOString(),
      // 首次启动时把旧的单行凭据迁进多账号库，Key 不用重填。
      legacy: { read: () => settings.read() },
      // 迁移哨兵：用户清空账户后重启，不会被旧 provider.json 复活。
      migration: {
        isDone: async () => {
          try {
            await access(paths.providerAccounts + '.migrated')
            return true
          } catch {
            return false
          }
        },
        markDone: async () => {
          await writeFile(paths.providerAccounts + '.migrated', new Date().toISOString(), 'utf8')
        }
      }
    }
  )

  const conversationsService = new ConversationService(conversationStore, messageStore, deps)
  const workspaceMounts = new WorkspaceMountService(workspaceMountStore, {
    newId: () => randomUUID(),
    now: () => new Date().toISOString(),
    statKind: async (absolutePath) => {
      try {
        const info = await stat(absolutePath)
        return info.isDirectory() ? 'dir' : info.isFile() ? 'file' : 'missing'
      } catch {
        return 'missing'
      }
    },
    clearConversations: (workspaceId) =>
      conversationsService.clearWorkspace(workspaceId).then(() => undefined)
  })
  const localFiles = new LocalFileReadService({
    stat: async (absolutePath) => {
      try {
        const info = await stat(absolutePath)
        return {
          kind: info.isDirectory() ? 'dir' : info.isFile() ? 'file' : 'missing',
          sizeBytes: info.size
        }
      } catch {
        return { kind: 'missing', sizeBytes: 0 }
      }
    },
    readFile: (absolutePath) => readFile(absolutePath),
    readHead: async (absolutePath, limitBytes) => {
      const handle = await open(absolutePath, 'r')
      try {
        const buffer = Buffer.alloc(limitBytes)
        const { bytesRead } = await handle.read(buffer, 0, limitBytes, 0)
        return buffer.subarray(0, bytesRead)
      } finally {
        await handle.close()
      }
    },
    readdir: async (absolutePath) => {
      const entries = await readdir(absolutePath, { withFileTypes: true })
      return entries.map((entry) => ({
        name: entry.name,
        kind: entry.isDirectory() ? ('dir' as const) : ('file' as const)
      }))
    },
    realpath: (absolutePath) => realpath(absolutePath)
  })

  return {
    backup: new BackupService(
      conversationStore,
      messageStore,
      assistantStore,
      { now: () => new Date().toISOString() },
      workspaceMountStore
    ),
    conversations: conversationsService,
    workspaceMounts,
    localFiles,
    assistants: new AssistantService(assistantStore, deps),
    settings,
    accounts,
    ledger: new UsageLedgerService(ledgerStore, {
      now: () => new Date().toISOString(),
      newId: () => randomUUID()
    }),
    settingsFilePath: paths.providerSettings,
    workspace,
    importer,
    workspaceRoot: paths.workspaceRoot
  }
}

/**
 * 崩溃落盘：写 userData/crash/ 并轮转。只在本机，不外传——个人版红线。
 */
function installCrashRecorder(
  dataDir: string
): (error: Error, context?: Record<string, unknown>) => void {
  const crashDir = buildDataPaths(dataDir).crashDir
  const env = {
    appVersion: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron
  }

  return (error, context = {}) => {
    void (async () => {
      try {
        await mkdir(crashDir, { recursive: true })
        await recordCrash(error, context, {
          now: () => new Date().toISOString(),
          env,
          writeFile: (name, content) => writeFile(join(crashDir, name), content, 'utf8'),
          listFiles: () => readdir(crashDir),
          removeFile: (name) => rm(join(crashDir, name), { force: true })
        })
      } catch {
        // 连崩溃日志都写不下去时只能放弃——不能让它再抛一次。
        console.error('[crash] 记录失败')
      }
    })()
  }
}

void app.whenReady().then(async () => {
  // 去掉 Electron 默认菜单（File / Edit / View / Window）：
  // 这是桌面工具，不是浏览器，菜单栏除了占一行没有任何用处。
  // 代价是默认快捷键（Ctrl+R / Ctrl+Shift+I）一起没了，开发期用 F12 开调试台兜住。
  Menu.setApplicationMenu(null)

  const services = buildServices()

  // 主进程未捕获异常落盘；宿主进程不可用时不阻断启动。
  const recordCrashToDisk = installCrashRecorder(app.getPath('userData'))
  process.on('uncaughtException', (error) => recordCrashToDisk(error, { source: 'main' }))
  process.on('unhandledRejection', (reason) =>
    recordCrashToDisk(reason instanceof Error ? reason : new Error(String(reason)), {
      source: 'main'
    })
  )

  // 启动收编：确保内置「通用助手」存在，把历史自由对话 / 孤儿会话挂过去。
  // 必须赶在注册 IPC 与建窗口之前——渲染层第一次 list 就要看到归属后的数据。
  try {
    await adoptUnboundConversations(services.assistants, services.conversations)
  } catch (error) {
    // 收编失败不该挡住启动：最坏情况是这一轮仍有孤儿会话，下次启动再收。
    recordCrashToDisk(error instanceof Error ? error : new Error(String(error)), {
      source: 'adopt-unbound-conversations'
    })
  }

  // 凭据优先级：设置界面保存过的 > 环境变量 > 默认（无 Key 时走本地假流式）。
  const savedSettings = await services.settings.read()
  const envConfig = {
    apiKey: process.env.DEEPSEEK_API_KEY ?? null,
    baseUrl: process.env.DEEPSEEK_BASE_URL ?? null,
    model: process.env.DEEPSEEK_MODEL ?? null
  }
  const resolved = resolveProviderConfig(savedSettings, envConfig)
  if (resolved.source === 'env') {
    console.info('[settings] 未保存凭据，使用环境变量中的模型配置')
  }

  // 引擎依赖是可变对象：设置里保存新凭据后原地替换，用户不必重启应用。
  const engine: ChatEngineDeps = {
    provider: createProvider(resolved.providerId),
    params: resolved.params,
    apiKey: resolved.apiKey,
    baseUrl: resolved.baseUrl,
    model: resolved.model
  }

  // 先注册通道再建窗，避免窗口刚起来就发消息、handler 还没就位。
  const attachments = new AttachmentService(
    buildDataPaths(app.getPath('userData')).attachmentsDir,
    { newId: () => randomUUID() }
  )

  /** 全库剩余的图片引用集：分叉共享的历史图片必须算在内。 */
  const collectReferencedImages = (keepImageIds?: Iterable<string>): Promise<Set<string>> =>
    collectReferencedImageIds(services.conversations, keepImageIds)

  registerConversationIpc({
    conversations: services.conversations,
    onMessagesChanged: async (keepImageIds) => {
      await attachments.pruneUnreferenced(await collectReferencedImages(keepImageIds))
    }
  })
  registerWorkspaceIpc({
    workspace: services.workspace,
    importer: services.importer,
    readStoredFile: (relativePath) => readFile(join(services.workspaceRoot, relativePath), 'utf8')
  })
  registerBackupIpc({ backup: services.backup })
  registerWorkspaceMountIpc({ mounts: services.workspaceMounts, files: services.localFiles })
  registerAttachmentsIpc({ attachments })
  // 启动时清一次孤儿附件：选中即落盘、放弃发送/删缩略图都会留下文件，
  // 只在删会话时回收会越积越多。
  void collectReferencedImages()
    .then((ids) => attachments.pruneUnreferenced(ids))
    .catch(() => undefined)
  registerClipboardIpc()

  // 工具注册表：内置只读工具 + 工作区读取。MCP 工具待传输层落地后再注册。
  const tools = new ToolRegistry()
  for (const tool of createBuiltinTools({
    readTextFile: (relativePath) => readFile(join(services.workspaceRoot, relativePath), 'utf8')
  })) {
    tools.register(tool)
  }
  registerAgentIpc({
    engine,
    tools,
    mounts: services.workspaceMounts,
    files: services.localFiles
  })

  // 外部 MCP 服务：接入的工具进同一个注册表，Agent 因而能直接调用。
  const mcpConnections = new McpConnections(tools)
  registerMcpIpc({ connections: mcpConnections })
  app.on('before-quit', () => mcpConnections.removeAll())

  // CLI 引擎：与 ChatProvider 并列的第二条执行引擎。
  // 装在这里而不是 services/ 里，是为了让「用哪条引擎」成为装配层的决定——
  // 内核目录里不出现 if (isCli) 这种分叉。
  const cliRun = new CliRunService({
    startCli: (config, runOptions) =>
      startCli(config, runOptions, (program, args, spawnOptions) =>
        // 延迟 require：只有真正要跑 CLI 时才加载原生模块，
        // 没装或编不过的用户仍然能正常用应用的其他部分。
        require('node-pty').spawn(program, args, spawnOptions)
      ),
    startHookServer: () => startHookServer(0),
    installHooks: async () => {
      await installHooks(
        commandCodeSettingsPath(app.getPath('home')),
        join(app.getPath('userData'), 'cli-hook.mjs'),
        'cli-hook.mjs'
      )
    }
  })
  registerCliIpc({ service: cliRun, getWindow: () => mainWindow })
  app.on('before-quit', () => {
    void cliRun.stop()
  })

  // 反重力：官方 ACP 运行时 + 隔离多账号。与 CLI 并列的第三条执行引擎，
  // 但生命周期完全不同（常驻、多进程、要浏览器），所以单独一个服务。
  const antigravity = new AntigravityService({
    userDataDir: app.getPath('userData'),
    platform: process.platform,
    // 垫片要用 `ELECTRON_RUN_AS_NODE=1` 跑当前 Electron：用户机器上不必有 Node。
    execPath: process.execPath,
    now: () => new Date().toISOString(),
    newId: () => randomUUID(),
    baseEnv: process.env,
    // safeStorage 只在 app ready 之后可用；延迟到调用时再读，避免启动早期拿到空壳。
    cipher: {
      isAvailable: () => {
        try {
          return safeStorage.isEncryptionAvailable()
        } catch {
          return false
        }
      },
      encryptString: (plain) => safeStorage.encryptString(plain),
      decryptString: (encrypted) => safeStorage.decryptString(encrypted)
    },
    openExternal: (url) => shell.openExternal(url),
    fetchImpl: fetch,
    spawn: (options, hooks) =>
      new AcpJsonRpcClient({
        spawnOptions: {
          command: options.command,
          args: options.args,
          cwd: options.cwd,
          env: options.env
        },
        // 运行时把授权链接只打在 stderr：这条通路断了，界面就永远卡在
        // 「正在启动运行时」——接口本身允许空，但装配层必须接上。
        ...(hooks?.onStderr ? { onStderr: hooks.onStderr } : {}),
        ...(hooks?.onStderrChunk ? { onStderrChunk: hooks.onStderrChunk } : {})
      }),
    resolveOnPath: (name) => resolvePathRuntime(name, process.platform, process.env)
  })
  registerAntigravityIpc({ service: antigravity, getWindow: () => mainWindow })
  app.on('before-quit', () => antigravity.dispose())
  // 首帧之后做一次运行时验活：失败只记状态，不挡启动。
  void antigravity.verifyRuntime().catch(() => undefined)

  // 退出前把待写数据冲刷干净。preventDefault 一次，flush 完再真正退出。
  let flushedOnQuit = false
  app.on('before-quit', (event) => {
    if (flushedOnQuit || storesToFlush.length === 0) {
      return
    }
    event.preventDefault()
    flushedOnQuit = true
    void Promise.all(storesToFlush.map((flush) => flush()))
      .catch(() => undefined)
      .finally(() => app.quit())
  })
  registerAssistantIpc({ assistants: services.assistants, conversations: services.conversations })
  registerSettingsIpc({
    settings: services.settings,
    onChange: (next) => {
      const applied = resolveProviderConfig(next, envConfig)
      engine.provider = createProvider(applied.providerId)
      engine.params = applied.params
      engine.apiKey = applied.apiKey
      engine.baseUrl = applied.baseUrl
      engine.model = applied.model
    }
  })
  registerChatIpc({
    conversations: services.conversations,
    assistants: services.assistants,
    engine,
    // 附图：只读 base64 交给三套协议，图片本身永不进 messages.json。
    readImage: async (id) => {
      const read = await attachments.readBase64(id)
      return read.ok ? read.value : null
    },
    // Phase 1：附带本地文件（零拷贝直读；敏感路径/二进制/超大都在服务层拦）。
    readLocalFile: (absolutePath) => services.localFiles.readTextFile(absolutePath),
    // 真实用量落本地账本（按服务商 + 助手聚合，供「设置 → 用量」展示）。
    onUsageRecorded: async (record) => {
      await services.ledger.record(record)
    },
    // 检索是可选能力：工作区为空时它自然返回空数组，不影响对话。
    retrieval: {
      search: async (query) =>
        searchWorkspaceFiles(query, await services.workspace.list(), {
          readTextFile: (relativePath) => readFile(join(services.workspaceRoot, relativePath), 'utf8')
        })
    }
  })
  registerProvidersIpc({ accounts: services.accounts, ledger: services.ledger })

  // 多服务商路由：会话 / 助手绑定了 providerId 时，按该家的 Key 与地址发起请求。
  engine.resolveAccount = async (providerId) => {
    if (!providerId) {
      return null
    }
    const account = await services.accounts.getInternal(providerId)
    if (!account) {
      return null
    }
    if (protocolRequiresKey(account.protocol) && account.apiKey.trim() === '') {
      return null
    }
    return {
      provider: createProviderForAccount(account),
      providerId: account.id,
      apiKey: account.apiKey,
      baseUrl: account.baseUrl,
      model: account.defaultModel,
      ...(account.params ? { params: account.params } : {})
    }
  }

  createWindow()

  // macOS：点 dock 图标且没有窗口时重开一个。
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// macOS 惯例是关窗不退出；其它平台关窗即退出。
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
