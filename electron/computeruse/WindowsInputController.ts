import { createHash, randomUUID } from 'node:crypto'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { getBundledResourcePath } from '../core/bundledResource'

export type WindowsInputActionKind =
  | 'click'
  | 'double-click'
  | 'type'
  | 'key-press'
  | 'scroll'
  | 'drag'

export interface WindowsInputAction {
  kind: WindowsInputActionKind
  /** Normalized screen coordinate, 0..999 from left to right. */
  x?: number
  /** Normalized screen coordinate, 0..999 from top to bottom. */
  y?: number
  /** Drag destination, normalized 0..999. */
  toX?: number
  toY?: number
  /** Text for type actions. This value is never written to logs or audit files. */
  text?: string
  /** Key or single-modifier shortcut, for example Enter or Ctrl+A. */
  key?: string
  /** Wheel distance in Windows wheel units. Positive scrolls down. */
  deltaY?: number
}

export interface WindowsForegroundTarget {
  hwnd: string
  pid: number
  processName: string
  title: string
  titleHash: string
  /** True when the focused control is a native (Win32/WinForms) password edit. */
  focusIsPasswordField: boolean
}

export interface WindowsInputPlan {
  planId: string
  action: WindowsInputAction
  target: WindowsForegroundTarget
  screen: { width: number; height: number; monitorCount: 1 }
  createdAt: number
  expiresAt: number
}

export interface WindowsInputExecutionResult {
  ok: boolean
  executed: boolean
  code?: string
  error?: string
  durationMs: number
  targetMayHaveChanged?: boolean
}

interface RunnerResult {
  stdout: string
  stderr: string
  exitCode: number | null
  timedOut: boolean
  aborted: boolean
}

type RunnerInvoker = (
  args: string[],
  input: string,
  signal: AbortSignal | undefined,
  timeoutMs: number,
) => Promise<RunnerResult>

interface ControllerDeps {
  platform?: NodeJS.Platform
  runnerPath?: string
  invokeRunner?: RunnerInvoker
  now?: () => number
}

const MAX_TYPE_CHARS = 400
const MAX_SCROLL_DELTA = 1200
const PLAN_TTL_MS = 30_000
const APPROVAL_GRACE_MS = 10_000
const ACTION_MIN_INTERVAL_MS = 250
const MAX_ACTIONS_PER_MINUTE = 40
const MAX_OUTPUT_BYTES = 16 * 1024
const EXECUTE_TIMEOUT_MS = 15_000

const NAMED_KEYS = new Set([
  'BACKSPACE', 'TAB', 'ENTER', 'RETURN', 'SHIFT', 'CTRL', 'CONTROL',
  'ESCAPE', 'ESC', 'SPACE', 'PAGEUP', 'PGUP', 'PAGEDOWN', 'PGDN',
  'END', 'HOME', 'LEFT', 'UP', 'RIGHT', 'DOWN', 'INSERT', 'DELETE', 'DEL',
  'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12',
])

export class WindowsInputError extends Error {
  readonly code: string
  readonly executed: boolean
  readonly exitCode: number

  constructor(code: string, message: string, exitCode = 120, executed = false) {
    super(message)
    this.name = 'WindowsInputError'
    this.code = code
    this.exitCode = exitCode
    this.executed = executed
  }
}

/**
 * Foreground-bound Windows input with a deliberately small action surface.
 *
 * One helper process is launched per action. The helper verifies the approved
 * foreground window before using SendInput and checks it again afterwards.
 * Multi-monitor input, secure desktop apps, Alt shortcuts and unbounded text
 * are rejected in the first version.
 */
export class WindowsInputController {
  private readonly platform: NodeJS.Platform
  private readonly runnerPath: string
  private readonly invokeRunner: RunnerInvoker
  private readonly now: () => number
  private recentActions: number[] = []
  private actionInFlight = false

  constructor(deps: ControllerDeps = {}) {
    this.platform = deps.platform ?? process.platform
    this.runnerPath = deps.runnerPath ?? getBundledResourcePath('win-input-runner.exe')
    this.invokeRunner = deps.invokeRunner ?? invokeBundledRunner(this.runnerPath)
    this.now = deps.now ?? Date.now
  }

