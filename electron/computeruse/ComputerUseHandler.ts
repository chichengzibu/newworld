import { LogManager } from '../core/LogManager'
import { EventBus } from '../runtime/bridge/EventBus'
import { ScreenVision } from './ScreenVision'
import { ActionExecutor, ActionRequest, ActionResult } from './ActionExecutor'
import type { WindowsInputAction, WindowsInputPlan } from './WindowsInputController'
import { LlmClient } from '../llm/LlmClient'
import { randomUUID } from 'node:crypto'
import type { ToolApprovalGrant } from '../agent/tools/Tool'

export interface ComputerUseTask {
  id: string
  /** 用户自然语言描述(例如 "打开浏览器") */
  instruction: string
  /** 最大步骤数(防无限循环) */
  maxSteps?: number
  /** 自动执行模式 */
  autoExecute?: boolean
  /**
   * Required for real desktop execution. Called once per single action after
   * the foreground window and display have been inspected.
   */
  approval?: (plan: WindowsInputPlan, description: string) => Promise<boolean>
}

export interface ComputerUseStep {
  stepIndex: number
  ts: number
  /** 屏幕理解结果 */
  understanding: string
  /** AgentBrain 决策 */
  decision: { action: string; payload: unknown }
  /** ActionExecutor 执行结果 */
  actionResult: ActionResult
  durationMs: number
}

export interface ComputerUseResult {
  ok: boolean
  taskId: string
  steps: ComputerUseStep[]
  finalOutput?: string
  totalDurationMs: number
  /** 是否达到 maxSteps 上限 */
  hitMaxSteps: boolean
  /** dry-run 只记录决策，不派发鼠标或键盘事件 */
  dryRun: boolean
  /** 实际由 ActionExecutor 派发的动作数 */
  executedActions: number
  error?: string
}

/**
 * ComputerUseHandler: Computer Use 统一处理入口
 * 循环:截屏 → 屏幕理解 → LLM 决策 → ActionExecutor 执行 → 观察结果
 *
 * 【v4.8 收敛并行路径】此前中间一步走 AgentBrainImpl.think() ——
 * 那是纯 stub（只回一句占位文案，不产生任何决策），其结果随即被
 * refineDecisionWithLlm 覆盖，唯一作用是给 prompt 填 previous_decision。
 * 现在直接去掉这一步：首轮无 previous，之后用上一轮真实决策作为上下文。
 */
export class ComputerUseHandler {
  private static instance: ComputerUseHandler
  private log = LogManager.getInstance()
  private bus = EventBus.getInstance()
  private vision = ScreenVision.getInstance()
  private executor = ActionExecutor.getInstance()

  private constructor() {}

  public static getInstance(): ComputerUseHandler {
    if (!ComputerUseHandler.instance) ComputerUseHandler.instance = new ComputerUseHandler()
    return ComputerUseHandler.instance
  }

