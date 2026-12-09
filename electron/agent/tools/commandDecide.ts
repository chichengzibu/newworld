/**
 * New World - 命令咽喉点 (v3 #3 单点强制 + 四颗审计钉子 + 两段式审计)
 *
 * 单点强制 (v3 #3):
 *   BashTool.execute() 与 OpenClawGateway.runCommand() 都调用 execCommand()。
 *   禁止任何调用点自行复制决策/确认/审计逻辑。入口层只负责派生 contextKind 后调用。
 *
 * contextKind (v3 #4 + 裁决 #4):
 *   必填字段, 由入口派生 (ui / im_inbound / scheduler / headless), 随调用传入 execCommand。
 *   安全红线: contextKind 绝不从 LLM 生成的 tool args 里读 —— LLM 可自我放行 = 安全反转。
 *   脑链路 contextKind 经显式参数贯穿 (think→run→execute(ctx), #005 Step 0), 缺省 headless (fail-safe, 见下)。
 *
 * 四颗审计钉子 (v3 #6 + GLM 预审 #1):
 *   [哨兵 pending]  exec 路径 start 行 exit='pending' 表"未终态"; 消费方禁当 exit=0。
 *   [phase 配对]    exec 记录 = start(phase:'start') + finish(phase:'finish') 同 opId;
 *                   或单行 deny(phase:'deny')。禁止两 start/两 finish/交错。
 *   [孤儿可检测]    有 start 无 finish = 孤儿 (start 写成功但进程崩 / finish 写失败), 可被扫描计数。
 *   [分段失败语义]  start 段写失败 = 命令拒 (硬 fail-closed, execFile 不跑, audit-unavailable);
 *                   finish 段写失败 = 命令结果照常返回 (命令已跑), 只记真 warn + 标孤儿。
 *
 * 升级 b (GLM 裁定): finish 段写失败的 warn 必须是真代码 (console.error), 不是注释。
 *
 * 残留风险 (v3 #8): 单行/两段式审计均可被删改 (文件在 userData, 同用户可写); 根治 = Windows 沙箱 P2。
 * 头注释 (v3 #6): audit 文件内 args 可能含敏感参数 (如 -e 代码 / 路径), 读取者当敏感处理。
 *
 * 注意: 本文件 import electron (BrowserWindow/ipcMain 用于默认确认弹窗)。
 *   纯决策逻辑在 constants.ts, 可独立测试; 本文件的 exec/audit/confirm 由测试文件 mock。
 */
import { runInSandbox } from '../../sandbox/ProcessSandbox'
import * as path from 'node:path'
import * as fs from 'node:fs'
import { BrowserWindow, ipcMain } from 'electron'
import { getHost } from '../../platform/runtime'
import {
  decideCommand,
  contextAllowsConfirm,
  type ContextKind,
} from './constants'
import { ConfigStore } from '../../core/ConfigStore'
import { guardCommandNetwork, type NetworkVerdict } from './CommandNetworkGuard'
import { ProcessLimiter } from '../../sandbox/ProcessLimiter'
import { ApprovalGate } from '../../sandbox/ApprovalGate'
import { WorkspacePolicy } from '../../sandbox/WorkspacePolicy'
import { LogManager } from '../../core/LogManager'
import { isUnboundedExecutionCommand, unboundedExecutionReason } from './ExecutionBoundary'
import {
  executeGitRemoteInMainProcess,
  resolveGitRemoteInvocation,
} from '../../git/GitRemoteExecutor'

const AUDIT_DIR = 'audit'
const AUDIT_FILE = 'openclaw.audit.jsonl'
const CONFIRM_TIMEOUT_MS = 30_000

// ── #005 Step 0 (DEV-014 机制切除): contextKind 模块态三件 (let _ctx / setCommandContext / getCommandContext) 已删除 ──
// 显式贯穿链: 入口 (ChatManager.dispatchToAgent 派生) → think(ctx.contextKind) → run(opts.contextKind) → tool.execute(ctx) → execCommand(contextKind)。
// 缺省面: BashTool 侧 `ctx?.contextKind ?? 'headless'` (fail-safe)。
// 零读者证实 (切除前 grep 实证): 生产面读者面唯一 = BashTool (已改显式); 测试面零读者。
// gateway 轨 (OpenClawGateway.runCommand/executeOperation) 本就参数制 (source 第二参), 不受影响。

// ── 审计路径 ──
function auditFile(): string {
  return path.join(getHost().getPath('userData'), AUDIT_DIR, AUDIT_FILE)
}

