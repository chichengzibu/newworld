import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  emailExecute: vi.fn(),
  webdavExecute: vi.fn(),
  githubExecute: vi.fn(),
  send: vi.fn(),
  publish: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}))

vi.mock('../../electron/core/LogManager', () => ({
  LogManager: {
    getInstance: () => ({ info: vi.fn(), warn: mocks.warn, error: mocks.error }),
  },
}))

vi.mock('../../electron/channel/ChannelRouter', () => ({
  ChannelRouter: { getInstance: () => ({ send: mocks.send }) },
}))

vi.mock('../../electron/connector/CalendarConnector', () => ({
  CalendarConnector: class {
    execute = mocks.execute
  },
}))

vi.mock('../../electron/connector/EmailConnector', () => ({
  EmailConnector: class {
    execute = mocks.emailExecute
  },
}))

vi.mock('../../electron/connector/WebDavConnector', () => ({
  WebDavConnector: class {
    execute = mocks.webdavExecute
  },
}))

vi.mock('../../electron/connector/GitHubConnector', () => ({
  GitHubConnector: class {
    execute = mocks.githubExecute
  },
}))

vi.mock('../../electron/runtime/bridge/EventBus', () => ({
  EventBus: { getInstance: () => ({ publish: mocks.publish }) },
}))

import { runD3 } from '../../electron/skill/builtin/D3RemoteCommand'

const input = {
  userMessage: '帮我查今天日程',
  userId: 'user-1',
  channelId: 'channel-1',
}

describe('D3RemoteCommand result boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.send.mockResolvedValue({ ok: true })
  })

  it('reports success only when query and delivery both succeed', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: [{ title: '评审', start: '10:00', end: '11:00' }],
    })

    const result = await runD3(input)

    expect(result.ok).toBe(true)
    expect(result.queryOk).toBe(true)
    expect(result.delivered).toBe(true)
    expect(result.reply).toContain('评审')
  })

  it('reports query failure even if the error reply was delivered', async () => {
    mocks.execute.mockResolvedValue({ ok: false, error: 'calendar unavailable' })

    const result = await runD3(input)

    expect(result.ok).toBe(false)
    expect(result.queryOk).toBe(false)
    expect(result.delivered).toBe(true)
    expect(result.error).toContain('calendar unavailable')
  })

  it('reports delivery failure even if the calendar query succeeded', async () => {
    mocks.execute.mockResolvedValue({ ok: true, data: [] })
    mocks.send.mockResolvedValue({ ok: false, error: 'channel offline' })

    const result = await runD3(input)

    expect(result.ok).toBe(false)
    expect(result.queryOk).toBe(true)
    expect(result.delivered).toBe(false)
    expect(result.error).toContain('channel offline')
  })

  it('does not report unsupported commands as successful', async () => {
    const result = await runD3({ ...input, userMessage: '帮我发布版本' })

    expect(result.ok).toBe(false)
    expect(result.queryOk).toBe(false)
    expect(result.delivered).toBe(true)
    expect(result.error).toContain('未被识别')
  })
})

describe('D3RemoteCommand 邮件意图（inc-40）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.send.mockResolvedValue({ ok: true })
  })

  it('「看看收件箱」→ EmailConnector list_inbox，回复摘要且不误触日历', async () => {
    mocks.emailExecute.mockResolvedValue({
      ok: true,
      data: {
        mailbox: 'INBOX',
        messages: [
          { uid: '101', subject: '周报提醒', from: 'zhang@example.com', date: '2026-12-09T02:00:00.000Z' },
        ],
      },
    })

    const result = await runD3({ ...input, userMessage: '看看收件箱' })

    expect(result.ok).toBe(true)
    expect(mocks.emailExecute).toHaveBeenCalledWith(
      { verb: 'list_inbox', args: {} },
      { userId: 'user-1' },
    )
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(result.reply).toContain('周报提醒')
    expect(result.reply).toContain('zhang@example.com')
    expect(result.reply).toContain('收件箱最近 1 封邮件')
    expect(result.reply).toContain('12-09 10:00') // 本地日期 M-DD HH:mm（ISO 02:00Z → 本地 10:00）
  })

  it('「今天有什么邮件」含「今天」仍走邮件分支（邮件意图优先）', async () => {
    mocks.emailExecute.mockResolvedValue({ ok: true, data: { mailbox: 'INBOX', messages: [] } })

    const result = await runD3({ ...input, userMessage: '今天有什么邮件' })

    expect(mocks.emailExecute).toHaveBeenCalled()
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(result.reply).toContain('收件箱暂无邮件')
  })

  it('邮件查询失败 → ok:false 且如实带原因', async () => {
    mocks.emailExecute.mockResolvedValue({ ok: false, error: '邮件未接入：无法执行 list_inbox。' })

    const result = await runD3({ ...input, userMessage: '查邮件' })

    expect(result.ok).toBe(false)
    expect(result.queryOk).toBe(false)
    expect(result.delivered).toBe(true)
    expect(result.error).toContain('邮件未接入')
    expect(result.reply).toContain('查询失败')
  })
})