  async run(task: ComputerUseTask): Promise<ComputerUseResult> {
    const taskId = task.id ?? randomUUID()
    const maxSteps = Math.max(1, Math.min(20, task.maxSteps ?? 5))
    const dryRun = task.autoExecute !== true
    const startMs = Date.now()
    const steps: ComputerUseStep[] = []

    this.log.info(`ComputerUseHandler: 启动 task ${taskId} (${task.instruction.slice(0, 40)})`)
    void this.bus.publish('computeruse:task:start', { taskId, instruction: task.instruction })

    // 【v4.14】能力前置校验：屏幕理解已接视觉模型，但仍需实测可用性。
    //
    // 这里真截一帧 + 真调视觉模型探测（不是查开关）：视觉模型没配 / 配置错 /
    // 屏幕权限被拒 都会让 available=false，此时明确拒绝并说明原因，绝不
    // 拿占位文案拼进 prompt 让模型"瞎猜后返回 ok:true"。
    try {
      const probe = await this.vision.captureAndAnalyze({ ocr: false, understand: true })
      if (!probe.understanding?.available) {
        const reason = probe.understanding?.unavailableReason ?? '屏幕理解能力不可用'
        this.log.warn(`ComputerUseHandler: 能力不可用，任务中止 — ${reason}`)
        void this.bus.publish('computeruse:task:end', { taskId, stepCount: 0, ok: false, reason })
        return {
          ok: false,
          taskId,
          steps: [],
          totalDurationMs: Date.now() - startMs,
          hitMaxSteps: false,
          dryRun,
          executedActions: 0,
          error:
            `Computer Use 暂不可用：${reason}。` +
            '请先确认：①系统已授予屏幕录制权限；②已配置支持图片输入的视觉模型' +
            '（设置 → 模型管理 → 视觉模型）。' +
            '操作网页请优先用 browser 工具（应用内浏览器，无需屏幕权限）。',
        }
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      void this.bus.publish('computeruse:task:end', { taskId, stepCount: 0, ok: false, reason: msg })
      return {
        ok: false,
        taskId,
        steps: [],
        totalDurationMs: Date.now() - startMs,
        hitMaxSteps: false,
        dryRun,
        executedActions: 0,
        error: `Computer Use 无法启动：${msg}。请确认系统已授予屏幕录制权限。`,
      }
    }

    for (let i = 0; i < maxSteps; i++) {
      const stepStartMs = Date.now()
      try {
        const analysis = await this.vision.captureAndAnalyze({ ocr: true, understand: true })
        const understanding = analysis.understanding?.description ?? '(no description)'

        // 【v4.8】不再经过 AgentBrainImpl stub。上一轮的真实决策作为上下文，
        // 首轮为空（模型从零判断）。
        const previous = i > 0 ? steps[steps.length - 1]?.decision ?? null : null
        const decision = await this.refineDecisionWithLlm(
          taskId, i + 1, task.instruction, understanding, previous, this.log,
        )

        const actionReq = this.decisionToAction(decision.action, decision.payload as any)
        let actionResult: ActionResult
        if (actionReq) {
          if (dryRun) {
            actionResult = await this.executor.execute(actionReq, { autoExecute: false })
          } else {
            if (!task.approval) {
              return {
                ok: false,
                taskId,
                steps,
                totalDurationMs: Date.now() - startMs,
                hitMaxSteps: false,
                dryRun,
                executedActions: steps.filter(item => item.actionResult.executed).length,
                error: 'Computer Use 真实执行缺少逐次人工审批回调，已拒绝发送桌面输入',
              }
            }
            const desktopAction = this.toWindowsInputAction(actionReq)
            if (!desktopAction) {
              return {
                ok: false,
                taskId,
                steps,
                totalDurationMs: Date.now() - startMs,
                hitMaxSteps: false,
                dryRun,
                executedActions: steps.filter(item => item.actionResult.executed).length,
                error: `动作 ${actionReq.kind} 不支持真实跨进程执行`,
              }
            }
            const plan = await this.executor.prepareDesktopAction(desktopAction)
            const approved = await task.approval(plan, this.executor.describeDesktopPlan(plan))
            if (!approved) {
              actionResult = {
                ok: false,
                actionId: plan.planId,
                kind: actionReq.kind,
                durationMs: 0,
                executed: false,
                code: 'USER_DENIED',
                error: '用户拒绝本次桌面动作',
              }
            } else {
              const grant: ToolApprovalGrant = {
                toolName: 'computer_use',
                approvedAt: Date.now(),
                context: { plan },
              }
              actionResult = await this.executor.executeApprovedDesktop(plan, grant)
            }
          }
        } else {
          actionResult = { ok: true, actionId: 'noop-' + i, kind: 'screenshot' as any, durationMs: 0, executed: false, note: 'no action' }
        }

        const step: ComputerUseStep = {
          stepIndex: i,
          ts: Date.now(),
          understanding,
          decision: { action: decision.action, payload: decision.payload },
          actionResult,
          durationMs: Date.now() - stepStartMs,
        }
        steps.push(step)

        if (!actionResult.ok) {
          const error = actionResult.error ?? `动作 ${actionResult.kind} 执行失败`
          void this.bus.publish('computeruse:task:end', { taskId, stepCount: steps.length, ok: false, reason: error })
          return {
            ok: false,
            taskId,
            steps,
            totalDurationMs: Date.now() - startMs,
            hitMaxSteps: false,
            dryRun,
            executedActions: steps.filter(item => item.actionResult.executed).length,
            error,
          }
        }

        if (decision.action === 'reply' || decision.action === 'stop') {
          this.log.info(`ComputerUseHandler: 任务 ${taskId} 终止于 step ${i + 1} (action=${decision.action})`)
          break
        }
      } catch (e) {
        this.log.error(`ComputerUseHandler: step ${i + 1} 失败`, e)
        return {
          ok: false,
          taskId,
          steps,
          totalDurationMs: Date.now() - startMs,
          hitMaxSteps: i + 1 >= maxSteps,
          dryRun,
          executedActions: steps.filter(item => item.actionResult.executed).length,
          error: String(e),
        }
      }
    }

    const executedActions = steps.filter(item => item.actionResult.executed).length
    void this.bus.publish('computeruse:task:end', {
      taskId,
      stepCount: steps.length,
      ok: true,
      dryRun,
      executedActions,
    })
    return {
      ok: true,
      taskId,
      steps,
      finalOutput: steps[steps.length - 1]?.understanding,
      totalDurationMs: Date.now() - startMs,
      hitMaxSteps: steps.length >= maxSteps,
      dryRun,
      executedActions,
    }
  }

  /** 把 AgentBrain decision 翻译成 ActionRequest */
  private decisionToAction(action: string, payload: any): ActionRequest | null {
    if (!payload) return null
    if (action === 'click' || action === 'double-click' || action === 'type' || action === 'key-press' || action === 'scroll' || action === 'drag') {
      return { kind: action, ...(payload as any) } as ActionRequest
    }
    if (action === 'call') {
      const args = (payload as any).args ?? {}
      return { kind: args.kind ?? 'screenshot', ...args } as ActionRequest
    }
    return null
  }

  private toWindowsInputAction(req: ActionRequest): WindowsInputAction | null {
    switch (req.kind) {
      case 'click':
      case 'double-click':
        return { kind: req.kind, x: req.x, y: req.y }
      case 'type':
        return { kind: 'type', text: req.text }
      case 'key-press':
        return { kind: 'key-press', key: req.key }
      case 'scroll':
        return { kind: 'scroll', x: req.x, y: req.y, deltaY: req.deltaY }
      case 'drag':
        return { kind: 'drag', x: req.x, y: req.y, toX: req.toX, toY: req.toY }
      default:
        return null
    }
  }

  /**
   * W14:用 LLM 强化 AgentBrain 返回的 decision。
   * 若 LLM 可用且返回合法 JSON,则用 LLM 决策替换;否则 fallback 到 rawDecision。
   * 接受的动作:click / double-click / type / key-press / scroll / drag / screenshot / reply / stop
   */
  private async refineDecisionWithLlm(
    taskId: string,
    stepNum: number,
    instruction: string,
    understanding: string,
    previous: { action: string; payload: unknown } | null,
    log: LogManager,
  ): Promise<{ action: string; payload: unknown }> {
    const llm = LlmClient.getInstance()
    const systemPrompt = [
      '你是 Computer Use 任务规划助手,根据用户指令 + 当前屏幕理解,选择下一步动作。',
      '合法 action 值:click, double-click, type, key-press, scroll, drag, screenshot, reply, stop。',
      'payload 字段根据 action 调整:',
      '- click/double-click: {x, y, button?}',
      '- type: {text}',
      '- key-press: {key}',
      '- scroll: {x, y, deltaY}',
      '- drag: {x, y, toX, toY}',
      '- screenshot/reply/stop: {}',
      '坐标必须使用 0..1000 的屏幕相对值。每次只输出一个动作；不要猜密码、令牌或私钥。',
      '只输出 JSON,不要 markdown 代码块,不要其他文字。',
    ].join('')
    const userPrompt = [
      `task_id=${taskId}, step=${stepNum}`,
      `instruction: ${instruction}`,
      `screen: ${understanding}`,
      previous
        ? `previous_decision: action=${previous.action}, payload=${JSON.stringify(previous.payload ?? {}).slice(0, 200)}`
        : 'previous_decision: (none — this is the first step)',
      '请给出下一步决策(action + payload)。',
    ].join('\n')

    try {
      const res = await llm.complete(userPrompt, { system: systemPrompt, maxTokens: 256, temperature: 0.3 })
      if (!res.ok || !res.content.trim()) {
        log.debug(`A5: LLM refine skipped (reason=${res.error ?? 'empty'}), no decision`)
        throw new Error(`LLM 未返回可用决策：${res.error ?? 'empty response'}`)
      }
      const parsed = this.parseLlmDecision(res.content)
      if (parsed) {
        log.info(`A5: LLM refined decision action=${parsed.action} (${res.model}, ${res.durationMs}ms)`)
        return parsed
      }
      log.debug(`A5: LLM output not parseable, abort step`)
      throw new Error('LLM 返回的 Computer Use 决策无法解析')
    } catch (e) {
      log.warn('A5: LLM refine failed', e)
      throw e instanceof Error ? e : new Error(String(e))
    }
  }

  /** 解析 LLM 返回的 JSON 决策;若返回 markdown 代码块包裹,尝试 strip ``` ``` */
  private parseLlmDecision(raw: string): { action: string; payload: unknown } | null {
    let s = raw.trim()
    if (s.startsWith('```')) {
      s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '')
    }
    const m = s.match(/\{[\s\S]*\}/)
    if (!m) return null
    try {
      const obj = JSON.parse(m[0])
      if (!obj || typeof obj.action !== 'string') return null
      const validActions = ['click', 'double-click', 'type', 'key-press', 'scroll', 'drag', 'screenshot', 'reply', 'stop']
      if (!validActions.includes(obj.action)) return null
      return { action: obj.action, payload: obj.payload ?? {} }
    } catch {
      return null
    }
  }
}
