/**
 * GitHubWriteTool 测试（inc-51 + inc-56 + inc-57）
 *
 * 【这个测试守的是什么】
 * create_github_issue / comment_github_issue / merge_github_pull / close_github_pull /
 * reopen_github_pull / close_github_issue / reopen_github_issue 是 agent 工具环里的
 * GitHub 写操作：
 *   · 元数据必须声明 requiresPermission/sideEffect（ToolGate confirm 门控的依据）；
 *   · 参数校验在工具层拦截（缺 title/number/body 不触连接器，不浪费一次外连）；
 *   · 薄适配层：verb/args 原样透传，结果如实格式化，绝不伪造创建/评论/合并/关闭成功；
 *   · 连接器失败（含「GitHub 未接入」）如实透传。
 *
 * GitHubConnector 经模块级 mock 注入，全程无真实网络。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
}))

vi.mock('../../electron/connector/GitHubConnector', () => ({
  GitHubConnector: class {
    execute = mocks.execute
  },
}))

import { GitHubCreateIssueTool, GitHubCommentIssueTool, GitHubMergePullTool, GitHubClosePullTool, GitHubReopenPullTool, GitHubCloseIssueTool, GitHubReopenIssueTool } from '../../electron/agent/tools/GitHubWriteTool'

describe('GitHubWriteTool', () => {
  const createTool = new GitHubCreateIssueTool()
  const commentTool = new GitHubCommentIssueTool()
  const mergeTool = new GitHubMergePullTool()
  const closeTool = new GitHubClosePullTool()
  const reopenTool = new GitHubReopenPullTool()
  const closeIssueTool = new GitHubCloseIssueTool()
  const reopenIssueTool = new GitHubReopenIssueTool()

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('元数据：两个写工具都声明（权限门、有副作用、connector 域）', () => {
    expect(createTool.metadata.name).toBe('create_github_issue')
    expect(commentTool.metadata.name).toBe('comment_github_issue')
    for (const tool of [createTool, commentTool]) {
      expect(tool.metadata.requiresPermission).toBe(true)
      expect(tool.metadata.sideEffect).toBe(true)
      expect(tool.metadata.domain).toBe('connector')
    }
  })

  it('create_github_issue 缺 title 在工具层拦截，不触连接器', async () => {
    const r = await createTool.execute({ body: 'x' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('title')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('comment_github_issue 缺 number / 缺 body 在工具层拦截，不触连接器', async () => {
    const noNumber = await commentTool.execute({ body: 'x' })
    expect(noNumber.ok).toBe(false)
    expect(noNumber.error).toContain('number')
    const noBody = await commentTool.execute({ number: 1 })
    expect(noBody.ok).toBe(false)
    expect(noBody.error).toContain('body')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('创建成功：verb/args 透传，结果含仓库#编号/标题/URL', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: {
        owner: 'acme',
        repo: 'main-app',
        issue: { number: 7, title: '登录页样式错乱', state: 'open', url: 'https://github.com/acme/main-app/issues/7' },
      },
    })
    const r = await createTool.execute({ title: ' 登录页样式错乱 ', body: '复现步骤……', labels: ['bug'] })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith(
      {
        verb: 'create_issue',
        args: { title: '登录页样式错乱', body: '复现步骤……', labels: ['bug'] },
      },
      {},
    )
    expect(r.result).toContain('已在 GitHub 创建 issue')
    expect(r.result).toContain('acme/main-app#7')
    expect(r.result).toContain('「登录页样式错乱」')
    expect(r.result).toContain('https://github.com/acme/main-app/issues/7')
  })

  it('创建：owner/repo trim；body 空白不透传；labels 缺省不传', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: { owner: 'acme', repo: 'main-app', issue: { number: 8, title: 't', state: 'open', url: 'u' } },
    })
    await createTool.execute({ owner: ' acme ', repo: ' main-app ', title: 't', body: '   ' })
    expect(mocks.execute).toHaveBeenCalledWith(
      { verb: 'create_issue', args: { title: 't', owner: 'acme', repo: 'main-app' } },
      {},
    )
  })

  it('评论成功：verb/args 透传，结果含仓库#编号/评论者/URL', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: {
        owner: 'acme',
        repo: 'main-app',
        number: 42,
        comment: { id: 9001, author: 'reviewer', url: 'https://github.com/acme/main-app/issues/42#issuecomment-9001' },
      },
    })
    const r = await commentTool.execute({ number: 42, body: ' 收到，下周修复。 ' })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith(
      { verb: 'comment_issue', args: { number: 42, body: '收到，下周修复。' } },
      {},
    )
    expect(r.result).toContain('已在 GitHub issue acme/main-app#42')
    expect(r.result).toContain('（评论者 reviewer）')
    expect(r.result).toContain('issuecomment-9001')
  })

  it('元数据：三个 PR 写入工具都声明（权限门、有副作用、connector 域）', () => {
    expect(mergeTool.metadata.name).toBe('merge_github_pull')
    expect(closeTool.metadata.name).toBe('close_github_pull')
    expect(reopenTool.metadata.name).toBe('reopen_github_pull')
    for (const tool of [mergeTool, closeTool, reopenTool]) {
      expect(tool.metadata.requiresPermission).toBe(true)
      expect(tool.metadata.sideEffect).toBe(true)
      expect(tool.metadata.domain).toBe('connector')
    }
  })

  it('merge_github_pull 缺 number 在工具层拦截，不触连接器', async () => {
    const r = await mergeTool.execute({ owner: 'acme' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('number')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('close_github_pull / reopen_github_pull 缺 number 在工具层拦截，不触连接器', async () => {
    const r1 = await closeTool.execute({})
    expect(r1.ok).toBe(false)
    expect(r1.error).toContain('number')
    const r2 = await reopenTool.execute({})
    expect(r2.ok).toBe(false)
    expect(r2.error).toContain('number')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('合并成功：verb/args 透传，结果含仓库#编号/合并方式/合并提交/确认文案', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: {
        owner: 'acme',
        repo: 'main-app',
        number: 9,
        result: { sha: 'abc1234def567', merged: true, message: 'Merge successful' },
      },
    })
    const r = await mergeTool.execute({ number: 9, merge_method: 'squash', commit_title: 'x' })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith(
      { verb: 'merge_pull', args: { number: 9, merge_method: 'squash', commit_title: 'x' } },
      {},
    )
    expect(r.result).toContain('已合并 GitHub PR')
    expect(r.result).toContain('acme/main-app#9')
    expect(r.result).toContain('合并方式 squash')
    expect(r.result).toContain('abc1234')
    expect(r.result).toContain('Merge successful')
  })

  it('合并：缺省参数只透传 number；merged 非 true 时如实标注未确认', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: { owner: 'acme', repo: 'main-app', number: 9, result: { sha: 'x1', merged: false } },
    })
    const r = await mergeTool.execute({ number: 9 })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith({ verb: 'merge_pull', args: { number: 9 } }, {})
    expect(r.result).toContain('未确认 merged=true')
  })

  it('关闭成功：verb/args 透传，结果含仓库#编号/state=closed', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: {
        owner: 'acme',
        repo: 'main-app',
        number: 9,
        issue: { number: 9, title: 't', state: 'closed', url: 'u' },
      },
    })
    const r = await closeTool.execute({ number: 9 })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith({ verb: 'close_pull', args: { number: 9 } }, {})
    expect(r.result).toContain('已关闭 GitHub PR')
    expect(r.result).toContain('acme/main-app #9')
    expect(r.result).toContain('state=closed')
  })

  it('重开成功：verb reopen_pull 透传，结果含 state=open', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: {
        owner: 'acme',
        repo: 'main-app',
        number: 9,
        issue: { number: 9, title: 't', state: 'open', url: 'u' },
      },
    })
    const r = await reopenTool.execute({ number: 9 })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith({ verb: 'reopen_pull', args: { number: 9 } }, {})
    expect(r.result).toContain('已重开 GitHub PR')
    expect(r.result).toContain('state=open')
  })

  it('响应形状不符（缺 issue / 缺 sha）→ 不猜结果', async () => {
    mocks.execute.mockResolvedValue({ ok: true, data: { owner: 'acme', repo: 'main-app', number: 9 } })
    const r = await closeTool.execute({ number: 9 })
    expect(r.result).toContain('形状不符')

    mocks.execute.mockResolvedValue({ ok: true, data: { owner: 'acme', repo: 'main-app', number: 9, result: { merged: true } } })
    const r2 = await mergeTool.execute({ number: 9 })
    expect(r2.ok).toBe(false)
    expect(r2.error).toContain('形状不符')
  })
  it('元数据：两个 issue 关闭/重开工具都声明（权限门、有副作用、connector 域）', () => {
    expect(closeIssueTool.metadata.name).toBe('close_github_issue')
    expect(reopenIssueTool.metadata.name).toBe('reopen_github_issue')
    for (const tool of [closeIssueTool, reopenIssueTool]) {
      expect(tool.metadata.requiresPermission).toBe(true)
      expect(tool.metadata.sideEffect).toBe(true)
      expect(tool.metadata.domain).toBe('connector')
    }
  })

  it('close_github_issue / reopen_github_issue 缺 number 在工具层拦截，不触连接器', async () => {
    const r1 = await closeIssueTool.execute({})
    expect(r1.ok).toBe(false)
    expect(r1.error).toContain('number')
    const r2 = await reopenIssueTool.execute({})
    expect(r2.ok).toBe(false)
    expect(r2.error).toContain('number')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('关闭 issue 成功：verb/args 透传，结果含仓库#编号/state=closed', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: {
        owner: 'acme',
        repo: 'main-app',
        number: 5,
        issue: { number: 5, title: 't', state: 'closed', url: 'u' },
      },
    })
    const r = await closeIssueTool.execute({ number: 5 })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith({ verb: 'close_issue', args: { number: 5 } }, {})
    expect(r.result).toContain('已关闭 GitHub issue')
    expect(r.result).toContain('acme/main-app #5')
    expect(r.result).toContain('state=closed')
  })

  it('重开 issue 成功：verb reopen_issue 透传，结果含 state=open', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: {
        owner: 'acme',
        repo: 'main-app',
        number: 5,
        issue: { number: 5, title: 't', state: 'open', url: 'u' },
      },
    })
    const r = await reopenIssueTool.execute({ number: 5 })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith({ verb: 'reopen_issue', args: { number: 5 } }, {})
    expect(r.result).toContain('已重开 GitHub issue')
    expect(r.result).toContain('state=open')
  })
  it('连接器未接入失败如实透传', async () => {
    mocks.execute.mockResolvedValue({
      ok: false,
      error: 'GitHub 未接入：无法执行 create_issue。配置 GitHub 访问令牌（PAT）后即可读取仓库与 issue。',
    })
    const r = await createTool.execute({ title: 't' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('GitHub 未接入')
  })

  it('连接器失败无 error 字段 → 兜底文案', async () => {
    mocks.execute.mockResolvedValue({ ok: false })
    const r1 = await createTool.execute({ title: 't' })
    expect(r1.error).toBe('GitHub issue 创建失败')
    const r2 = await commentTool.execute({ number: 1, body: 'x' })
    expect(r2.error).toBe('GitHub issue 评论失败')
  })
})