  async prepare(action: WindowsInputAction, signal?: AbortSignal): Promise<WindowsInputPlan> {
    if (this.platform !== 'win32') {
      throw new WindowsInputError(
        'UNSUPPORTED_PLATFORM',
        'Computer Use v1 is currently available only on Windows x64',
        124,
      )
    }
    const normalized = normalizeWindowsInputAction(action)
    const inspected = await this.invokeRunner(['--inspect'], '', signal, 5000)
    const fields = assertRunnerSucceeded(inspected, 'INSPECT_FAILED')
    if (fields.monitors !== '1') {
      throw new WindowsInputError(
        'MULTI_MONITOR_UNSUPPORTED',
        `Computer Use v1 requires exactly one display; found ${fields.monitors || 'unknown'}`,
        123,
      )
    }
    const width = parsePositiveInt(fields.width, 'width')
    const height = parsePositiveInt(fields.height, 'height')
    const pid = parsePositiveInt(fields.pid, 'pid')
    if (!/^\d+$/.test(fields.hwnd ?? '') || fields.hwnd === '0') {
      throw new WindowsInputError('INVALID_RUNNER_OUTPUT', 'helper returned an invalid window handle', 125)
    }
    const processName = decodeBase64Text(fields.process, 'process')
    const title = decodeBase64Text(fields.titleBase64, 'titleBase64')
    const focusIsPasswordField = fields.focusPasswordField === '1'
    if (focusIsPasswordField && (normalized.kind === 'type' || normalized.kind === 'key-press')) {
      // 密码框边界: 原生密码编辑框拒绝输入/按键 (helper 在 execute 前还会再查一次)。
      // 仅覆盖 Win32/WinForms ES_PASSWORD; Chromium/WPF 渲染的密码框不在检测范围。
      throw new WindowsInputError(
        'PASSWORD_FIELD_BLOCKED',
        'the focused control is a native password edit; text and key actions are refused',
        121,
      )
    }
    const createdAt = this.now()
    return {
      planId: randomUUID(),
      action: normalized,
      target: {
        hwnd: fields.hwnd,
        pid,
        processName,
        title,
        titleHash: createHash('sha256').update(title).digest('hex'),
        focusIsPasswordField,
      },
      screen: { width, height, monitorCount: 1 },
      createdAt,
      expiresAt: createdAt + PLAN_TTL_MS,
    }
  }