// ── 审计 sink (依赖注入, 测试可替换为 fail-closed 探针) ──
export type AuditSink = (entry: Record<string, unknown>) => void
let _sink: AuditSink = (entry) => {
  const file = auditFile()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.appendFileSync(file, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n', 'utf8')
}
/** 测试用: 注入自定义审计 sink (null = 恢复默认) */
export function setAuditSink(sink: AuditSink | null): void {
  _sink = sink ?? ((entry) => {
    const file = auditFile()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n', 'utf8')
  })
}

/** 同步追加一行审计; 写失败则 throw (供 fail-closed 使用)。 */
function auditAppendSync(entry: Record<string, unknown>): void {
  _sink(entry)
}

/** deny/拒绝路径落一行 (fire-and-forget; 写失败不阻塞拒绝, 只记真 warn)。 */
function writeDenyRow(opId: string, baseCmd: string, args: string[], cwd: string, reason: string, kind: ContextKind, humanConfirm: 'true' | 'false' | 'not-required', confirmChannel: string = '-'): void {
  try {
    auditAppendSync({
      opId, baseCmd, args, cwd,
      exit: null, denied: true, denialReason: reason,
      humanConfirm, confirmChannel, contextKind: kind, phase: 'deny',
    })
  } catch (e: any) {
    // 升级 b: 真 warn (不是注释) — 但拒绝已是安全结果, 不改判
    console.error(`[audit] deny-row write failed for opId=${opId} (baseCmd=${baseCmd}): ${e?.message ?? e}`)
  }
}

/** MCP 调用审计窄项 (裁决 #1-MCP-窄项): 复用同一 sink, fail-closed (写失败则 throw, 调用方据此失败)。 */
export function mcpCallAudit(server: string, tool: string, argKeys: string[]): void {
  const opId = `mcp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  // 权限矩阵仍归 W4, 本条仅审计, 不加权限判断
  auditAppendSync({
    opId,
    baseCmd: 'mcp:call',
    args: `${server}/${tool}`,
    cwd: null,
    mcpServer: server, mcpTool: tool, mcpArgKeys: argKeys,
    exit: null, denied: false, denialReason: null,
    humanConfirm: 'not-required', confirmChannel: 'mcp', contextKind: 'headless', phase: 'record',
  })
}

/** MCP server -> client 请求审计。sampling 的资金/权限影响可在此追踪。 */
export function mcpServerRequestAudit(
  server: string,
  method: string,
  outcome: 'allowed' | 'denied' | 'error',
  detail?: string,
): void {
  const opId = `mcp_req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  auditAppendSync({
    opId,
    baseCmd: 'mcp:server-request',
    args: `${server}/${method}`,
    cwd: null,
    mcpServer: server,
    mcpServerMethod: method,
    mcpRequestOutcome: outcome,
    mcpRequestDetail: detail ?? null,
    exit: outcome === 'error' ? 1 : null,
    denied: outcome === 'denied',
    denialReason: outcome === 'denied' ? (detail ?? 'denied') : null,
    humanConfirm: 'not-required',
    confirmChannel: 'mcp-capability-policy',
    contextKind: 'headless',
    phase: 'record',
  })
}

// ── 确认弹窗 (升级 a: 可注入测试 stub) ──
export interface ConfirmRequest {
  opId: string
  command: string
  args: string[]
  cwd?: string
  /**
   * 【M4.9】网络越界提示 —— 命令本身在 AUTO 档，但它要访问白名单外的域名。
   * 渲染层应把这条信息显著展示给用户（不是普通确认，是"数据可能外传"的提醒）。
   */
  networkWarning?: string
  /**
   * 命令本身具备任意代码/网络能力。Windows 上它会进入工作区
   * AppContainer，网络默认关闭；即使没有可提取的 URL，也必须让用户
   * 看到“批准后本次运行可临时开网”的风险。
   */
  executionWarning?: string
  /**
   * 【v4.7】工作区越界提示 —— 命令的**参数**里有工作区外的绝对路径。
   * 与 networkWarning 同理：这是"要动工作区外的文件"的提醒，
   * 渲染层应显著展示具体路径，让用户判断是否继续。
   */
  workspaceWarning?: string
}
export type ConfirmTransport = (req: ConfirmRequest) => Promise<boolean>
let _transport: ConfirmTransport | null = null
/** 测试用: 注入自定义确认传输 (null = 恢复默认浏览器弹窗)。 */
export function setConfirmTransport(t: ConfirmTransport | null): void { _transport = t }

const pending = new Map<string, (ok: boolean) => void>()
let replyHandlerInstalled = false
function ensureReplyHandler(): void {
  if (replyHandlerInstalled) return
  replyHandlerInstalled = true
  ;(ipcMain as any).on('command:confirm-reply', (_e: unknown, payload: { opId: string; ok: boolean }) => {
    const cb = pending.get(payload.opId)
    if (cb) { cb(payload.ok); pending.delete(payload.opId) }
  })
}

function defaultBrowserConfirm(req: ConfirmRequest): Promise<boolean> {
  const BW = BrowserWindow as any
  // 无窗 / 无 getAllWindows (如测试 mock) → 无人在场 → 拒
  if (typeof BW?.getAllWindows !== 'function') return Promise.resolve(false)
  const win = BW.getAllWindows().find((w: any) => !w.isDestroyed?.() && w.isVisible?.() && !w.isMinimized?.())
  if (!win) return Promise.resolve(false)
  ensureReplyHandler()
  return new Promise((resolve) => {
    const timer = setTimeout(() => { pending.delete(req.opId); resolve(false) }, CONFIRM_TIMEOUT_MS)
    pending.set(req.opId, (ok: boolean) => { clearTimeout(timer); resolve(ok) })
    try { win.webContents.send('command:confirm-request', req) } catch { resolve(false) }
  })
}

/**
 * 【v4.7 命令参数路径边界】判断命令 args 里出现的绝对路径是否落在工作区内。
 *
 * 【修的真实缺口】doExecFile 此前只校验 `cwd`，完全不看 args 里的路径。
 * 于是 `cp a.txt D:/outside/`、`mv x ~/Desktop/y`、`rm D:/important/*`
 * 这类命令，cwd 在工作区内 → 一路通过，实际写入/删除了工作区外的文件。
 * 文件工具（Edit/Write）早就被 WorkspacePolicy 拦住，命令这条路是漏的。
 *
 * 【三类命令，三种处置 —— 这是本判定的核心设计】
 *
 * ① 纯读命令（cat/ls/head/tail/wc/grep/tree/date/echo…）
 *    越界一律放行。理由：读日志、看配置、查文档是高频正常操作，
 *    拦了会让人立刻关掉保护。敏感文件（.ssh/.env/.pem）另有 secrets guard 兜底。
 *
 * ② 文件写入命令（cp/mv/rm/mkdir/touch/tee/sed -i…）
 *    越界 → 直接 deny。这类命令的意图就是"动这个路径"，没什么可商量的。
 *
 * ③ 通用执行器（node/python/bash/sh/powershell/npm…）
 *    参数里的绝对路径无法静态判断用途（`node -e "...writeFileSync(p)"`
 *    路径藏在代码字符串里）。此时**不能静默放行**，也**不该硬拒**
 *    （会把正常构建脚本全废掉）→ 返回 escalate，由调用方升级为人工确认。
 *
 * 这正是 Codex 的 workspace-write + on-request 语义：沙箱内直接做，越界先问。
 */
const FILE_WRITE_COMMANDS = new Set([
  'cp', 'copy', 'mv', 'move', 'rm', 'del', 'erase', 'rmdir', 'mkdir', 'md',
  'touch', 'tee', 'ln', 'link', 'chmod', 'chown', 'attrib', 'icacls',
  'rename', 'ren', 'truncate', 'dd', 'tar', 'zip', 'unzip', '7z', 'rar',
])

/** 通用执行器：参数里的路径用途无法静态判定，需升级人工确认 */
const INTERPRETER_COMMANDS = new Set([
  'node', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'deno',
  'python', 'python3', 'pip', 'pip3',
  'bash', 'sh', 'zsh', 'fish', 'cmd', 'powershell', 'pwsh',
  'env', 'git',
])

export type ArgsBoundaryVerdict =
  | { kind: 'ok' }
  | { kind: 'deny'; path: string; reason: string }
  | { kind: 'escalate'; paths: string[]; reason: string }

/**
 * 从 args 里粗筛"看起来像绝对路径"的项。
 *
 * 只认绝对路径：相对路径由 cwd 约束（cwd 已在 doExecFile 校验过），
 * 这里再解析相对路径会误判（`cat notes/a.txt` 不该被拦）。
 */
function extractAbsolutePaths(args: readonly string[]): string[] {
  const out: string[] = []
  for (const raw of args) {
    if (typeof raw !== 'string' || raw.length === 0) continue
    // Windows 盘符 / UNC / POSIX 绝对路径
    if (/^[a-zA-Z]:[\\/]/.test(raw) || /^\\\\/.test(raw) || raw.startsWith('/')) {
      // 去掉尾部通配符，path.resolve 才能正确处理
      out.push(raw.replace(/[*?]+$/, ''))
    }
  }
  return out
}

/** 命令的写入语义分类 */
function classifyCommand(cmd: string, args: readonly string[]): 'read' | 'file-write' | 'interpreter' {
  const base = String(cmd ?? '').toLowerCase().replace(/\.exe$/i, '')
  if (base === 'sed') {
    const inPlace = args.some((a) => /^-i/.test(String(a)) || /--in-place/.test(String(a)))
    return inPlace ? 'file-write' : 'read'
  }
  if (FILE_WRITE_COMMANDS.has(base)) return 'file-write'
  if (INTERPRETER_COMMANDS.has(base)) return 'interpreter'
  return 'read'
}

/**
 * 判定命令参数里的绝对路径是否越界。
 */
export function checkArgsWorkspaceBoundary(
  cmd: string, args: readonly string[],
): ArgsBoundaryVerdict {
  const absPaths = extractAbsolutePaths(args)
  if (absPaths.length === 0) return { kind: 'ok' }

  const cls = classifyCommand(cmd, args)
  if (cls === 'read') return { kind: 'ok' } // 读任意位置：放行

  let policy: WorkspacePolicy
  try {
    policy = WorkspacePolicy.getInstance()
  } catch {
    return { kind: 'ok' } // 策略不可用时不误拦
  }

  const outside: string[] = []
  for (const p of absPaths) {
    let inside: boolean
    try {
      inside = policy.isInside(p)
    } catch {
      // 判定异常 → 按越界处理（fail-safe）
      inside = false
    }
    if (!inside) outside.push(p)
  }
  if (outside.length === 0) return { kind: 'ok' }

  if (cls === 'file-write') {
    return {
      kind: 'deny',
      path: outside[0],
      reason: `命令要写入/删除工作区外的路径: ${outside[0]}`,
    }
  }
  // interpreter：升级给人判断，不静默放行也不硬拒
  return {
    kind: 'escalate',
    paths: outside,
    reason: `命令参数包含工作区外的路径，需你确认: ${outside.join(', ')}`,
  }
}

// ── sandbox (v3 #9 保留; 原 BashTool/Gateway 共享逻辑) ──
/**
 * 判断 cwd 是否落在允许执行的目录内。
 *
 * 【M4.9 修两处真实缺陷 + 统一工作区边界】
 *
 * ⓪ 边界真源是 WorkspacePolicy（内置 4 根 + 用户配置目录）；下方内联逻辑是
 *    策略模块不可用时的兼容回落，两条路径口径一致。
 *
 * ① **目录不同源**：旧实现只认 `userData/sandbox` 与 `userData/workspace`（单数），
 *    但 `WorkspaceManager` 实际把工作区建在 `userData/sandboxes`（**复数**）。
 *    后果：D2-Prime 脚手架生成的项目、以及沙箱模板落盘的文件，
 *    在它们自己的目录里**一条命令都执行不了** —— 前缀匹配不上，直接 deny。
 *    修法：两个单复数目录都认。
 *
 * ② **realpath 失败即拒绝，过严**：旧实现整个函数包在 try/catch 里，
 *    `realpathSync` 对不存在的目录会抛错 → 直接 false。
 *    但调用方常在命令执行前才 mkdir，cwd 可能刚被创建还没同步到磁盘视图，
 *    或落在网络盘/挂载点上。结果是**合法目录被误拒**。
 *    修法：realpath 失败时降级为 path.resolve 的词法路径比较，
 *    同时保留「父目录 realpath」的二级校验以防 symlink 逃逸。
 */
function isCwdInSandbox(resolvedCwd: string): boolean {
  // 【统一工作区边界】用户配置的工作目录也必须能作为命令 cwd，
  // 否则文件工具认它、命令工具却拒它 —— 这正是"两套口径"的老问题。
  // WorkspacePolicy 已内置同样的 4 个历史根 + realpath 逻辑，这里先查它。
  try {
    if (WorkspacePolicy.getInstance().isInside(resolvedCwd)) return true
  } catch {
    /* 策略模块不可用 → 回落到原有内置根逻辑 */
  }
  const userData = getHost().getPath('userData')
  const roots = ['sandbox', 'sandboxes', 'workspace', 'workspaces'].map((d) => path.join(userData, d))

  // 优先用 realpath 比较（防 symlink 逃逸）；realpath 不可用时降级词法比较
  const resolveSafe = (p: string): string => {
    try {
      return fs.realpathSync(p)
    } catch {
      try {
        // 目录还不存在：realpath 父目录再拼回尾段，仍能挡住 symlink 逃逸
        const parent = path.dirname(p)
        if (parent !== p) return path.join(fs.realpathSync(parent), path.basename(p))
      } catch {
        /* 父目录也取不到，走词法 */
      }
      return path.resolve(p)
    }
  }

  const real = resolveSafe(resolvedCwd)
  const normReal = real.replace(/[\\/]+$/, '').toLowerCase()

  for (const root of roots) {
    const normRoot = resolveSafe(root).replace(/[\\/]+$/, '').toLowerCase()
    if (normReal === normRoot) return true
    if (normReal.startsWith(normRoot + path.sep.toLowerCase())) return true
    if (normReal.startsWith(normRoot + '/')) return true
  }
  return false
}

// ── #005 D6 (可信目录联动, 触达面×授权级别解耦) ───────────────────────────
//
// 诚实条款:
//   ① 可信目录即「信任授予」—— 配置方须谨慎, **勿添加主目录/祖先目录** (如 C:\Users\, ~/)
//   ② cwd 比较使用 realpath + 父目录兜底, trusted 目录内指向外部的 symlink 不会放行。
//   ③ args 相对路径穿越仍需具体的命令策略与审批兜底; trusted 扩的是 **cwd 触达面**。
//
// 解耦钉子 (本设计核心):
//   可信目录只扩 **cwd 可触达面** (触达面层); **不**改授权级别 (AUTO/CONFIRM/其余 名单逻辑零改)。
//   D6-4 硬断言: trusted 内确认级命令 (e.g. git) + headless ctx → denial 含 "仅 ui 放行"
//   (授权级别拒), **不是** "cwd 必须在..." (触达面拒)。
//
// 实现: 与 sandbox 同文件 (commandDecide.ts), 同词法归一 (path.resolve + win32 大小写折叠);
// 与 isCwdInSandbox 的唯一区别是 "trusted 列表" 来源 (ConfigStore 键, 测试探针可替换)。
/** ConfigStore 键 (裁决 #4: 复用 ConfigStore, 不新加文件) */
const TRUSTED_DIRS_KEY = 'agent.trusted-dirs'

/** #005 D6 (裁决 #2 + #4): 读可信目录名单 (ConfigStore 键 → string[]; 缺键=[]) */
export function configGetTrustedDirs(): string[] {
  try {
    const v = ConfigStore.getInstance().get(TRUSTED_DIRS_KEY)
    return Array.isArray(v) ? (v as string[]).map(s => (typeof s === 'string' ? s : String(s))) : []
  } catch {
    return []
  }
}

/** #005 D6 测试探针 (同 setAuditSink / setConfirmTransport 模式): 替换 trusted 目录列表 */
let _testTrustedDirs: string[] | null = null
export function setTrustedDirsForTest(dirs: string[] | null): void { _testTrustedDirs = dirs }

/** 供测试断言的当前 trusted 目录 (测试探针优先; 否则 ConfigStore) */
export function getTrustedDirsForTest(): string[] {
  return _testTrustedDirs !== null ? _testTrustedDirs : configGetTrustedDirs()
}

/**
 * #005 D6: 判断 resolvedCwd 是否落在可信目录内 (或可信目录自身)。
 * - 物理路径归一: realpath 优先、父目录 realpath 兜底、最后词法降级
 * - 非绝对路径的可信目录条目不参与比较，避免其随进程 CWD 漂移
 * - 默认 [] / 全空 → 恒 false (与 sandbox 行为对齐, D6-1 零回归)
 */
export function isCwdInTrustedDir(resolvedCwd: string): boolean {
  if (!resolvedCwd) return false
  const dirs = getTrustedDirsForTest()
  if (dirs.length === 0) return false

  const resolveSafe = (p: string): string => {
    try {
      return fs.realpathSync(p)
    } catch {
      try {
        const parent = path.dirname(p)
        if (parent !== p) return path.join(fs.realpathSync(parent), path.basename(p))
      } catch {
        /* 父目录也取不到，走词法 */
      }
      return path.resolve(p)
    }
  }
  const norm = (p: string) => {
    const r = resolveSafe(p).replace(/[\\/]+$/, '').toLowerCase()
    return r + path.sep.toLowerCase()
  }

  const target = norm(resolvedCwd)
  for (const d of dirs) {
    if (typeof d !== 'string' || d.length === 0) continue
    if (!path.isAbsolute(d)) continue
    const dNorm = norm(d)
    if (target === dNorm.slice(0, -1) || target.startsWith(dNorm)) return true
  }
  return false
}

export interface CommandExecArgs {
  command: string
  args?: string[]
  cwd?: string
  timeoutMs?: number
  /** contextKind (v3 #4 + 裁决 #4): 必填, 由入口派生, 绝不从 LLM args 读 */
  contextKind: ContextKind
  /** 【M3-C】中止信号 —— 用户点「停止」时整棵进程树被杀 */
  signal?: AbortSignal
}

export interface CommandExecResult {
  ok: boolean
  opId: string
  stdout: string
  stderr: string
  exitCode: number | null
  denied: boolean
  denialReason?: string
  humanConfirm: 'true' | 'false' | 'not-required'
}

function newOpId(): string {
  return `cmd_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

/**
 * 咽喉点 (v3 #3 + 四钉子): 决策 → 确认(仅 ui) → 审计(两段式) → execFile。
 * 顺序: decideCommand → [deny:deny行+拒] → [confirm:非ui拒/ui弹窗] → sandbox/metachar/nullbyte → [start fail-closed] → execFile → [finish warn]
 */
export async function execCommand(args: CommandExecArgs): Promise<CommandExecResult> {
  const opId = newOpId()
  const baseCmdRaw = String(args.command ?? '').trim()
  const cmdArgs = (Array.isArray(args.args) ? args.args : []).map(String)
  const ctx = args.contextKind
  const timeoutMs = Math.min(Math.max(Number(args.timeoutMs ?? 30000) || 30000, 1000), 60000)

  if (!baseCmdRaw) {
    writeDenyRow(opId, '', cmdArgs, '', 'command 必填', ctx, 'not-required')
    return { ok: false, opId, stdout: '', stderr: '', exitCode: null, denied: true, denialReason: 'command 必填', humanConfirm: 'not-required' }
  }

  // v3 #9: metachar 防护保留 (baseCmd 必须干净)
  if (/[\s;&|`$<>(){}\\]/.test(baseCmdRaw.toLowerCase())) {
    writeDenyRow(opId, baseCmdRaw, cmdArgs, args.cwd ?? '', 'command 含非法字符 (metachar)', ctx, 'not-required')
    return { ok: false, opId, stdout: '', stderr: '', exitCode: null, denied: true, denialReason: 'command 含非法字符 (metachar)', humanConfirm: 'not-required' }
  }

  const d = decideCommand(baseCmdRaw, cmdArgs)
  const norm = d.normalizedCmd

  // 【M4.9 Codex 式第一道闸门：沙箱档位预判】
  // read-only 档位下，写操作与命令执行直接拒绝（不需要问人，因为用户明确选了只读）
  const tierVerdict = ApprovalGate.getInstance().precheckByTier(baseCmdRaw, cmdArgs)
  if (tierVerdict?.kind === 'block') {
    writeDenyRow(opId, norm, cmdArgs, args.cwd ?? '', tierVerdict.reason, ctx, 'not-required', 'sandbox-tier')
    return { ok: false, opId, stdout: '', stderr: '', exitCode: null, denied: true, denialReason: tierVerdict.reason, humanConfirm: 'not-required' }
  }

  // DENY
  if (d.kind === 'deny') {
    writeDenyRow(opId, norm, cmdArgs, args.cwd ?? '', d.reason ?? 'denied', ctx, 'not-required')
    return { ok: false, opId, stdout: '', stderr: '', exitCode: null, denied: true, denialReason: d.reason ?? 'denied', humanConfirm: 'not-required' }
  }

  // CONFIRM (仅 ui 放行; 其余上下文拒)
  if (d.kind === 'confirm') {
    const networkBoundary = guardCommandNetwork(baseCmdRaw, cmdArgs)
    if (networkBoundary.kind === 'blocked' && !contextAllowsConfirm(ctx)) {
      const reason = `网络访问被拦截（context=${ctx} 无人在场，不能批准）：${networkBoundary.reason}`
      writeDenyRow(opId, norm, cmdArgs, args.cwd ?? '', reason, ctx, 'false', 'network-blocked-no-ui')
      return { ok: false, opId, stdout: '', stderr: '', exitCode: null, denied: true, denialReason: reason, humanConfirm: 'false' }
    }

    const executionWarning = isUnboundedExecutionCommand(baseCmdRaw)
      ? unboundedExecutionReason(baseCmdRaw)
      : undefined

    if (!contextAllowsConfirm(ctx)) {
      const reason = `context=${ctx} 不允许 confirm 级命令 (仅 ui 放行)`
      writeDenyRow(opId, norm, cmdArgs, args.cwd ?? '', reason, ctx, 'false', 'rejected-by-context')
      return { ok: false, opId, stdout: '', stderr: '', exitCode: null, denied: true, denialReason: reason, humanConfirm: 'false' }
    }

    /**
     * 【M4.9 Codex 式第二道闸门：自动审查子代理】
     *
     * 直接弹窗会带来「审批疲劳」—— 用户点几次同意后就无脑点，
     * 审批反而变成走过场。这里先用轻量模型判一次：
     *   · 低风险 → 自动放行，不打断
     *   · 高风险 / 判断不了 → 照常弹窗
     * 硬禁区（删库/格式化/提权/外传）在模型之前就被拦掉，永不自动放行。
     */
    const reviewed = await ApprovalGate.getInstance().autoReview(baseCmdRaw, cmdArgs, args.cwd)
    if (reviewed.kind === 'block') {
      writeDenyRow(opId, norm, cmdArgs, args.cwd ?? '', reviewed.reason, ctx, 'not-required', 'auto-review-deny')
      return { ok: false, opId, stdout: '', stderr: '', exitCode: null, denied: true, denialReason: reviewed.reason, humanConfirm: 'not-required' }
    }
    if (reviewed.kind === 'auto-allow') {
      /**
       * 【v4.7】自动放行前必须过参数边界 —— 否则"自动审查"会把
       * `node -e "...writeFileSync('D:/outside/x')"` 这种越界命令静默放过去。
       * 越界时不自动放行，落到下面的人工确认。
       */
      const boundary = checkArgsWorkspaceBoundary(baseCmdRaw, cmdArgs)
      if (boundary.kind !== 'ok' || networkBoundary.kind === 'blocked' || executionWarning) {
        LogManager.getInstance().info(
          `[ApprovalGate] 自动审查原拟放行，但存在执行边界风险 → 转人工 opId=${opId}`,
        )
        // 不 return，继续走下面的确认弹窗
      } else {
        // 注意：不在这里写审计行 —— doExecFile 内部会写 start 行，
        // 这里再写会产生同一 opId 两条 start，违反「phase 配对」不变量。
        // 自动放行的可回溯性由日志承载（用户可在应用日志里查到）。
        LogManager.getInstance().info(
          `[ApprovalGate] 自动放行 opId=${opId} cmd=${norm}: ${reviewed.reason}`,
        )
        return doExecFile(opId, baseCmdRaw, norm, cmdArgs, args.cwd, timeoutMs, ctx, 'not-required', args.signal)
      }
    }

    const confirmBoundary = checkArgsWorkspaceBoundary(baseCmdRaw, cmdArgs)
    const approved = await (_transport ?? defaultBrowserConfirm)({
      opId, command: baseCmdRaw, args: cmdArgs, cwd: args.cwd,
      ...(executionWarning ? { executionWarning } : {}),
      ...(networkBoundary.kind === 'blocked'
        ? { networkWarning: `${networkBoundary.reason}；该命令可能访问白名单外网络` }
        : {}),
      ...(confirmBoundary.kind !== 'ok' ? { workspaceWarning: confirmBoundary.reason } : {}),
    })
    if (!approved) {
      const reason = '用户拒绝或 30s 超时 (confirm 未通过)'
      writeDenyRow(opId, norm, cmdArgs, args.cwd ?? '', reason, ctx, 'false', 'ui-reject/timeout')
      return { ok: false, opId, stdout: '', stderr: '', exitCode: null, denied: true, denialReason: reason, humanConfirm: 'false' }
    }
    return doExecFile(opId, baseCmdRaw, norm, cmdArgs, args.cwd, timeoutMs, ctx, 'true', args.signal)
  }

  // AUTO
  // 【M4.9 第二层·网络出口管控】
  // 即使命令本身被判为 AUTO，也要看它要访问哪些域名。
  // 白名单外 → 不直接拒绝，而是**升级为需确认**（Codex 式「越界就问你」）：
  // 用户点一下就能用，不点就拦。这样既挡住数据外传，又不把正常命令一刀切。
  const netVerdict = guardCommandNetwork(baseCmdRaw, cmdArgs)
  if (netVerdict.kind === 'blocked') {
    const ok = await handleNetworkEscalation(opId, norm, cmdArgs, args.cwd, ctx, netVerdict, args.signal)
    return ok
  }

  /**
   * 【v4.7】AUTO 命令的参数越界：升级为人工确认（而非静默执行）。
   * AUTO 多为只读命令（本判定对其 `kind === 'ok'`，不会走到这里）；
   * 真正会命中的是"只读名单里但参数含工作区外路径"的边界情况，
   * 以及未来新增的 AUTO 命令。稳妥起见仍走一次升级判定。
   */
  const autoBoundary = checkArgsWorkspaceBoundary(baseCmdRaw, cmdArgs)
  if (autoBoundary.kind !== 'ok') {
    if (!contextAllowsConfirm(ctx)) {
      const reason = `${autoBoundary.reason}（context=${ctx} 无人在场，不能批准）`
      writeDenyRow(opId, norm, cmdArgs, args.cwd ?? '', reason, ctx, 'not-required', 'workspace-boundary-no-ui')
      return { ok: false, opId, stdout: '', stderr: '', exitCode: null, denied: true, denialReason: reason, humanConfirm: 'not-required' }
    }
    const approved = await (_transport ?? defaultBrowserConfirm)({
      opId, command: baseCmdRaw, args: cmdArgs, cwd: args.cwd, workspaceWarning: autoBoundary.reason,
    })
    if (!approved) {
      const reason = '用户拒绝或 30s 超时（参数越界未获批准）'
      writeDenyRow(opId, norm, cmdArgs, args.cwd ?? '', reason, ctx, 'false', 'workspace-boundary-rejected')
      return { ok: false, opId, stdout: '', stderr: '', exitCode: null, denied: true, denialReason: reason, humanConfirm: 'false' }
    }
    return doExecFile(opId, baseCmdRaw, norm, cmdArgs, args.cwd, timeoutMs, ctx, 'true', args.signal)
  }

  return doExecFile(opId, baseCmdRaw, norm, cmdArgs, args.cwd, timeoutMs, ctx, 'not-required', args.signal)
}

