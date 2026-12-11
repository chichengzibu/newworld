/**
 * New World - Skill / A5ComputerUse
 *
 * Computer Use 技能入口。
 *
 * 【v4.15 现状 —— Windows 单显示器真实执行】
 *   · 截屏可用（ScreenVision.captureOnce）
 *   · 屏幕理解 / OCR 已接视觉模型（v4.14，需配置 nova.vision.*）
 *   · autoExecute=true 时每个动作都会弹出单次系统确认，并绑定当前前台窗口
 *   · 多显示器、敏感系统进程、Alt 组合、窗口切换和超时均失败关闭
 *
 * 生产 Agent 入口使用 computer_use 工具与聊天审批桥；本文件保留为开发演示
 * 和 A5 多步循环。网页操作优先用 browser，整屏理解优先用 screen。
 */

import { LogManager } from '../../core/LogManager'
import { ComputerUseHandler, ComputerUseResult } from '../../computeruse/ComputerUseHandler'
import { EventBus } from '../../runtime/bridge/EventBus'
import { ScreenVision } from '../../computeruse/ScreenVision'
import { approveSingleComputerUseAction } from '../../computeruse/ComputerUseApprovalDialog'
// 静态 import：registerA5Skill() 注册时要拿 SkillRuntime 单例。
// 原先用方法内 require，打包后相对路径失效 → skill 注册不上（静默失败）。
// SkillRuntime 只依赖 LogManager/EventBus/Scheduler/Context/Invocation，
// 不引用 skill/builtin，无循环依赖风险。同类写法见 D1ScreenshotQA。
import { SkillRuntime } from '../../runtime/skill/SkillRuntime'

export const A5_SKILL_NAME = 'a5:computer-use-v1'

export interface A5Input {
  /** 用户自然语言描述(例如 "打开浏览器") */
  instruction: string
  /** 最大步数(默认 5) */
  maxSteps?: number
  /** 是否自动执行(默认 false,需用户在 UI 确认) */
  autoExecute?: boolean
}

/**
 * A5ComputerUse: Computer Use 入口
 */
export async function runA5(input: A5Input): Promise<{ ok: boolean; result?: ComputerUseResult; error?: string }> {
  const log = LogManager.getInstance()
  const handler = ComputerUseHandler.getInstance()
  const vision = ScreenVision.getInstance()

  try {
    log.info(`A5ComputerUse: 启动 (${input.instruction.slice(0, 30)})`)
    if (input.autoExecute) log.warn('A5ComputerUse: autoExecute=true, 每个动作都需要单次系统确认')
    else log.info('A5ComputerUse: autoExecute=false, dry-run 只记录决策')

    // 截屏能力可用，先真实截一帧确认环境（也顺带验证屏幕录制权限）
    const frame = await vision.captureOnce()
    if (!frame) {
      return {
        ok: false,
        error: '截屏失败：没有可用的屏幕源，或系统未授予屏幕录制权限。请在系统设置中允许本应用录制屏幕。',
      }
    }
    void EventBus.getInstance().publish('a5:start', { instruction: input.instruction, frameWidth: frame.width, frameHeight: frame.height })

    const result = await handler.run({
      id: `a5-${Date.now()}`,
      instruction: input.instruction,
      maxSteps: input.maxSteps ?? 5,
      autoExecute: input.autoExecute,
      approval: input.autoExecute ? approveSingleComputerUseAction : undefined,
    })
    void EventBus.getInstance().publish('a5:done', { taskId: result.taskId, stepCount: result.steps.length, hitMaxSteps: result.hitMaxSteps })

    // handler 因能力缺失返回 ok:false 时，如实向上透传，不要吞掉
    if (!result.ok) {
      return { ok: false, error: result.error }
    }
    return { ok: true, result }
  } catch (e) {
    log.error('A5ComputerUse: 失败', e)
    return { ok: false, error: String(e) }
  }
}

export const a5SkillHandler = {
  name: A5_SKILL_NAME,
  description: 'Computer Use（Windows 单显示器演示）：每个桌面动作都需要单次人工确认并绑定前台窗口。操作网页优先用 browser，整屏理解优先用 screen。',
  requiresPermission: true,
  async execute(args: A5Input) {
    return runA5(args)
  },
}

/** W8.2 wire:由 main.ts 调用,把 A5 skill 注册到 SkillRuntime */
export function registerA5Skill(): void {
  SkillRuntime.getInstance().register({
    name: A5_SKILL_NAME,
    description: 'Computer Use v1 最小 demo',
    requiresPermission: true,
    handler: async (args: any) => runA5(args as A5Input),
  })
}
