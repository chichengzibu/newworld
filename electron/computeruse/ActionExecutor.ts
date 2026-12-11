import { LogManager } from '../core/LogManager'
import { BrowserWindow } from 'electron'
import { EventBus } from '../runtime/bridge/EventBus'
import { randomUUID } from 'node:crypto'
import type { ToolApprovalGrant } from '../agent/tools/Tool'
import { appendComputerUseAudit } from './ComputerUseAudit'
import {
  WindowsInputController,
  type WindowsInputAction,
  type WindowsInputPlan,
} from './WindowsInputController'

export type ActionKind = 'click' | 'double-click' | 'type' | 'key-press' | 'scroll' | 'drag' | 'screenshot'

export interface ActionRequest {
  kind: ActionKind
  /** click / double-click / drag:目标坐标 */
  x?: number
  y?: number
  /** type:要输入的文本 */
  text?: string
  /** key-press:键名 (e.g. 'Enter', 'Tab', 'Escape', 'F5') */
  key?: string
  /** scroll:滚轮距离(正数向下) */
  deltaY?: number
  /** drag:拖拽终点 */
  toX?: number
  toY?: number
  /** 仅 Electron 模式:目标 window */
  windowId?: number
}

export interface ActionResult {
  ok: boolean
  actionId: string
  kind: ActionKind
  durationMs: number
  executed: boolean
  note?: string
  error?: string
  code?: string
  targetMayHaveChanged?: boolean
}

/**
 * ActionExecutor: 键盘鼠标执行器
 *
 * Two execution paths are intentionally kept separate:
 *   · the legacy app-window path uses webContents.sendInputEvent and remains
 *     dry-run unless explicitly enabled for the dev-only demo;
 *   · the production desktop path requires a ToolGate approval grant, then
 *     invokes the foreground-bound Windows input helper.
 *
 * A caller cannot turn the legacy autoExecute flag into cross-process desktop
 * automation. The desktop path has no global enable switch.
 */
export class ActionExecutor {
  private static instance: ActionExecutor
  private log = LogManager.getInstance()
  private bus = EventBus.getInstance()
  private windowsInput: WindowsInputController | null = null
  /** 用户确认开关:false = 只记录不执行（默认）;true = 真派发输入事件 */
  private autoExecute: boolean = false

  private constructor() {}

  public static getInstance(): ActionExecutor {
    if (!ActionExecutor.instance) ActionExecutor.instance = new ActionExecutor()
    return ActionExecutor.instance
  }

  setAutoExecute(enabled: boolean): void {
    this.autoExecute = enabled
    this.log.warn(`ActionExecutor: autoExecute = ${enabled}`)
  }

  isAutoExecute(): boolean {
    return this.autoExecute
  }

  private getWindowsInput(): WindowsInputController {
    if (!this.windowsInput) {
      this.windowsInput = new WindowsInputController()
    }
    return this.windowsInput
  }

  async prepareDesktopAction(
    action: WindowsInputAction,
    signal?: AbortSignal,
  ): Promise<WindowsInputPlan> {
    const plan = await this.getWindowsInput().prepare(action, signal)
    appendComputerUseAudit({
      phase: 'requested',
      planId: plan.planId,
      kind: plan.action.kind,
      targetProcess: plan.target.processName,
      targetTitleHash: plan.target.titleHash,
      screenWidth: plan.screen.width,
      screenHeight: plan.screen.height,
      ...(plan.action.text !== undefined ? { textLength: plan.action.text.length } : {}),
      ...(plan.action.key !== undefined ? { key: plan.action.key } : {}),
    })
    return plan
  }

  describeDesktopPlan(plan: WindowsInputPlan): string {
    return this.getWindowsInput().describePlan(plan)
  }

  async executeApprovedDesktop(
    plan: WindowsInputPlan,
    grant: ToolApprovalGrant | undefined,
    options: { signal?: AbortSignal } = {},
  ): Promise<ActionResult> {
    const actionId = randomUUID()
    const startMs = Date.now()
    if (!grant || grant.toolName !== 'computer_use') {
      return {
        ok: false,
        actionId,
        kind: plan.action.kind,
        durationMs: 0,
        executed: false,
        code: 'APPROVAL_REQUIRED',
        error: '桌面输入必须经过 ToolGate 的单次人工审批',
      }
    }
    const approvedPlan = grant.context as { plan?: WindowsInputPlan } | undefined
    if (!approvedPlan?.plan || approvedPlan.plan.planId !== plan.planId) {
      return {
        ok: false,
        actionId,
        kind: plan.action.kind,
        durationMs: 0,
        executed: false,
        code: 'APPROVAL_PLAN_MISMATCH',
        error: '审批凭证与待执行动作不一致',
      }
    }

    try {
      appendComputerUseAudit({
        phase: 'approved',
        planId: plan.planId,
        actionId,
        kind: plan.action.kind,
        targetProcess: plan.target.processName,
        targetTitleHash: plan.target.titleHash,
        screenWidth: plan.screen.width,
        screenHeight: plan.screen.height,
        ...(plan.action.text !== undefined ? { textLength: plan.action.text.length } : {}),
        ...(plan.action.key !== undefined ? { key: plan.action.key } : {}),
      })
    } catch (error) {
      return {
        ok: false,
        actionId,
        kind: plan.action.kind,
        durationMs: Date.now() - startMs,
        executed: false,
        code: 'AUDIT_UNAVAILABLE',
        error: `无法写入 Computer Use 审计，已拒绝执行：${(error as Error).message}`,
      }
    }

    void this.bus.publish('action:requested', {
      actionId,
      kind: plan.action.kind,
      planId: plan.planId,
      targetProcess: plan.target.processName,
    })
    const result = await this.getWindowsInput().execute(plan, options.signal, grant.approvedAt)
    try {
      appendComputerUseAudit({
        phase: result.ok ? 'executed' : result.code === 'ABORTED' ? 'cancelled' : 'failed',
        planId: plan.planId,
        actionId,
        kind: plan.action.kind,
        targetProcess: plan.target.processName,
        targetTitleHash: plan.target.titleHash,
        code: result.code,
        error: result.error,
        durationMs: result.durationMs,
        ...(plan.action.text !== undefined ? { textLength: plan.action.text.length } : {}),
        ...(plan.action.key !== undefined ? { key: plan.action.key } : {}),
      })
    } catch (error) {
      return {
        ok: false,
        actionId,
        kind: plan.action.kind,
        durationMs: Date.now() - startMs,
        executed: result.executed,
        code: 'AUDIT_WRITE_FAILED_AFTER_ACTION',
        error: `动作${result.executed ? '可能已发送' : '未发送'}，但结果审计写入失败：${(error as Error).message}`,
        targetMayHaveChanged: result.executed,
      }
    }
    if (result.ok) {
      void this.bus.publish('action:executed', { actionId, planId: plan.planId, kind: plan.action.kind })
    } else {
      void this.bus.publish('action:failed', {
        actionId,
        planId: plan.planId,
        kind: plan.action.kind,
        code: result.code,
        error: result.error,
      })
    }
    return {
      ok: result.ok,
      actionId,
      kind: plan.action.kind,
      durationMs: result.durationMs,
      executed: result.executed,
      ...(result.code ? { code: result.code } : {}),
      ...(result.error ? { error: result.error } : {}),
      ...(result.targetMayHaveChanged ? { targetMayHaveChanged: true } : {}),
    }
  }