/**
 * 网络白名单外的命令 → 升级为确认。
 *
 * 三种结局：
 *   · ui 上下文 + 用户批准 → 照常执行
 *   · ui 上下文 + 用户拒绝/超时 → 拒绝，审计写明「网络越界未批准」
 *   · 非 ui 上下文（IM / 定时任务 / headless）→ 直接拒绝（无人在场，不能替用户拍板）
 */
async function handleNetworkEscalation(
  opId: string,
  norm: string,
  cmdArgs: string[],
  cwdIn: string | undefined,
  ctx: ContextKind,
  verdict: Extract<NetworkVerdict, { kind: 'blocked' }>,
  signal?: AbortSignal,
): Promise<CommandExecResult> {
  const reason = verdict.reason
  const targetList = verdict.targets.map((t) => t.host).join(', ') || '(未识别到具体域名)'

  if (!contextAllowsConfirm(ctx)) {
    const full = `网络访问被拦截（context=${ctx} 无人在场，不能批准）：${reason}`
    writeDenyRow(opId, norm, cmdArgs, cwdIn ?? '', full, ctx, 'false', 'network-blocked-no-ui')
    return { ok: false, opId, stdout: '', stderr: '', exitCode: null, denied: true, denialReason: full, humanConfirm: 'false' }
  }

  const approved = await (_transport ?? defaultBrowserConfirm)({
    opId,
    command: norm,
    args: cmdArgs,
    cwd: cwdIn,
    ...(isUnboundedExecutionCommand(norm) ? { executionWarning: unboundedExecutionReason(norm) } : {}),
    networkWarning: `该命令将访问白名单外的网络目标：${targetList}`,
  })

  if (!approved) {
    const full = `用户拒绝或超时（网络越界未获批准）：${reason}`
    writeDenyRow(opId, norm, cmdArgs, cwdIn ?? '', full, ctx, 'false', 'network-escalation-rejected')
    return { ok: false, opId, stdout: '', stderr: '', exitCode: null, denied: true, denialReason: full, humanConfirm: 'false' }
  }

  return doExecFile(opId, norm, norm, cmdArgs, cwdIn, 30000, ctx, 'true', signal)
}

