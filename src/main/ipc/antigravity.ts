// ipc/antigravity —— 反重力通道的边界。
//
// 只做四件事：校验入参、调服务、把结果折成 IpcResult、把事件推给渲染层。
// 不含业务判断：装在哪、怎么隔离、状态怎么转移全在 services/antigravityService。
//
// 与 ipc/cli 同一套风格：错误码化（渲染层按码分支），事件高频 / 状态低频各一条通道。
import { ipcMain, type BrowserWindow } from 'electron'

import {
  ANTIGRAVITY_CHANNELS,
  type AntigravityAuthConfigRequest,
  type AntigravityAuthFlowDto,
  type AntigravityAuthMethod,
  type AntigravityEventDto,
  type AntigravityProfileDto,
  type AntigravityStatusDto,
  type IpcResult
} from '../../shared/types/ipc.ts'
import { AUTH_METHODS, type AntigravityService, type AntigravityServiceResult } from '../services/antigravityService.ts'

export interface AntigravityIpcOptions {
  service: AntigravityService
  /** 事件推给哪个窗口；null 表示窗口已关（事件丢弃即可）。 */
  getWindow(): BrowserWindow | null
}

/** profileId 只允许安全字符：它会被拼进目录名与文件名。 */
const PROFILE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

function readProfileId(value: unknown): string | null {
  return typeof value === 'string' && PROFILE_ID_PATTERN.test(value) ? value : null
}

function readAuthConfig(value: unknown): AntigravityAuthConfigRequest | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const record = value as Record<string, unknown>
  const profileId = readProfileId(record['profileId'])
  if (!profileId) {
    return null
  }
  const authMethod = record['authMethod']
  if (typeof authMethod !== 'string' || !AUTH_METHODS.includes(authMethod as AntigravityAuthMethod)) {
    return null
  }
  const readOptionalString = (key: string): string | null | undefined => {
    const raw = record[key]
    if (raw === undefined) {
      return undefined
    }
    if (raw === null) {
      return null
    }
    return typeof raw === 'string' && raw.length <= 4096 ? raw : undefined
  }
  const gcpProject = readOptionalString('gcpProject')
  const gcpLocation = readOptionalString('gcpLocation')
  const apiKey = readOptionalString('apiKey')
  const label = readOptionalString('label')

  // 任何一个字段类型不对就整单拒绝：半合法的请求最容易写出半套配置。
  for (const value of [gcpProject, gcpLocation, apiKey, label]) {
    if (value === undefined) {
      return null
    }
  }

  return {
    profileId,
    authMethod: authMethod as AntigravityAuthMethod,
    gcpProject: gcpProject ?? null,
    gcpLocation: gcpLocation ?? null,
    apiKey: apiKey ?? null,
    label: label ?? null
  }
}

function toIpc<T>(result: AntigravityServiceResult<T>): IpcResult<T> {
  return result.ok ? { ok: true, value: result.value } : { ok: false, code: result.code }
}

