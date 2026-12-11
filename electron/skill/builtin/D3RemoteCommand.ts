/**
 * New World - Skill / D3RemoteCommand (W7.4)
 *
 * 飞书"帮我查今天日程" → 调 CalendarConnector → 回复飞书；
 * "看看收件箱/有什么邮件" → 调 EmailConnector(list_inbox) → 回复飞书（inc-40）；
 * "看看云盘/网盘里有什么" → 调 WebDavConnector(list_files) → 回复飞书（inc-46）；
 * "看看 GitHub 仓库" → 调 GitHubConnector(list_repos) → 回复飞书（inc-50）。
 * "看看 GitHub 的 PR" → 调 GitHubConnector(list_pulls) → 回复飞书（inc-55）。
 * "明天有空吗" → 调 CalendarConnector(find_free_slot) → 回复飞书（inc-52）。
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
import { EmailConnector } from '../../connector/EmailConnector'
import { WebDavConnector } from '../../connector/WebDavConnector'
import { GitHubConnector } from '../../connector/GitHubConnector'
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

export interface D3Result {
  ok: boolean
  reply?: string
  error?: string
  queryOk: boolean
  delivered: boolean
}

/** 邮件日期（ISO 或原文）→ 本地 M-D HH:mm；解析失败如实回原文 */
function formatMailDate(raw: string): string {
  const d = new Date(raw)
  if (Number.isNaN(d.getTime())) return raw
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/**
 * D3RemoteCommand: 飞书一句话远程指令(W7 stub)。
 */
export async function runD3(input: D3Input): Promise<D3Result> {
  const log = LogManager.getInstance()
  const channelRouter = ChannelRouter.getInstance()
  const calendar = new CalendarConnector()
  const email = new EmailConnector()
  const webdav = new WebDavConnector()
  const github = new GitHubConnector()

  try {
    // 1. 意图识别（正则）。真实语义理解需接 LLM，见下方 else 分支的诚实提示。
    let replyText = ''
    let queryOk = false
    let processingError: string | undefined
    // 邮件意图在前：「今天有什么邮件」含「今天」，应走邮件而非日程
    if (/邮件|收件箱|\binbox\b|\bemail\b|\bmail\b/i.test(input.userMessage)) {
      const result = await email.execute({ verb: 'list_inbox', args: {} }, { userId: input.userId })
      if (result.ok) {
        const data = result.data as { mailbox: string; messages: Array<{ uid: string; subject: string; from: string; date: string }> }
        queryOk = true
        replyText = data.messages.length === 0
          ? '收件箱暂无邮件。'
          : `收件箱最近 ${data.messages.length} 封邮件:\n${data.messages.map(m => `- ${m.from}: ${m.subject} (${formatMailDate(m.date)})`).join('\n')}`
      } else {
        processingError = result.error ?? '邮件查询失败'
        replyText = `查询失败: ${result.error}`
      }
    } else if (/有空|空档|空闲|空余|\bfree\b/i.test(input.userMessage)) {
      // inc-52: 闲忙意图先于日程列举 ——「今天有空吗」要的是空档，不是今日日程
      const now = new Date()
      let dayOffset = 0
      if (/后天/.test(input.userMessage)) dayOffset = 2
      else if (/明天/.test(input.userMessage)) dayOffset = 1
      const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset)
      const nextDay = new Date(day.getTime() + 86400_000)
      const pad = (n: number): string => String(n).padStart(2, '0')
      const iso = day.getFullYear() + '-' + pad(day.getMonth() + 1) + '-' + pad(day.getDate())
      const nextIso = nextDay.getFullYear() + '-' + pad(nextDay.getMonth() + 1) + '-' + pad(nextDay.getDate())
      const result = await calendar.execute(
        { verb: 'find_free_slot', args: { start: iso, end: nextIso, durationMinutes: 30, workStart: '09:00', workEnd: '18:00' } },
        { userId: input.userId },
      )
      if (result.ok) {
        const data = result.data as { slots: Array<{ start: string; end: string }> }
        queryOk = true
        const dayLabel = dayOffset === 0 ? '今天' : dayOffset === 1 ? '明天' : '后天'
        replyText = data.slots.length === 0
          ? dayLabel + ' 09:00-18:00 没有 ≥30 分钟的空档。'
          : dayLabel + ' 09:00-18:00 的空档（≥30 分钟）：' + data.slots.map((sl) => sl.start + '-' + sl.end).join('、')
      } else {
        processingError = result.error ?? '闲忙查询失败'
        replyText = `查询失败: ${result.error}`
      }
    } else if (/日程|schedule|today|今天/i.test(input.userMessage)) {
      const result = await calendar.execute({ verb: 'list_today', args: {} }, { userId: input.userId })
      if (result.ok) {
        const events = result.data as Array<{ title: string; start: string; end: string }>
        queryOk = true
        replyText = events.length === 0
          ? '今日暂无日程。'
          : `今日日程:\n${events.map(e => `- ${e.start}-${e.end} ${e.title}`).join('\n')}`
      } else {
        processingError = result.error ?? '日历查询失败'
        replyText = `查询失败: ${result.error}`
      }
    } else if (/云盘|网盘|\bwebdav\b/i.test(input.userMessage)) {
      const result = await webdav.execute({ verb: 'list_files', args: {} }, { userId: input.userId })
      if (result.ok) {
        const data = result.data as { folder: string; count: number; truncated: boolean; entries: Array<{ name: string; isCollection: boolean }> }
        queryOk = true
        if (data.entries.length === 0) {
          replyText = '云盘目录为空。'
        } else {
          const scope = data.truncated ? `共 ${data.count} 项（仅显示前 ${data.entries.length} 项）` : `共 ${data.count} 项`
          replyText = `云盘目录「${data.folder || '根目录'}」${scope}:\n${data.entries.map(e => `- ${e.isCollection ? '[夹]' : '[文]'} ${e.name}`).join('\n')}`
        }
      } else {
        processingError = result.error ?? '云盘查询失败'
        replyText = `查询失败: ${result.error}`
      }
    } else if (/github/i.test(input.userMessage) && /(PR|pull|合并请求)/i.test(input.userMessage)) {
      const result = await github.execute({ verb: 'list_pulls', args: {} }, { userId: input.userId })
      if (result.ok) {
        const data = result.data as { count: number; hasMore: boolean; pulls: Array<{ number: number; title: string; state: string; merged: boolean; draft: boolean; author?: string; comments: number }> }
        queryOk = true
        if (data.pulls.length === 0) {
          replyText = 'GitHub PR 列表为空。'
        } else {
          const scope = data.hasMore ? `本页 ${data.pulls.length} 个 PR（还有更多）` : `共 ${data.pulls.length} 个 PR`
          replyText = `GitHub PR（${scope}）:\n${data.pulls.map(p => `- #${p.number} ${p.title}（${p.merged ? '已合并' : p.draft ? '草稿' : p.state}${p.author ? '，' + p.author : ''}，${p.comments} 评论）`).join('\n')}`
        }
      } else {
        processingError = result.error ?? 'GitHub PR 查询失败'
        replyText = `查询失败: ${result.error}`
      }
    } else if (/github/i.test(input.userMessage)) {
      const result = await github.execute({ verb: 'list_repos', args: {} }, { userId: input.userId })
      if (result.ok) {
        const data = result.data as { count: number; hasMore: boolean; repos: Array<{ fullName: string; stars: number; isPrivate: boolean; description?: string }> }
        queryOk = true
        if (data.repos.length === 0) {
          replyText = 'GitHub 仓库列表为空。'
        } else {
          const scope = data.hasMore ? `本页 ${data.repos.length} 个仓库（还有更多）` : `共 ${data.repos.length} 个仓库`
          replyText = `GitHub 仓库（${scope}）:\n${data.repos.map(r => `- ${r.fullName}${r.isPrivate ? '（私有）' : ''} ★${r.stars}${r.description ? ' —— ' + r.description : ''}`).join('\n')}`
        }
      } else {
        processingError = result.error ?? 'GitHub 查询失败'
        replyText = `查询失败: ${result.error}`
      }
    } else {
      // 【v4.8】此前这里回 "(stub) AgentBrain 决策: {...}" —— 让用户以为
      // 系统理解了他的话并做了判断，实际只是把占位对象打印出来。
      // 现在如实说明能力边界，不再假装。
      replyText =
        '这个指令我暂时处理不了。目前远程指令只支持「查今天日程」「查最近邮件」「看云盘目录」「查 GitHub 仓库/PR」与「查明天空档」（如：「今天有什么安排」「看看收件箱」「云盘里有什么」「看看 GitHub 仓库」「看看 GitHub 的 PR」「明天有空吗」）。\n' +
        `你发的是：${input.userMessage.slice(0, 80)}`;
      processingError = '远程指令未被识别或当前不支持'
    }

    // 3. 发送回飞书
    const sendResult = await channelRouter.send(input.channelId, { to: input.userId, text: replyText })
    if (!sendResult.ok) {
      log.warn('D3RemoteCommand: 飞书发送失败', sendResult.error)
      return {
        ok: false,
        reply: replyText,
        queryOk,
        delivered: false,
        error: `回复发送失败: ${sendResult.error ?? 'unknown'}`,
      }
    }

    void EventBus.getInstance().publish(
      'd3:remote:completed',
      { userId: input.userId, reply: replyText, queryOk, delivered: true },
      'D3RemoteCommand',
    )
    if (!queryOk) {
      return {
        ok: false,
        reply: replyText,
        queryOk: false,
        delivered: true,
        error: processingError ?? '远程指令未完成',
      }
    }
    return { ok: true, reply: replyText, queryOk: true, delivered: true }
  } catch (e) {
    log.error('D3RemoteCommand: 失败', e)
    return { ok: false, queryOk: false, delivered: false, error: String(e) }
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