describe('D3RemoteCommand 云盘意图（inc-46）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.send.mockResolvedValue({ ok: true })
  })

  it('「看看云盘里有什么」→ WebDavConnector list_files，回复目录摘要且不误触邮件/日历', async () => {
    mocks.webdavExecute.mockResolvedValue({
      ok: true,
      data: {
        folder: '',
        count: 2,
        truncated: false,
        entries: [
          { name: '方案', isCollection: true },
          { name: '周报.docx', isCollection: false },
        ],
      },
    })

    const result = await runD3({ ...input, userMessage: '看看云盘里有什么' })

    expect(result.ok).toBe(true)
    expect(mocks.webdavExecute).toHaveBeenCalledWith(
      { verb: 'list_files', args: {} },
      { userId: 'user-1' },
    )
    expect(mocks.emailExecute).not.toHaveBeenCalled()
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(result.reply).toContain('云盘目录「根目录」')
    expect(result.reply).toContain('共 2 项')
    expect(result.reply).toContain('- [夹] 方案')
    expect(result.reply).toContain('- [文] 周报.docx')
  })

  it('空目录如实提示', async () => {
    mocks.webdavExecute.mockResolvedValue({ ok: true, data: { folder: '', count: 0, truncated: false, entries: [] } })

    const result = await runD3({ ...input, userMessage: '网盘里有什么' })

    expect(result.ok).toBe(true)
    expect(result.reply).toContain('云盘目录为空')
  })

  it('云盘查询失败 → ok:false 且如实带原因', async () => {
    mocks.webdavExecute.mockResolvedValue({ ok: false, error: '云盘未接入：无法执行 list_files。' })

    const result = await runD3({ ...input, userMessage: '查云盘' })

    expect(result.ok).toBe(false)
    expect(result.queryOk).toBe(false)
    expect(result.delivered).toBe(true)
    expect(result.error).toContain('云盘未接入')
    expect(result.reply).toContain('查询失败')
  })
})

describe('D3RemoteCommand GitHub 意图（inc-50）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.send.mockResolvedValue({ ok: true })
  })

  it('「看看 GitHub 仓库」→ GitHubConnector list_repos，回复仓库摘要且不误触邮件/日历/云盘', async () => {
    mocks.githubExecute.mockResolvedValue({
      ok: true,
      data: {
        count: 2,
        hasMore: false,
        repos: [
          { fullName: 'octocat/hello-world', stars: 12, isPrivate: false, description: 'My first repository' },
          { fullName: 'acme/internal', stars: 3, isPrivate: true },
        ],
      },
    })

    const result = await runD3({ ...input, userMessage: '看看 GitHub 仓库' })

    expect(result.ok).toBe(true)
    expect(mocks.githubExecute).toHaveBeenCalledWith(
      { verb: 'list_repos', args: {} },
      { userId: 'user-1' },
    )
    expect(mocks.emailExecute).not.toHaveBeenCalled()
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.webdavExecute).not.toHaveBeenCalled()
    expect(result.reply).toContain('GitHub 仓库')
    expect(result.reply).toContain('共 2 个仓库')
    expect(result.reply).toContain('- octocat/hello-world ★12')
    expect(result.reply).toContain('（私有）')
  })

  it('空仓库列表如实提示', async () => {
    mocks.githubExecute.mockResolvedValue({ ok: true, data: { count: 0, hasMore: false, repos: [] } })

    const result = await runD3({ ...input, userMessage: 'GitHub 上有什么仓库' })

    expect(result.ok).toBe(true)
    expect(result.reply).toContain('GitHub 仓库列表为空')
  })

  it('GitHub 查询失败 → ok:false 且如实带原因', async () => {
    mocks.githubExecute.mockResolvedValue({ ok: false, error: 'GitHub 未接入：无法执行 list_repos。配置 GitHub 访问令牌（PAT）后即可读取仓库与 issue。' })

    const result = await runD3({ ...input, userMessage: '查 GitHub' })

    expect(result.ok).toBe(false)
    expect(result.queryOk).toBe(false)
    expect(result.delivered).toBe(true)
    expect(result.error).toContain('GitHub 未接入')
    expect(result.reply).toContain('查询失败')
  })
})