  async execute(plan: WindowsInputPlan, signal?: AbortSignal, approvedAt = this.now()): Promise<WindowsInputExecutionResult> {
    const startMs = this.now()
    if (this.platform !== 'win32') {
      return failure('UNSUPPORTED_PLATFORM', 'Computer Use v1 is currently available only on Windows x64', startMs)
    }
    if (!plan || !plan.planId || !plan.target || !plan.action || plan.screen?.monitorCount !== 1) {
      return failure('INVALID_APPROVAL_PLAN', 'approval plan is incomplete', startMs)
    }
    if (approvedAt < plan.createdAt || approvedAt - plan.createdAt > PLAN_TTL_MS) {
      return failure('APPROVAL_EXPIRED', 'the approved action plan has expired', startMs)
    }
    if (this.now() - approvedAt > APPROVAL_GRACE_MS) {
      return failure('APPROVAL_STALE', 'the user approval is too old to execute safely', startMs)
    }
    if (signal?.aborted) {
      return failure('ABORTED', 'Computer Use was cancelled before input was sent', startMs)
    }
    if (this.actionInFlight) {
      return failure('ACTION_IN_FLIGHT', 'another desktop input action is still running', startMs)
    }
    const rateError = this.consumeRateBudget()
    if (rateError) return failure(rateError.code, rateError.message, startMs)

    this.actionInFlight = true
    try {
      const request = formatExecuteRequest(plan)
      const result = await this.invokeRunner(['--execute'], request, signal, EXECUTE_TIMEOUT_MS)
      if (result.aborted) {
        return {
          ok: false,
          executed: true,
          code: 'ABORTED_DURING_INPUT',
          error: 'Computer Use was cancelled while the input helper was running; some input may have been delivered',
          durationMs: this.now() - startMs,
          targetMayHaveChanged: true,
        }
      }
      if (result.exitCode === 0 && /^NW_INPUT_OK\b/m.test(result.stdout)) {
        return { ok: true, executed: true, durationMs: this.now() - startMs }
      }
      const parsed = parseRunnerError(result)
      return {
        ok: false,
        executed: parsed.executed,
        code: parsed.code,
        error: parsed.message,
        durationMs: this.now() - startMs,
        ...(parsed.code === 'TARGET_CHANGED_AFTER_ACTION' ? { targetMayHaveChanged: true } : {}),
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (error instanceof WindowsInputError) {
        return {
          ok: false,
          executed: error.executed,
          code: error.code,
          error: message,
          durationMs: this.now() - startMs,
        }
      }
      return failure('INPUT_HELPER_FAILED', message, startMs)
    } finally {
      this.actionInFlight = false
    }
  }

  describePlan(plan: WindowsInputPlan): string {
    const action = describeAction(plan.action)
    const title = sanitizeSingleLine(plan.target.title || '(无标题窗口)', 90)
    const lines = [
      action,
      `目标应用：${plan.target.processName}`,
      `目标窗口：${title}`,
      `屏幕：${plan.screen.width}×${plan.screen.height}（单显示器）`,
      '本次只允许发送这一个动作；窗口切换、超时或敏感系统进程会立即拒绝。',
    ]
    if (plan.target.focusIsPasswordField) {
      lines.push('注意：当前焦点位于原生密码输入框，输入/按键动作将被拒绝；点击与滚动不会向密码框写入内容。')
    }
    return lines.join('\n')
  }

  private consumeRateBudget(): { code: string; message: string } | null {
    const now = this.now()
    this.recentActions = this.recentActions.filter(ts => now - ts < 60_000)
    const last = this.recentActions[this.recentActions.length - 1]
    if (last !== undefined && now - last < ACTION_MIN_INTERVAL_MS) {
      return {
        code: 'ACTION_RATE_LIMITED',
        message: `desktop actions must be at least ${ACTION_MIN_INTERVAL_MS}ms apart`,
      }
    }
    if (this.recentActions.length >= MAX_ACTIONS_PER_MINUTE) {
      return {
        code: 'ACTION_BUDGET_EXCEEDED',
        message: `desktop actions are limited to ${MAX_ACTIONS_PER_MINUTE} per minute`,
      }
    }
    this.recentActions.push(now)
    return null
  }
}

export function normalizeWindowsInputAction(action: WindowsInputAction): WindowsInputAction {
  if (!action || typeof action !== 'object') {
    throw new WindowsInputError('INVALID_ACTION', 'action request is missing', 120)
  }
  switch (action.kind) {
    case 'click':
    case 'double-click':
      return {
        kind: action.kind,
        x: normalizeCoordinate(action.x, 'x'),
        y: normalizeCoordinate(action.y, 'y'),
      }
    case 'scroll': {
      const deltaY = Number(action.deltaY)
      if (!Number.isFinite(deltaY) || deltaY === 0 || Math.abs(deltaY) > MAX_SCROLL_DELTA) {
        throw new WindowsInputError(
          'INVALID_SCROLL',
          `deltaY must be a non-zero integer within ±${MAX_SCROLL_DELTA}`,
          120,
        )
      }
      return {
        kind: action.kind,
        x: normalizeCoordinate(action.x, 'x'),
        y: normalizeCoordinate(action.y, 'y'),
        deltaY: Math.trunc(deltaY),
      }
    }
    case 'drag':
      return {
        kind: action.kind,
        x: normalizeCoordinate(action.x, 'x'),
        y: normalizeCoordinate(action.y, 'y'),
        toX: normalizeCoordinate(action.toX, 'toX'),
        toY: normalizeCoordinate(action.toY, 'toY'),
      }
    case 'type': {
      const text = typeof action.text === 'string' ? action.text : ''
      if (!text || text.length > MAX_TYPE_CHARS) {
        throw new WindowsInputError(
          'INVALID_TEXT',
          `type text must contain 1..${MAX_TYPE_CHARS} characters`,
          120,
        )
      }
      return { kind: action.kind, text }
    }
    case 'key-press': {
      const key = typeof action.key === 'string' ? action.key.trim() : ''
      validateKeySequence(key)
      return { kind: action.kind, key }
    }
    default:
      throw new WindowsInputError('UNSUPPORTED_ACTION', `unsupported action: ${String((action as { kind?: unknown }).kind)}`, 120)
  }
}

function normalizeCoordinate(value: unknown, field: string): number {
  const number = Number(value)
  if (!Number.isFinite(number) || number < 0 || number > 1000) {
    throw new WindowsInputError('INVALID_COORDINATE', `${field} must be within 0..1000`, 120)
  }
  return Math.min(999, Math.round(number))
}

function validateKeySequence(key: string): void {
  if (!key) {
    throw new WindowsInputError('INVALID_KEY', 'key-press requires a key', 120)
  }
  const parts = key.split('+').map(part => part.trim().toUpperCase()).filter(Boolean)
  if (parts.length === 0 || parts.length > 3) {
    throw new WindowsInputError('INVALID_KEY', 'key sequence must contain one key and at most two modifiers', 120)
  }
  let primary = 0
  const seen = new Set<string>()
  for (const part of parts) {
    if (seen.has(part)) {
      throw new WindowsInputError('INVALID_KEY', 'duplicate key in sequence', 120)
    }
    seen.add(part)
    if (part === 'ALT') {
      throw new WindowsInputError('INVALID_KEY', 'Alt combinations are disabled in Computer Use v1', 120)
    }
    const modifier = part === 'CTRL' || part === 'CONTROL' || part === 'SHIFT'
    const letterOrDigit = /^[A-Z0-9]$/.test(part)
    if (!modifier && !letterOrDigit && !NAMED_KEYS.has(part)) {
      throw new WindowsInputError('INVALID_KEY', `unsupported key: ${part}`, 120)
    }
    if (!modifier) primary++
  }
  if (primary !== 1) {
    throw new WindowsInputError('INVALID_KEY', 'key sequence must contain exactly one non-modifier key', 120)
  }
}

function formatExecuteRequest(plan: WindowsInputPlan): string {
  const action = plan.action
  const lines = [
    `action=${action.kind}`,
    `hwnd=${plan.target.hwnd}`,
    `pid=${plan.target.pid}`,
    `titleHash=${plan.target.titleHash}`,
  ]
  if (action.x !== undefined) lines.push(`x=${action.x}`)
  if (action.y !== undefined) lines.push(`y=${action.y}`)
  if (action.toX !== undefined) lines.push(`toX=${action.toX}`)
  if (action.toY !== undefined) lines.push(`toY=${action.toY}`)
  if (action.deltaY !== undefined) lines.push(`deltaY=${action.deltaY}`)
  if (action.key !== undefined) lines.push(`key=${action.key}`)
  if (action.text !== undefined) {
    lines.push(`textBase64=${Buffer.from(action.text, 'utf8').toString('base64')}`)
  }
  return lines.join('\n')
}

function invokeBundledRunner(runnerPath: string): RunnerInvoker {
  return (args, input, signal, timeoutMs) => new Promise<RunnerResult>((resolve) => {
    let child: ChildProcessWithoutNullStreams
    try {
      child = spawn(runnerPath, args, {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch (error) {
      resolve({
        stdout: '',
        stderr: error instanceof Error ? error.message : String(error),
        exitCode: null,
        timedOut: false,
        aborted: false,
      })
      return
    }

    let stdout = ''
    let stderr = ''
    let settled = false
    let timedOut = false
    let aborted = false
    const appendBounded = (current: string, chunk: Buffer): string => {
      if (Buffer.byteLength(current) >= MAX_OUTPUT_BYTES) return current
      const next = current + chunk.toString('utf8')
      return Buffer.byteLength(next) <= MAX_OUTPUT_BYTES
        ? next
        : Buffer.from(next).subarray(0, MAX_OUTPUT_BYTES).toString('utf8')
    }
    const finish = (exitCode: number | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve({ stdout, stderr, exitCode, timedOut, aborted })
    }
    const onAbort = (): void => {
      if (settled) return
      aborted = true
      child.kill()
    }
    const timer = setTimeout(() => {
      if (settled) return
      timedOut = true
      child.kill()
    }, timeoutMs)

    signal?.addEventListener('abort', onAbort, { once: true })
    child.stdout.on('data', (chunk: Buffer) => {
      stdout = appendBounded(stdout, chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = appendBounded(stderr, chunk)
    })
    child.on('error', (error) => {
      stderr = appendBounded(stderr, Buffer.from(error.message, 'utf8'))
      finish(null)
    })
    child.on('close', (code) => finish(code))
    child.stdin.on('error', () => {
      // The helper may close stdin immediately for inspect/probe. The close
      // event remains authoritative, so this is not a second failure path.
    })
    if (input) child.stdin.end(input)
    else child.stdin.end()
  })
}

function assertRunnerSucceeded(result: RunnerResult, fallbackCode: string): Record<string, string> {
  if (result.timedOut) {
    throw new WindowsInputError('INPUT_HELPER_TIMEOUT', 'input helper timed out', 116)
  }
  if (result.aborted) {
    throw new WindowsInputError('ABORTED', 'Computer Use was cancelled', 116)
  }
  if (result.exitCode !== 0) {
    const parsed = parseRunnerError(result)
    throw new WindowsInputError(parsed.code || fallbackCode, parsed.message || result.stderr || fallbackCode, result.exitCode ?? 125)
  }
  const line = result.stdout.split(/\r?\n/).find(item => item.startsWith('NW_INPUT_INSPECT '))
  if (!line) {
    throw new WindowsInputError(fallbackCode, 'input helper returned no inspect result', 125)
  }
  return parseKeyValueLine(line)
}

function parseRunnerError(result: RunnerResult): { code: string; message: string; executed: boolean } {
  if (result.timedOut) {
    return { code: 'INPUT_HELPER_TIMEOUT', message: 'input helper timed out before completion', executed: false }
  }
  const line = result.stdout.split(/\r?\n/).find(item => item.startsWith('NW_INPUT_ERROR '))
  if (line) {
    const fields = parseKeyValueLine(line)
    return {
      code: decodeBase64Text(fields.code, 'code'),
      message: decodeBase64Text(fields.message, 'message'),
      executed: fields.executed === '1',
    }
  }
  return {
    code: 'INPUT_HELPER_FAILED',
    message: result.stderr.trim() || `input helper exited with code ${result.exitCode ?? 'unknown'}`,
    executed: false,
  }
}

function parseKeyValueLine(line: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const token of line.trim().split(/\s+/).slice(1)) {
    const separator = token.indexOf('=')
    if (separator <= 0) continue
    out[token.slice(0, separator)] = token.slice(separator + 1)
  }
  return out
}

function decodeBase64Text(value: string | undefined, field: string): string {
  if (!value) return ''
  try {
    return Buffer.from(value, 'base64').toString('utf8')
  } catch {
    throw new WindowsInputError('INVALID_RUNNER_OUTPUT', `helper returned invalid ${field}`, 125)
  }
}

function parsePositiveInt(value: string | undefined, field: string): number {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new WindowsInputError('INVALID_RUNNER_OUTPUT', `helper returned invalid ${field}`, 125)
  }
  return parsed
}

function describeAction(action: WindowsInputAction): string {
  switch (action.kind) {
    case 'click':
      return `单击屏幕归一化坐标 (${action.x}, ${action.y})`
    case 'double-click':
      return `双击屏幕归一化坐标 (${action.x}, ${action.y})`
    case 'scroll':
      return `在 (${action.x}, ${action.y}) 滚动 ${action.deltaY}`
    case 'drag':
      return `从 (${action.x}, ${action.y}) 拖拽到 (${action.toX}, ${action.toY})`
    case 'type':
      return `输入 ${action.text?.length ?? 0} 个字符（内容不写入审计）`
    case 'key-press':
      return `按下按键 ${action.key}`
  }
}

function sanitizeSingleLine(value: string, max: number): string {
  return value.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}

function failure(code: string, message: string, startMs: number): WindowsInputExecutionResult {
  return {
    ok: false,
    executed: false,
    code,
    error: message,
    durationMs: Date.now() - startMs,
  }
}