/** exec 路径 (auto 通过 / confirm ui 批准): v3 #9 防护 → 两段式审计 (fail-closed) → execFile */
async function doExecFile(
  opId: string, baseCmdRaw: string, norm: string, cmdArgs: string[],
  cwdIn: string | undefined, timeoutMs: number, ctx: ContextKind, humanConfirm: 'true' | 'false' | 'not-required',
  signal?: AbortSignal,
): Promise<CommandExecResult> {
  const confirmChannel = humanConfirm === 'true' ? 'ui' : '-'

  // v3 #9: args null-byte 防护保留
  for (let i = 0; i < cmdArgs.length; i++) {
    if (typeof cmdArgs[i] !== 'string' || cmdArgs[i].includes('\0')) {
      const reason = `args[${i}] 非法 (null byte / 非字符串)`
      writeDenyRow(opId, norm, cmdArgs, cwdIn ?? '', reason, ctx, humanConfirm)
      return { ok: false, opId, stdout: '', stderr: '', exitCode: null, denied: true, denialReason: reason, humanConfirm }
    }
  }

  // v3 #9: sandbox cwd 防护保留 + #005 D6 扩: sandbox ∪ trusted dirs (触达面只扩, 授权级别零改)
  let resolvedCwd: string
  if (cwdIn) {
    resolvedCwd = path.resolve(cwdIn)
    if (!isCwdInSandbox(resolvedCwd) && !isCwdInTrustedDir(resolvedCwd)) {
      const reason = `cwd 必须在 sandbox/workspace/可信目录内, 实际: ${resolvedCwd}`
      writeDenyRow(opId, norm, cmdArgs, resolvedCwd, reason, ctx, humanConfirm)
      return { ok: false, opId, stdout: '', stderr: '', exitCode: null, denied: true, denialReason: reason, humanConfirm }
    }
  } else {
    const sandboxRoot = path.join(getHost().getPath('userData'), 'sandbox')
    fs.mkdirSync(sandboxRoot, { recursive: true })
    resolvedCwd = sandboxRoot
  }

  /**
   * 【v4.7 命令参数路径边界】
   * cwd 合法不代表命令操作的路径合法：`cp a.txt D:/outside/` 的 cwd 在工作区内，
   * 实际写入却在外。这里对命令参数里的绝对路径做边界判定：
   *   · 文件写入命令越界 → deny
   *   · 通用执行器（node/python/bash…）越界 → 升级人工确认（此处已在确认后，
   *     故按"已获批准"处理；未获批准的场景在 execCommand 的 AUTO 分支就被挡下）
   * 放在审计 start 行之前 —— 越界的命令不应进入执行阶段。
   */
  const argsBoundary = checkArgsWorkspaceBoundary(baseCmdRaw, cmdArgs)
  if (argsBoundary.kind === 'deny') {
    writeDenyRow(opId, norm, cmdArgs, resolvedCwd, argsBoundary.reason, ctx, humanConfirm, 'workspace-boundary')
    return { ok: false, opId, stdout: '', stderr: '', exitCode: null, denied: true, denialReason: argsBoundary.reason, humanConfirm }
  }
  if (argsBoundary.kind === 'escalate' && humanConfirm !== 'true') {
    // 走到这里说明是 AUTO 路径（未经人工批准）却要动工作区外 —— 不允许静默放行。
    const reason = argsBoundary.reason
    writeDenyRow(opId, norm, cmdArgs, resolvedCwd, reason, ctx, humanConfirm, 'workspace-boundary-escalate')
    return { ok: false, opId, stdout: '', stderr: '', exitCode: null, denied: true, denialReason: reason, humanConfirm }
  }

  // Defence in depth: a future AUTO or auto-review path must not execute an
  // unbounded interpreter without an explicit UI confirmation. The check lives
  // at the execution choke point, not only in the menu/confirmation layer.
  if (isUnboundedExecutionCommand(baseCmdRaw) && humanConfirm !== 'true') {
    const reason = unboundedExecutionReason(baseCmdRaw)
    writeDenyRow(opId, norm, cmdArgs, resolvedCwd, reason, ctx, humanConfirm, 'unbounded-execution')
    return { ok: false, opId, stdout: '', stderr: '', exitCode: null, denied: true, denialReason: reason, humanConfirm }
  }

  /**
   * Authenticated HTTPS clone/fetch/pull/push and `git remote prune` execute in
   * the trusted main process.
   * Windows AppContainer cannot use a loopback credential broker even with its
   * network capability enabled. The executor enforces the public HTTPS
   * transport, repository scope, fast-forward-only pull, bounded branch push
   * and workspace containment; every other Git command stays in the local
   * AppContainer.
   */
  let remoteGitInvocation: ReturnType<typeof resolveGitRemoteInvocation> = null
  if (path.basename(baseCmdRaw).toLowerCase().replace(/\.exe$/i, '') === 'git') {
    try {
      remoteGitInvocation = resolveGitRemoteInvocation(resolvedCwd, cmdArgs)
    } catch (error) {
      const reason = `git remote invocation invalid: ${
        error instanceof Error ? error.message : String(error)
      }`
      writeDenyRow(
        opId,
        norm,
        cmdArgs,
        resolvedCwd,
        reason,
        ctx,
        humanConfirm,
        'git-remote-invocation',
      )
      return {
        ok: false,
        opId,
        stdout: '',
        stderr: '',
        exitCode: null,
        denied: true,
        denialReason: reason,
        humanConfirm,
      }
    }
  }

  // 钉子[分段失败① + 哨兵 + phase 配对]: start 行 execFile 前同步写, 写失败即拒 (硬 fail-closed)
  try {
    auditAppendSync({
      opId, baseCmd: norm, args: cmdArgs, cwd: resolvedCwd,
      exit: 'pending', denied: false, denialReason: null,
      humanConfirm, confirmChannel, contextKind: ctx, phase: 'start',
    })
  } catch (e: any) {
    return { ok: false, opId, stdout: '', stderr: '', exitCode: null, denied: true, denialReason: `audit-unavailable: ${e?.message ?? e}`, humanConfirm }
  }

  /**
   * 【M4.9 第三层·并发闸】
   * 同时执行的命令数上限（默认 3）。超限直接拒绝而不是排队 ——
   * 排队会让用户看到"点了没反应"，比明确拒绝更糟。
   */
  const limiter = ProcessLimiter.getInstance()
  const lease = limiter.acquire()
  if (!lease.ok) {
    const reason = lease.reason
    writeDenyRow(opId, norm, cmdArgs, resolvedCwd, reason, ctx, humanConfirm)
    return { ok: false, opId, stdout: '', stderr: '', exitCode: null, denied: true, denialReason: reason, humanConfirm }
  }

  /**
   * 【M3-C】执行走 ProcessSandbox(进程隔离),不再用 execFile。
   *
   * 【为什么换】execFile 超时/中止时只杀**直接子进程** —— 它起的孙进程
   * 会变成孤儿继续跑(实测:父进程被杀后 `node -e setTimeout(...)` 仍在运行)。
   * 对一个能在用户机器上跑命令的助手,这是实打实的资源泄漏。
   * ProcessSandbox 按平台分支杀整棵树:
   *   POSIX → 进程组(负 pid);Windows → taskkill /T /F
   *
   * 【口径不变】
   *   - 数组传参、不走 shell(v3 #9)
   *   - 最小环境,不继承 parent 敏感 env
   *   - 两段式审计:start 行 exec 前同步写,写失败即拒(硬 fail-closed)
   *   - finish 写失败**不改判命令结果**,只标孤儿 + 真 console.error
   */
  const startedAt = Date.now()
  let result: Awaited<ReturnType<typeof runInSandbox>>
  try {
    if (remoteGitInvocation) {
      const remoteResult = await executeGitRemoteInMainProcess({
        cwd: resolvedCwd,
        args: cmdArgs,
        timeoutMs,
        ...(signal ? { signal } : {}),
      })
      result = {
        ok: remoteResult.ok,
        stdout: remoteResult.stdout,
        stderr: remoteResult.stderr,
        exitCode: remoteResult.exitCode,
        killed: remoteResult.timedOut,
        ...(remoteResult.timedOut
          ? { killReason: signal?.aborted ? 'aborted' as const : 'timeout' as const }
          : {}),
        durationMs: Date.now() - startedAt,
        isolation: 'none',
      }
    } else {
      result = await runInSandbox(baseCmdRaw, cmdArgs, {
        cwd: resolvedCwd,
        timeoutMs,
        env: {
          PATH: process.env.PATH ?? '',
          SYSTEMROOT: process.env.SYSTEMROOT ?? '',
          USERPROFILE: process.env.USERPROFILE ?? '',
        },
        maxBuffer: 1024 * 1024,
        /**
         * Windows commands now enter an AppContainer in addition to the Job Object.
         * The workspace is the only writable location. Network is withheld by
         * default; an explicit human confirmation is the only path that adds the
         * internetClient capability.
         */
        ...(process.platform === 'win32'
          ? {
              isolation: 'windows-appcontainer' as const,
              appContainerNetwork: humanConfirm === 'true',
            }
          : {}),
        // 【网络归因】把这次执行的出网请求归到本 opId 上，与审计流的 start/finish 行同键，
        // 这样审计里能直接回答"这条 curl 是哪个命令起的"。
        // 归因未启用时 beginOp 返回 {}，env 不变化 —— 零影响。
        attributionOpId: opId,
        // 【M3-C】中止信号 —— 用户点「停止」时整棵进程树被杀
        ...(signal ? { signal } : {}),
      })
    }
  } finally {
    // 【M4.9】无论成功失败都释放并发配额，否则配额会被泄漏吃光
    lease.release()
  }

  // 钉子[phase 配对 + 分段失败② + 升级 b 真 warn]: finish 写失败不改判命令结果
  try {
    auditAppendSync({
      opId, baseCmd: norm,
      exit: result.exitCode ?? (result.killed ? -1 : -1),
      phase: 'finish', contextKind: ctx,
      ...(result.killed ? { execError: `killed:${result.killReason}` } : {}),
    })
  } catch (finErr: any) {
    console.error(`[audit] finish-row write failed for opId=${opId} (baseCmd=${norm}): ${finErr?.message ?? finErr}. This opId is now ORPHAN (start has no finish). Command result NOT affected.`)
  }

  if (result.ok) {
    return { ok: true, opId, stdout: result.stdout, stderr: result.stderr, exitCode: 0, denied: false, humanConfirm }
  }
  return {
    ok: false, opId,
    stdout: result.stdout, stderr: result.stderr,
    exitCode: result.exitCode ?? (result.killed ? -1 : -1), denied: false,
    denialReason: result.killed ? `killed:${result.killReason}` : `exit=${result.exitCode}`,
    humanConfirm,
  }
}
