/**
 * New World - 插件沙箱子进程引导(bootstrap)
 *
 * 【运行形态】由宿主以独立 Node 子进程启动(生产环境经 win-job-runner.exe
 * 包一层 Job Object 内存限额;见 PluginSandboxRuntime)。argv 约定:
 *   node plugin-sandbox-bootstrap.cjs <pluginId> <pluginDir> <entryPath>
 * 环境变量 NW_PLUGIN_SANDBOX_MAX_BYTES 覆盖单条消息字节上限(默认 4 MiB)。
 *
 * 【协议】stdout 上只允许写 JSON-lines(PluginSandboxProtocol.ts 是契约真源;
 * 本文件为子进程侧实现,两者必须同步演进)。收到未知输入一律 fail-closed。
 *
 * 【stdout 纪律】插件代码 console.* 被重定向为 log 消息 —— 直接写
 * process.stdout/stderr 的插件代码可能污染协议,宿主会按协议违规杀进程。
 * stderr 仅用于 bootstrap 自身的诊断输出。
 *
 * 【失败语义】任何致命错误先回 fatal 消息再退出(码 1),不伪造 activated;
 * 用法错误(argv 缺失)退出码 2。插件工具超时/中止由宿主侧管理,这里只
 * 在收到 cancel 后丢弃迟到的结果。
 */
'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const PROTOCOL_VERSION = 1
const MAX_MESSAGE_BYTES = Number(process.env.NW_PLUGIN_SANDBOX_MAX_BYTES) > 0
  ? Number(process.env.NW_PLUGIN_SANDBOX_MAX_BYTES)
  : 4 * 1024 * 1024
const MAX_LOG_MESSAGE_BYTES = 4 * 1024
const MAX_STDERR_DIAGNOSTICS = 64 * 1024

const [, , pluginId, pluginDir, entryPath] = process.argv
if (!pluginId || !pluginDir || !entryPath) {
  process.stderr.write('usage: plugin-sandbox-bootstrap.cjs <pluginId> <pluginDir> <entryPath>\n')
  process.exit(2)
}

/** 已注册工具: name → handler(handler 只存在于本子进程,跨边界只传声明) */
const tools = new Map()
/** 已取消的 callId(handler 迟到结果直接丢弃) */
const cancelled = new Set()
/** activate 成功后持有的插件定义(deactivate 时调用其 deactivate) */
let definition = null
let shuttingDown = false

let stderrWritten = 0
function stderrDiag(text) {
  if (stderrWritten >= MAX_STDERR_DIAGNOSTICS) return
  const chunk = String(text).slice(0, 4096)
  stderrWritten += chunk.length
  try {
    process.stderr.write(chunk)
  } catch {
    // stderr 不可写时静默 —— 诊断输出尽力而为
  }
}

function send(message) {
  let line
  try {
    line = JSON.stringify(message)
  } catch (error) {
    fatal('serialize', error instanceof Error ? error.message : String(error))
    return
  }
  if (Buffer.byteLength(line, 'utf8') > MAX_MESSAGE_BYTES) {
    // 超限消息不发送、不截断 —— 对工具结果降级为诚实失败,其余按协议违规退出
    if (message.t === 'result') {
      const fallback = JSON.stringify({
        t: 'result',
        callId: message.callId,
        thrown: 'tool result exceeds sandbox size limit',
      })
      process.stdout.write(fallback + '\n')
      return
    }
    fatal('size', 'outgoing message exceeds sandbox size limit')
    return
  }
  process.stdout.write(line + '\n')
}

function fatal(stage, message) {
  send({ t: 'fatal', stage: String(stage).slice(0, 64), message: String(message).slice(0, 4096) })
  process.exitCode = 1
  setTimeout(() => process.exit(1), 50).unref()
}

function logMessage(level, raw) {
  let message
  try {
    message = typeof raw === 'string' ? raw : require('node:util').inspect(raw, { depth: 3 })
  } catch {
    message = String(raw)
  }
  if (message.length > MAX_LOG_MESSAGE_BYTES) message = message.slice(0, MAX_LOG_MESSAGE_BYTES)
  send({ t: 'log', level, message })
}

// console.* 重定向:插件随手打的日志进宿主日志流,不污染 stdout 协议
console.log = (...args) => logMessage('info', args.length === 1 ? args[0] : args)
console.info = (...args) => logMessage('info', args.length === 1 ? args[0] : args)
console.debug = (...args) => logMessage('info', args.length === 1 ? args[0] : args)
console.warn = (...args) => logMessage('warn', args.length === 1 ? args[0] : args)
console.error = (...args) => logMessage('error', args.length === 1 ? args[0] : args)

function registerTool(name, handler, options) {
  if (typeof name !== 'string' || !name.trim()) {
    throw new Error('registerTool 需要非空工具名')
  }
  if (typeof handler !== 'function') {
    throw new Error(`工具 ${name} 缺少执行函数`)
  }
  const trimmed = name.trim()
  if (tools.has(trimmed)) {
    throw new Error(`工具 ${trimmed} 重复注册`)
  }
  if (options !== undefined) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new Error(`工具 ${trimmed} options 不是对象`)
    }
    for (const key of Object.keys(options)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        throw new Error(`工具 ${trimmed} options 包含非法键`)
      }
    }
  }
  tools.set(trimmed, handler)
  send({ t: 'registered', name: trimmed, options: options && typeof options === 'object' ? options : {} })
}

