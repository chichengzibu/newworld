/**
 * New World - 插件沙箱协议(纯函数层)
 *
 * 【定位】插件进程沙箱的消息契约。宿主(main)与插件子进程(bootstrap)
 * 之间只允许 JSON-lines 消息 crossing 进程边界,一切校验在这里集中:
 *   · 消息形状 fail-closed —— 未知 t / 缺字段 / 类型错误一律拒绝;
 *   · 尺寸上限 —— 单行超限即协议违规,调用方杀子进程,不截断伪造;
 *   · options/args 白名单清洗 —— 插件代码不可信,拒绝原型污染键。
 *
 * 【为什么不用 fork IPC】MessagePort 无法穿过 Windows Job Object 启动器
 * (win-job-runner.exe 只转发 stdio 句柄),管道协议让 Job Object 的内存
 * 限额与 KILL_ON_JOB_CLOSE 对插件同样生效。
 *
 * 本文件不 import 任何 Electron/Node 运行时 API,可在单测里直接跑。
 */
import type { PluginRegisterToolOptions } from '../PluginTypes'

/** 协议版本(握手校验;版本不一致直接拒绝激活) */
export const PLUGIN_SANDBOX_PROTOCOL_VERSION = 1

/** 单条消息最大字节数(超出 = 协议违规 → 杀子进程) */
export const PLUGIN_SANDBOX_MAX_MESSAGE_BYTES = 4 * 1024 * 1024

/** 插件日志单条消息最大字节数(超出截断,不杀进程) */
export const PLUGIN_SANDBOX_MAX_LOG_MESSAGE_BYTES = 4 * 1024

/** 子进程 stderr 转发预算(超出停止转发,防止日志洪泛) */
export const PLUGIN_SANDBOX_STDERR_BUDGET_BYTES = 64 * 1024

/** 单个插件进程并发 invoke 上限(超出立即诚实拒绝) */
export const PLUGIN_SANDBOX_MAX_PENDING_INVOKES = 16

/** 激活握手总超时(hello → activated) */
export const PLUGIN_SANDBOX_DEFAULT_ACTIVATION_TIMEOUT_MS = 15_000

/** 单次 invoke 兜底超时(适配器层另有一层超时) */
export const PLUGIN_SANDBOX_DEFAULT_INVOKE_TIMEOUT_MS = 60_000

/** 插件子进程默认 Job Object 限额(可用 runner 时在 Windows 生效) */
export const PLUGIN_SANDBOX_DEFAULT_JOB_LIMITS = {
  maxMemoryMB: 1024,
  maxProcesses: 16,
} as const

/** 子进程 → 宿主 消息 */
export type SandboxChildMessage =
  | { t: 'hello'; v: number; node: string }
  | { t: 'registered'; name: string; options: PluginRegisterToolOptions }
  | { t: 'log'; level: 'info' | 'warn' | 'error'; message: string }
  | { t: 'activated' }
  | { t: 'fatal'; stage: string; message: string }
  | { t: 'result'; callId: string; hasValue?: boolean; value?: unknown; thrown?: string }
  | { t: 'progress'; callId: string; progress: number; total?: number; message?: string }
  | { t: 'deactivated'; ok: boolean; error?: string }

/** 宿主 → 子进程 消息 */
export type SandboxHostMessage =
  | { t: 'activate' }
  | { t: 'invoke'; callId: string; name: string; args: Record<string, unknown> }
  | { t: 'cancel'; callId: string }
  | { t: 'deactivate' }
  | { t: 'shutdown' }

export type SandboxMessage = SandboxChildMessage | SandboxHostMessage

export type ParseResult =
  | { ok: true; message: SandboxChildMessage }
  | { ok: false; error: string }

const CHILD_MESSAGE_TYPES = new Set([
  'hello', 'registered', 'log', 'activated', 'fatal', 'result', 'progress', 'deactivated',
])

const NAME_MAX_LENGTH = 128
const CALL_ID_MAX_LENGTH = 64
const LOG_MESSAGE_MAX_LENGTH = PLUGIN_SANDBOX_MAX_LOG_MESSAGE_BYTES

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function hasPollutedKey(record: Record<string, unknown>): boolean {
  for (const key of Object.keys(record)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return true
  }
  return false
}

/**
 * 解析一行子进程输出。任何形状问题都返回 { ok:false } —— 调用方按
 * 协议违规处理(杀子进程),绝不带着半信半疑的状态继续跑。
 */
