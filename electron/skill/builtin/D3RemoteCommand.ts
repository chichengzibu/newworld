/**
 * New World - Skill / D3RemoteCommand (W7.4)
 *
 * 飞书"帮我查今天日程" → 调 CalendarConnector → 回复飞书。
 *
 * 【v4.8 收敛并行路径】此前这里先调 AgentBrainImpl.think() ——
 * 那是纯 stub（只回一句占位文案），而返回结果除了在 else 分支里
 * 被 JSON.stringify 成调试文本外，**完全没有参与任何判断**
 * （意图识别靠下面的正则）。这个调用既误导（看起来"Agent 决策过"）
 * 又白白构建一次 trace/metrics。已删除。
 */

import { LogManager } from '../../core/LogManager'
import { ChannelRouter } from '../../channel/ChannelRouter'
import { CalendarConnector } from '../../connector/CalendarConnector'
import { EventBus } from '../../runtime/bridge/EventBus'

export const D3_SKILL_NAME = 'd3:remote-command'

export interface D3Input {
  /** 飞书发来的用户消息 */
  userMessage: string
  /** 飞书 userId */
  userId: string
  /** 飞书 channelId */
  channelId: string
}

/**
 * D3RemoteCommand: 飞书一句话远程指令(W7 stub)。
 */
export async function runD3(input: D3Input): Promise<{ ok: boolean; reply?: string; error?: string }> {
  const log = LogManager.getInstance()
  const channelRouter = ChannelRouter.getInstance()
  const calendar = new CalendarConnector()

  try {
    // 1. 意图识别（正则）。真实语义理解需接 LLM，见下方 else 分支的诚实提示。
    let replyText = ''
    if (/日程|schedule|today|今天/i.test(input.userMessage)) {
      const result = await calendar.execute({ verb: 'list_today', args: {} }, { userId: input.userId })
      if (result.ok) {
        const events = result.data as Array<{ title: string; start: string; end: string }>
        replyText = `今日日程:\n${events.map(e => `- ${e.start}-${e.end} ${e.title}`).join('\n')}`
      } else {
        replyText = `查询失败: ${result.error}`
      }
    } else {
      // 【v4.8】此前这里回 "(stub) AgentBrain 决策: {...}" —— 让用户以为
      // 系统理解了他的话并做了判断，实际只是把占位对象打印出来。
      // 现在如实说明能力边界，不再假装。
      replyText =
        '这个指令我暂时处理不了。目前远程指令只支持「查今天日程」（如：「今天有什么安排」）。\n' +
        `你发的是：${input.userMessage.slice(0, 80)}`;
    }

    // 3. 发送回飞书
    const sendResult = await channelRouter.send(input.channelId, { to: input.userId, text: replyText })
    if (!sendResult.ok) {
      log.warn('D3RemoteCommand: 飞书发送失败', sendResult.error)
    }

    void EventBus.getInstance().publish(
      'd3:remote:completed',
      { userId: input.userId, reply: replyText },
      'D3RemoteCommand',
    )
    return { ok: true, reply: replyText }
  } catch (e) {
    log.error('D3RemoteCommand: 失败', e)
    return { ok: false, error: String(e) }
  }
}

export const d3SkillHandler = {
  name: D3_SKILL_NAME,
  description: '飞书一句话远程指令(W7 stub)',
  requiresPermission: false,
  async execute(args: D3Input) {
    return runD3(args)
  },
}