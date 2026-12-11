import type { ToolMetadata } from '../AgentTypes'
import { ActionExecutor } from '../../computeruse/ActionExecutor'
import type {
  WindowsInputAction,
  WindowsInputPlan,
} from '../../computeruse/WindowsInputController'
import type {
  PiPiTool,
  RuntimeToolContext,
  ToolExecResult,
  ToolPermissionPreparation,
} from './Tool'

export const ComputerUseToolMetadata: ToolMetadata = {
  name: 'computer_use',
  description:
    '对当前前台桌面窗口执行一个鼠标或键盘动作。仅支持 Windows 单显示器、前台窗口绑定和逐次人工确认。' +
    '坐标使用 0..999 的屏幕相对值。可执行 click、double-click、type、key-press、scroll、drag。' +
    '不能操作密码框、安全桌面、登录界面或敏感凭据应用；不能猜密码。' +
    '网页优先使用 browser，整屏理解优先使用 screen。每次调用只执行一个动作，执行后必须重新观察屏幕。',
  parametersJson: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['click', 'double-click', 'type', 'key-press', 'scroll', 'drag'],
        description: '要执行的单个桌面动作',
      },
      x: {
        type: 'number',
        minimum: 0,
        maximum: 1000,
        description: '屏幕相对横坐标，0 为最左，1000 为最右',
      },
      y: {
        type: 'number',
        minimum: 0,
        maximum: 1000,
        description: '屏幕相对纵坐标，0 为最上，1000 为最下',
      },
      toX: {
        type: 'number',
        minimum: 0,
        maximum: 1000,
        description: '拖拽终点横坐标',
      },
      toY: {
        type: 'number',
        minimum: 0,
        maximum: 1000,
        description: '拖拽终点纵坐标',
      },
      text: {
        type: 'string',
        maxLength: 400,
        description: 'type 动作要输入的文字；不得包含密码、令牌或私钥',
      },
      key: {
        type: 'string',
        maxLength: 40,
        description: 'key-press 的按键，例如 Enter、Tab、Escape、Ctrl+A；Alt 组合在 v1 中禁用',
      },
      deltaY: {
        type: 'number',
        minimum: -1200,
        maximum: 1200,
        description: 'scroll 的滚轮距离，正数向下',
      },
    },
    required: ['action'],
    additionalProperties: false,
  },
  requiresPermission: true,
  sideEffect: true,
  domain: 'desktop',
}

export class ComputerUseTool implements PiPiTool {
  metadata = ComputerUseToolMetadata
  private executor = ActionExecutor.getInstance()

  async preparePermission(
    args: Record<string, unknown>,
    ctx?: RuntimeToolContext,
  ): Promise<ToolPermissionPreparation> {
    const action = actionFromToolArgs(args)
    const plan = await this.executor.prepareDesktopAction(action, ctx?.signal)
    return {
      prompt: this.executor.describeDesktopPlan(plan),
      approvalContext: { plan },
    }
  }

  async execute(
    _args: Record<string, unknown>,
    ctx?: RuntimeToolContext,
  ): Promise<ToolExecResult> {
    const approved = ctx?.approvalGrant?.context as { plan?: WindowsInputPlan } | undefined
    const plan = approved?.plan
    if (!plan) {
      return {
        ok: false,
        result: '',
        error: 'computer_use 缺少与本次前台窗口绑定的单次审批凭证，已拒绝执行',
      }
    }
    const result = await this.executor.executeApprovedDesktop(plan, ctx?.approvalGrant, {
      signal: ctx?.signal,
    })
    if (!result.ok) {
      return {
        ok: false,
        result: '',
        error: `computer_use 失败${result.code ? ` [${result.code}]` : ''}：${result.error ?? '未知错误'}` +
          (result.targetMayHaveChanged ? '。前台窗口可能已变化，请重新截图确认。' : ''),
      }
    }
    return {
      ok: true,
      result: [
        `已在 ${plan.target.processName} 执行 ${plan.action.kind}`,
        `动作耗时 ${result.durationMs}ms`,
        '已写入 Computer Use 审计；请重新观察屏幕后再决定下一步。',
      ].join('\n'),
    }
  }
}

function actionFromToolArgs(args: Record<string, unknown>): WindowsInputAction {
  const action = typeof args.action === 'string' ? args.action : ''
  switch (action) {
    case 'click':
    case 'double-click':
      return { kind: action, x: numberArg(args.x), y: numberArg(args.y) }
    case 'scroll':
      return {
        kind: action,
        x: numberArg(args.x),
        y: numberArg(args.y),
        deltaY: numberArg(args.deltaY),
      }
    case 'drag':
      return {
        kind: action,
        x: numberArg(args.x),
        y: numberArg(args.y),
        toX: numberArg(args.toX),
        toY: numberArg(args.toY),
      }
    case 'type':
      return { kind: action, text: typeof args.text === 'string' ? args.text : '' }
    case 'key-press':
      return { kind: action, key: typeof args.key === 'string' ? args.key : '' }
    default:
      throw new Error(`unsupported computer_use action: ${action || '(missing)'}`)
  }
}

function numberArg(value: unknown): number {
  return typeof value === 'number' ? value : Number.NaN
}