function buildContext() {
  return {
    pluginId,
    pluginDir,
    config: {},
    registerTool,
    log: {
      info: (message) => logMessage('info', message),
      warn: (message) => logMessage('warn', message),
      error: (message) => logMessage('error', message),
    },
  }
}

async function loadDefinition() {
  const resolvedDir = path.resolve(pluginDir)
  const resolvedEntry = path.resolve(entryPath)
  if (resolvedEntry !== resolvedDir && !resolvedEntry.startsWith(resolvedDir + path.sep)) {
    throw new Error(`entry path escapes plugin dir: ${entryPath}`)
  }
  if (!fs.existsSync(resolvedEntry)) {
    throw new Error(`entry file does not exist: ${entryPath}`)
  }
  const mod = await import(pathToFileURL(resolvedEntry).href)
  const def = (mod && mod.default !== undefined ? mod.default : mod)
  if (!def || typeof def.activate !== 'function') {
    throw new Error('plugin entry module lacks activate() export')
  }
  if (def.id !== undefined && def.id !== pluginId) {
    throw new Error(`plugin definition id(${def.id}) does not match manifest id(${pluginId})`)
  }
  return def
}

async function handleActivate() {
  let def
  try {
    def = await loadDefinition()
  } catch (error) {
    fatal('load', error instanceof Error ? error.message : String(error))
    return
  }
  try {
    await def.activate(buildContext())
  } catch (error) {
    fatal('activate', error instanceof Error ? error.message : String(error))
    return
  }
  definition = def
  send({ t: 'activated' })
}

async function handleInvoke(message) {
  const { callId, name, args } = message
  const handler = tools.get(name)
  if (typeof handler !== 'function') {
    send({ t: 'result', callId, thrown: `unknown tool: ${String(name).slice(0, 128)}` })
    return
  }
  const ctx = { pluginId }
  ctx.onProgress = (event) => {
    if (cancelled.has(callId) || shuttingDown) return
    if (!event || typeof event !== 'object') return
    const forwarded = { t: 'progress', callId }
    if (typeof event.progress === 'number' && Number.isFinite(event.progress)) forwarded.progress = event.progress
    else return
    if (typeof event.total === 'number' && Number.isFinite(event.total)) forwarded.total = event.total
    if (typeof event.message === 'string') forwarded.message = event.message.slice(0, 1024)
    send(forwarded)
  }
  let result
  try {
    result = await handler(args && typeof args === 'object' && !Array.isArray(args) ? args : {}, ctx)
  } catch (error) {
    if (!cancelled.has(callId) && !shuttingDown) {
      send({ t: 'result', callId, thrown: error instanceof Error ? error.message : String(error) })
    }
    cancelled.delete(callId)
    return
  }
  if (cancelled.has(callId) || shuttingDown) {
    cancelled.delete(callId)
    return
  }
  // 返回值原样跨边界(JSON 序列化),由宿主侧 normalizePluginResult 归一,
  // 与进程内路径保持同一语义。
  send({ t: 'result', callId, hasValue: true, value: result === undefined ? null : result })
  cancelled.delete(callId)
}

async function handleDeactivate() {
  const def = definition
  if (def && typeof def.deactivate === 'function') {
    try {
      await def.deactivate()
      send({ t: 'deactivated', ok: true })
      return
    } catch (error) {
      send({ t: 'deactivated', ok: false, error: error instanceof Error ? error.message : String(error) })
      return
    }
  }
  send({ t: 'deactivated', ok: true })
}

// ---- stdin 行协议 ----
let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let index
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index)
    buffer = buffer.slice(index + 1)
    if (Buffer.byteLength(line, 'utf8') > MAX_MESSAGE_BYTES) {
      stderrDiag('NW_PLUGIN_SANDBOX oversized input line\n')
      process.exit(1)
    }
    if (!line.trim()) continue
    let message
    try {
      message = JSON.parse(line)
    } catch (error) {
      fatal('protocol', `invalid JSON from host: ${error instanceof Error ? error.message : String(error)}`)
      return
    }
    if (!message || typeof message !== 'object' || typeof message.t !== 'string') {
      fatal('protocol', 'host message is not an object')
      return
    }
    if (message.t === 'activate') {
      handleActivate().catch((error) => fatal('activate', error instanceof Error ? error.message : String(error)))
    } else if (message.t === 'invoke') {
      handleInvoke(message).catch((error) => {
        if (!shuttingDown && typeof message.callId === 'string') {
          send({ t: 'result', callId: message.callId, thrown: error instanceof Error ? error.message : String(error) })
        }
      })
    } else if (message.t === 'cancel') {
      if (typeof message.callId === 'string') cancelled.add(message.callId)
    } else if (message.t === 'deactivate') {
      shuttingDown = true
      handleDeactivate().catch(() => send({ t: 'deactivated', ok: false, error: 'deactivate failed' }))
    } else if (message.t === 'shutdown') {
      process.exit(0)
    } else {
      fatal('protocol', `unknown host message type: ${String(message.t).slice(0, 32)}`)
    }
  }
})
process.stdin.on('end', () => {
  // 宿主关闭管道 = 宿主不再说话;沙箱进程不留守
  if (!shuttingDown) process.exit(0)
})
process.stdin.on('close', () => {
  if (!shuttingDown) process.exit(0)
})
process.stdin.resume()

process.on('uncaughtException', (error) => {
  fatal('crash', error instanceof Error ? error.message : String(error))
})
process.on('unhandledRejection', (reason) => {
  fatal('crash', reason instanceof Error ? reason.message : String(reason))
})

send({ t: 'hello', v: PROTOCOL_VERSION, node: process.versions.node })