describe('D3RemoteCommand GitHub PR 意图（inc-55）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.send.mockResolvedValue({ ok: true })
  })

  it('「看看 GitHub 的 PR」→ GitHubConnector list_pulls，回复 PR 摘要且不误触仓库列举', async () => {
    mocks.githubExecute.mockResolvedValue({
      ok: true,
      data: {
        count: 2,
        hasMore: false,
        pulls: [
          { number: 9, title: 'feat: 深色模式', state: 'closed', merged: true, draft: false, author: 'dev', comments: 2 },
          { number: 12, title: 'wip: 试验', state: 'open', merged: false, draft: true, author: 'qa', comments: 0 },
        ],
      },
    })

    const result = await runD3({ ...input, userMessage: '看看 GitHub 的 PR' })

    expect(result.ok).toBe(true)
    expect(mocks.githubExecute).toHaveBeenCalledWith(
      { verb: 'list_pulls', args: {} },
      { userId: 'user-1' },
    )
    expect(mocks.emailExecute).not.toHaveBeenCalled()
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.webdavExecute).not.toHaveBeenCalled()
    expect(result.reply).toContain('GitHub PR')
    expect(result.reply).toContain('共 2 个 PR')
    expect(result.reply).toContain('- #9 feat: 深色模式（已合并，dev，2 评论）')
    expect(result.reply).toContain('- #12 wip: 试验（草稿，qa，0 评论）')
  })

  it('「看看 GitHub 仓库」仍走 list_repos（PR 分支不误触仓库列举）', async () => {
    mocks.githubExecute.mockResolvedValue({
      ok: true,
      data: { count: 1, hasMore: false, repos: [{ fullName: 'octocat/hello-world', stars: 12, isPrivate: false }] },
    })

    const result = await runD3({ ...input, userMessage: '看看 GitHub 仓库' })

    expect(result.ok).toBe(true)
    expect(mocks.githubExecute).toHaveBeenCalledWith(
      { verb: 'list_repos', args: {} },
      { userId: 'user-1' },
    )
  })

  it('PR 查询失败 → ok:false 且如实带原因', async () => {
    mocks.githubExecute.mockResolvedValue({ ok: false, error: 'GitHub 未接入：无法执行 list_pulls。配置 GitHub 访问令牌（PAT）后即可读取仓库与 issue。' })

    const result = await runD3({ ...input, userMessage: 'GitHub 上有 PR 吗' })

    expect(result.ok).toBe(false)
    expect(result.error).toContain('GitHub 未接入')
    expect(result.reply).toContain('查询失败')
  })
})

describe('D3RemoteCommand 闲忙意图（inc-52）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.send.mockResolvedValue({ ok: true })
  })

  function localYmd(d: Date): string {
    const p = (n: number): string => String(n).padStart(2, '0')
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
  }

  function dayWithOffset(offset: number): Date {
    const now = new Date()
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset)
  }

  it('「明天下午有空吗」→ find_free_slot（明天工作时间窗），回复空档', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: { durationMinutes: 30, eventCount: 1, slots: [{ start: '10:00', end: '11:00' }] },
    })
    const result = await runD3({ ...input, userMessage: '明天下午有空吗' })
    const day = dayWithOffset(1)
    const next = new Date(day.getTime() + 86400_000)
    expect(mocks.execute).toHaveBeenCalledWith(
      {
        verb: 'find_free_slot',
        args: { start: localYmd(day), end: localYmd(next), durationMinutes: 30, workStart: '09:00', workEnd: '18:00' },
      },
      { userId: 'user-1' },
    )
    expect(result.ok).toBe(true)
    expect(result.reply).toContain('明天 09:00-18:00 的空档')
    expect(result.reply).toContain('10:00-11:00')
  })

  it('「今天有空吗」→ 走闲忙分支（而非 list_today），无空档如实回复', async () => {
    mocks.execute.mockResolvedValue({ ok: true, data: { durationMinutes: 30, eventCount: 2, slots: [] } })
    const result = await runD3({ ...input, userMessage: '今天有空吗' })
    const day = dayWithOffset(0)
    const next = new Date(day.getTime() + 86400_000)
    expect(mocks.execute).toHaveBeenCalledWith(
      {
        verb: 'find_free_slot',
        args: { start: localYmd(day), end: localYmd(next), durationMinutes: 30, workStart: '09:00', workEnd: '18:00' },
      },
      { userId: 'user-1' },
    )
    expect(result.ok).toBe(true)
    expect(result.reply).toContain('今天 09:00-18:00 没有 ≥30 分钟的空档。')
  })

  it('闲忙查询失败 → ok:false 且如实带原因', async () => {
    mocks.execute.mockResolvedValue({ ok: false, error: '日历未接入：无法执行 find_free_slot。请在设置中配置日历服务后重试。' })
    const result = await runD3({ ...input, userMessage: '明天有空吗' })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('日历未接入')
    expect(result.reply).toContain('查询失败')
  })
})
