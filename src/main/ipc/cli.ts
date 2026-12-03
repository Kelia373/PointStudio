// ipc/cli —— CLI 引擎的主↔渲染边界。
//
// 只做三件事：把请求转给 services/cliRunService、把运行态事件推给界面、把错误码化。
// 不做业务判断：什么都不在这里决定。
//
// 一条边界：**输出是高频事件**，这里原样转发，节流交给界面。
// 在主进程里加节流会让「进程崩溃前最后几百毫秒的输出」丢失，而那正是最需要看的。

import { ipcMain, type BrowserWindow } from 'electron'

import {
  CLI_CHANNELS,
  type CliPromptDisposalDto,
  type CliRunEventDto,
  type CliStartResultDto,
  type CliStatusDto,
  type IpcResult
} from '../../shared/types/ipc.ts'
import { findAgentConfig } from '../ai/cli/catalog.ts'
import type { CliRunService } from '../services/cliRunService.ts'

export interface CliIpcOptions {
  service: CliRunService
  /** 事件推给这个窗口。null 表示窗口已关，静默丢弃。 */
  getWindow(): BrowserWindow | null
}

/** 校验并归一化启动请求。渲染层传来的东西一律不可信。 */
function readStartRequest(value: unknown): { agentId: string; cwd: string } | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const request = value as Record<string, unknown>
  const agentId = request['agentId']
  const cwd = request['cwd']
  if (typeof agentId !== 'string' || typeof cwd !== 'string') {
    return null
  }
  const trimmed = cwd.trim()
  // 必须绝对路径：相对路径的基准是主进程 cwd，与用户以为的不是一回事。
  if (!trimmed || !/^([a-zA-Z]:[\\/]|\/)/.test(trimmed)) {
    return null
  }
  return { agentId, cwd: trimmed }
}

export function registerCliIpc(options: CliIpcOptions): void {
  const { service, getWindow } = options

  // 运行态事件推给渲染层。整个应用只需一条推送通道。
  service.subscribe((event) => {
    const window = getWindow()
    if (!window || window.isDestroyed()) {
      return
    }
    window.webContents.send(CLI_CHANNELS.event, toDto(event))
  })

  ipcMain.handle(
    CLI_CHANNELS.start,
    async (_event, raw: unknown): Promise<IpcResult<CliStartResultDto>> => {
      const request = readStartRequest(raw)
      if (!request) {
        return { ok: false, code: 'E_CLI_BAD_REQUEST' }
      }

      const config = findAgentConfig(request.agentId)
      if (!config) {
        // 未适配的 CLI 明确报出来，而不是拿默认配置去试。
        return { ok: false, code: 'E_CLI_NOT_ADAPTED' }
      }

      const result = await service.start({ config, cwd: request.cwd })
      if (!result.ok) {
        return { ok: false, code: result.error }
      }
      return {
        ok: true,
        value: { pid: result.pid, hooksConnected: service.status().hooksConnected }
      }
    }
  )

  ipcMain.handle(
    CLI_CHANNELS.send,
    async (_event, raw: unknown): Promise<IpcResult<CliPromptDisposalDto>> => {
      if (typeof raw !== 'string') {
        return { ok: false, code: 'E_CLI_BAD_TEXT' }
      }
      return { ok: true, value: service.send(raw) }
    }
  )

  ipcMain.handle(CLI_CHANNELS.stop, async (): Promise<IpcResult<true>> => {
    await service.stop()
    return { ok: true, value: true }
  })

  ipcMain.handle(CLI_CHANNELS.status, async (): Promise<CliStatusDto> => service.status())
}

/** 主进程内部类型 → IPC DTO。只取界面需要的字段，不把内部结构漏出去。 */
function toDto(event: { type: string } & Record<string, unknown>): CliRunEventDto {
  if (event.type === 'output') {
    return { type: 'output', data: String(event['data'] ?? '') }
  }
  if (event.type === 'hook') {
    const hook = (event['event'] ?? {}) as Record<string, unknown>
    return {
      type: 'hook',
      event: {
        event: String(hook['event'] ?? 'unknown'),
        ...(typeof hook['toolName'] === 'string' ? { toolName: hook['toolName'] } : {}),
        ...(typeof hook['sessionId'] === 'string' ? { sessionId: hook['sessionId'] } : {}),
        ...(typeof hook['cwd'] === 'string' ? { cwd: hook['cwd'] } : {})
      }
    }
  }
  const info = (event['info'] ?? {}) as Record<string, unknown>
  return {
    type: 'exited',
    code: typeof info['code'] === 'number' ? info['code'] : null,
    reason: String(info['reason'] ?? 'exited'),
    verified: info['verified'] === true
  }
}