  async execute(req: ActionRequest, options: { autoExecute?: boolean } = {}): Promise<ActionResult> {
    const actionId = randomUUID()
    const startMs = Date.now()
    this.log.info(`ActionExecutor: app-window ${req.kind} ${JSON.stringify({
      x: req.x,
      y: req.y,
      textLength: req.text?.length ?? 0,
      key: req.key,
    })}`)

    const autoExecute = options.autoExecute ?? this.autoExecute
    if (!autoExecute) {
      void this.bus.publish('action:requested', { actionId, kind: req.kind, args: req })
      return {
        ok: true,
        actionId,
        kind: req.kind,
        durationMs: Date.now() - startMs,
        executed: false,
        note: '未执行：当前任务处于 dry-run。动作已记录，但没有派发鼠标或键盘事件。',
      }
    }

    try {
      if (req.kind === 'screenshot') {
        return {
          ok: true,
          actionId,
          kind: req.kind,
          durationMs: Date.now() - startMs,
          executed: false,
          note: '截屏由 ScreenVision 采集，ActionExecutor 不重复执行截图动作。',
        }
      }
      const win = req.windowId
        ? BrowserWindow.fromId(req.windowId)
        : BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      if (!win) {
        return { ok: false, actionId, kind: req.kind, durationMs: Date.now() - startMs, executed: false, error: 'no BrowserWindow' }
      }
      const wc = win.webContents
      switch (req.kind) {
        case 'click':
          wc.sendInputEvent({ type: 'mouseMove', x: req.x ?? 0, y: req.y ?? 0 })
          wc.sendInputEvent({ type: 'mouseDown', x: req.x ?? 0, y: req.y ?? 0, button: 'left', clickCount: 1 })
          wc.sendInputEvent({ type: 'mouseUp', x: req.x ?? 0, y: req.y ?? 0, button: 'left', clickCount: 1 })
          break
        case 'double-click':
          wc.sendInputEvent({ type: 'mouseDown', x: req.x ?? 0, y: req.y ?? 0, button: 'left', clickCount: 2 })
          wc.sendInputEvent({ type: 'mouseUp', x: req.x ?? 0, y: req.y ?? 0, button: 'left', clickCount: 2 })
          break
        case 'type':
          if (req.text) {
            for (const ch of req.text) {
              wc.sendInputEvent({ type: 'char', keyCode: ch })
            }
          }
          break
        case 'key-press':
          if (req.key) wc.sendInputEvent({ type: 'keyDown', keyCode: req.key })
          if (req.key) wc.sendInputEvent({ type: 'keyUp', keyCode: req.key })
          break
        case 'scroll':
          wc.sendInputEvent({ type: 'mouseWheel', x: req.x ?? 0, y: req.y ?? 0, deltaX: 0, deltaY: req.deltaY ?? 0 })
          break
        case 'drag':
          wc.sendInputEvent({ type: 'mouseMove', x: req.x ?? 0, y: req.y ?? 0 })
          wc.sendInputEvent({ type: 'mouseDown', x: req.x ?? 0, y: req.y ?? 0, button: 'left' })
          wc.sendInputEvent({ type: 'mouseMove', x: req.toX ?? 0, y: req.toY ?? 0 })
          wc.sendInputEvent({ type: 'mouseUp', x: req.toX ?? 0, y: req.toY ?? 0, button: 'left' })
          break
      }
      void this.bus.publish('action:executed', { actionId, kind: req.kind, args: req })
      return { ok: true, actionId, kind: req.kind, durationMs: Date.now() - startMs, executed: true }
    } catch (e) {
      void this.bus.publish('action:failed', { actionId, kind: req.kind, error: String(e) })
      return { ok: false, actionId, kind: req.kind, durationMs: Date.now() - startMs, executed: false, error: String(e) }
    }
  }
}