export function registerAntigravityIpc(options: AntigravityIpcOptions): void {
  const { service } = options

  // 状态变化与安装进度都推给渲染层：界面不轮询，也不自己攒状态。
  service.subscribe((event) => {
    const window = options.getWindow()
    if (!window || window.isDestroyed()) {
      return
    }
    window.webContents.send(ANTIGRAVITY_CHANNELS.event, toEventDto(event))
  })

  ipcMain.handle(
    ANTIGRAVITY_CHANNELS.status,
    async (): Promise<AntigravityStatusDto> => service.status()
  )

  ipcMain.handle(
    ANTIGRAVITY_CHANNELS.installRuntime,
    async (): Promise<IpcResult<AntigravityStatusDto>> => toIpc(await service.installRuntime())
  )

  ipcMain.handle(
    ANTIGRAVITY_CHANNELS.setCustomRuntimePath,
    async (_event, raw: unknown): Promise<IpcResult<AntigravityStatusDto>> => {
      if (raw !== null && typeof raw !== 'string') {
        return { ok: false, code: 'E_AGY_BAD_PATH' }
      }
      return toIpc(await service.setCustomRuntimePath(raw as string | null))
    }
  )

  ipcMain.handle(
    ANTIGRAVITY_CHANNELS.createProfile,
    async (_event, raw: unknown): Promise<IpcResult<AntigravityProfileDto>> => {
      if (!raw || typeof raw !== 'object') {
        return { ok: false, code: 'E_AGY_LABEL_REQUIRED' }
      }
      const label = (raw as Record<string, unknown>)['label']
      if (typeof label !== 'string') {
        return { ok: false, code: 'E_AGY_LABEL_REQUIRED' }
      }
      return toIpc(await service.createProfile({ label }))
    }
  )

  ipcMain.handle(
    ANTIGRAVITY_CHANNELS.switchProfile,
    async (_event, raw: unknown): Promise<IpcResult<AntigravityStatusDto>> => {
      const profileId = readProfileId(raw)
      if (!profileId) {
        return { ok: false, code: 'E_AGY_PROFILE_NOT_FOUND' }
      }
      return toIpc(await service.switchProfile(profileId))
    }
  )

  ipcMain.handle(
    ANTIGRAVITY_CHANNELS.removeProfile,
    async (_event, raw: unknown): Promise<IpcResult<AntigravityStatusDto>> => {
      const profileId = readProfileId(raw)
      if (!profileId) {
        return { ok: false, code: 'E_AGY_PROFILE_NOT_FOUND' }
      }
      return toIpc(await service.removeProfile(profileId))
    }
  )

  ipcMain.handle(
    ANTIGRAVITY_CHANNELS.saveAuthConfig,
    async (_event, raw: unknown): Promise<IpcResult<AntigravityProfileDto>> => {
      const request = readAuthConfig(raw)
      if (!request) {
        return { ok: false, code: 'E_BAD_INPUT' }
      }
      return toIpc(await service.saveAuthConfig(request))
    }
  )

  ipcMain.handle(
    ANTIGRAVITY_CHANNELS.startAuth,
    async (_event, raw: unknown): Promise<IpcResult<AntigravityAuthFlowDto>> => {
      const profileId = readProfileId(raw)
      if (!profileId) {
        return { ok: false, code: 'E_AGY_PROFILE_NOT_FOUND' }
      }
      return toIpc(await service.startAuth(profileId))
    }
  )

  ipcMain.handle(
    ANTIGRAVITY_CHANNELS.submitCallbackUrl,
    async (_event, raw: unknown): Promise<IpcResult<AntigravityAuthFlowDto>> => {
      if (typeof raw !== 'string' || raw.length > 4096) {
        return { ok: false, code: 'E_AGY_CALLBACK_NOT_LOOPBACK' }
      }
      return toIpc(await service.submitCallbackUrl(raw))
    }
  )

  ipcMain.handle(
    ANTIGRAVITY_CHANNELS.cancelAuth,
    async (): Promise<IpcResult<AntigravityAuthFlowDto>> => toIpc(await service.cancelAuth())
  )

  ipcMain.handle(
    ANTIGRAVITY_CHANNELS.signOut,
    async (_event, raw: unknown): Promise<IpcResult<AntigravityStatusDto>> => {
      const profileId = readProfileId(raw)
      if (!profileId) {
        return { ok: false, code: 'E_AGY_PROFILE_NOT_FOUND' }
      }
      return toIpc(await service.signOut(profileId))
    }
  )
}

/** 服务内部事件 → IPC DTO。这里再挡一层，确保没有任何内部字段漏出去。 */
export function toEventDto(event: AntigravityEventDto): AntigravityEventDto {
  if (event.type === 'install-progress') {
    return {
      type: 'install-progress',
      stage: event.stage,
      percent: typeof event.percent === 'number' ? event.percent : null,
      message: String(event.message)
    }
  }
  if (event.type === 'auth-flow') {
    return {
      type: 'auth-flow',
      flow: {
        profileId: event.flow.profileId,
        phase: event.flow.phase,
        authUrl: event.flow.authUrl,
        message: event.flow.message,
        startedAt: event.flow.startedAt
      }
    }
  }
  return { type: 'status-changed', status: event.status }
}