export function parseSandboxMessage(raw: string): ParseResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return { ok: false, error: `JSON 解析失败: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (!isPlainObject(parsed)) return { ok: false, error: '消息不是对象' }
  const t = parsed.t
  if (typeof t !== 'string' || !CHILD_MESSAGE_TYPES.has(t)) {
    return { ok: false, error: `未知消息类型: ${typeof t === 'string' ? t.slice(0, 32) : typeof t}` }
  }
  const str = (value: unknown, max: number): string | null =>
    typeof value === 'string' && value.length <= max ? value : null

  switch (t) {
    case 'hello': {
      const node = str(parsed.node, 32)
      if (typeof parsed.v !== 'number' || !Number.isFinite(parsed.v) || !node) {
        return { ok: false, error: 'hello 缺少合法 v/node' }
      }
      return { ok: true, message: { t: 'hello', v: parsed.v, node } }
    }
    case 'registered': {
      const name = str(parsed.name, NAME_MAX_LENGTH)
      if (!name || !name.trim()) return { ok: false, error: 'registered 缺少合法 name' }
      const options = sanitizeToolOptions(parsed.options)
      if (!options.ok) return { ok: false, error: `registered options 非法: ${options.error}` }
      return { ok: true, message: { t: 'registered', name: name.trim(), options: options.value } }
    }
    case 'log': {
      const level = parsed.level
      if (level !== 'info' && level !== 'warn' && level !== 'error') {
        return { ok: false, error: 'log 级别非法' }
      }
      const message = typeof parsed.message === 'string' ? parsed.message.slice(0, LOG_MESSAGE_MAX_LENGTH) : ''
      return { ok: true, message: { t: 'log', level, message } }
    }
    case 'activated':
      return { ok: true, message: { t: 'activated' } }
    case 'fatal': {
      const stage = str(parsed.stage, 64)
      const message = typeof parsed.message === 'string' ? parsed.message.slice(0, 4096) : ''
      if (!stage) return { ok: false, error: 'fatal 缺少 stage' }
      return { ok: true, message: { t: 'fatal', stage, message } }
    }
    case 'result': {
      const callId = str(parsed.callId, CALL_ID_MAX_LENGTH)
      if (!callId) return { ok: false, error: 'result 缺少 callId' }
      if (parsed.thrown !== undefined && typeof parsed.thrown !== 'string') {
        return { ok: false, error: 'result.thrown 非字符串' }
      }
      if (parsed.thrown !== undefined) {
        return { ok: true, message: { t: 'result', callId, thrown: parsed.thrown } }
      }
      return { ok: true, message: { t: 'result', callId, hasValue: parsed.hasValue === true, value: parsed.value } }
    }
    case 'progress': {
      const callId = str(parsed.callId, CALL_ID_MAX_LENGTH)
      if (!callId || typeof parsed.progress !== 'number' || !Number.isFinite(parsed.progress)) {
        return { ok: false, error: 'progress 缺少 callId/progress' }
      }
      const message: { t: 'progress'; callId: string; progress: number; total?: number; message?: string } = {
        t: 'progress',
        callId,
        progress: parsed.progress,
      }
      if (typeof parsed.total === 'number' && Number.isFinite(parsed.total)) message.total = parsed.total
      if (typeof parsed.message === 'string') message.message = parsed.message.slice(0, 1024)
      return { ok: true, message }
    }
    case 'deactivated': {
      if (typeof parsed.ok !== 'boolean') return { ok: false, error: 'deactivated 缺少 ok' }
      const message: { t: 'deactivated'; ok: boolean; error?: string } = { t: 'deactivated', ok: parsed.ok }
      if (typeof parsed.error === 'string') message.error = parsed.error.slice(0, 4096)
      return { ok: true, message }
    }
    default:
      return { ok: false, error: '未可达分支' }
  }
}

/**
 * 清洗 registerTool options:只允许白名单字段 + 合法类型。
 * 插件声明不可信 —— 未知字段丢弃,类型错误拒绝整条注册。
 */
export function sanitizeToolOptions(raw: unknown): { ok: true; value: PluginRegisterToolOptions } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: {} }
  if (!isPlainObject(raw)) return { ok: false, error: '不是对象' }
  if (hasPollutedKey(raw)) return { ok: false, error: '包含原型污染键' }
  const value: PluginRegisterToolOptions = {}
  if (raw.description !== undefined) {
    if (typeof raw.description !== 'string' || raw.description.length > 4096) {
      return { ok: false, error: 'description 非法' }
    }
    value.description = raw.description
  }
  if (raw.parameters !== undefined) {
    if (!isPlainObject(raw.parameters) || hasPollutedKey(raw.parameters)) {
      return { ok: false, error: 'parameters 非法' }
    }
    value.parameters = raw.parameters
  }
  if (raw.requiresPermission !== undefined) {
    if (typeof raw.requiresPermission !== 'boolean') return { ok: false, error: 'requiresPermission 非布尔' }
    value.requiresPermission = raw.requiresPermission
  }
  if (raw.sideEffect !== undefined) {
    if (typeof raw.sideEffect !== 'boolean') return { ok: false, error: 'sideEffect 非布尔' }
    value.sideEffect = raw.sideEffect
  }
  return { ok: true, value }
}

/**
 * 校验 invoke args:必须是 plain object(非数组),拒绝原型污染键。
 * LLM 产生的参数经此二次把关后才进入插件进程。
 */
export function validateInvokeArgs(raw: unknown): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (!isPlainObject(raw)) return { ok: false, error: 'args 不是对象' }
  if (hasPollutedKey(raw)) return { ok: false, error: 'args 包含原型污染键' }
  return { ok: true, value: raw }
}

/** 序列化一条宿主消息;超过尺寸上限抛错(调用方按协议违规处理) */
export function serializeSandboxMessage(
  message: SandboxHostMessage,
  maxBytes: number = PLUGIN_SANDBOX_MAX_MESSAGE_BYTES,
): string {
  const line = JSON.stringify(message)
  if (Buffer.byteLength(line, 'utf8') > maxBytes) {
    throw new Error(`沙箱消息超过尺寸上限(${maxBytes} 字节)`)
  }
  return line
}

/** 日志消息截断(宿主转发与 bootstrap 自检共用同一口径) */
export function truncateSandboxLogMessage(message: string): string {
  return message.length > LOG_MESSAGE_MAX_LENGTH ? message.slice(0, LOG_MESSAGE_MAX_LENGTH) : message
}