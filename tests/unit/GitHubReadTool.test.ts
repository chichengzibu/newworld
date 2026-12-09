import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
}))

vi.mock('../../electron/connector/GitHubConnector', () => ({
  GitHubConnector: class {
    execute = mocks.execute
  },
}))

import { GitHubReposTool, GitHubIssuesTool, GitHubIssueTool, GitHubPullsTool, GitHubPullTool } from '../../electron/agent/tools/GitHubReadTool'

describe('GitHubReadTool', () => {
  const reposTool = new GitHubReposTool()
  const issuesTool = new GitHubIssuesTool()
  const issueTool = new GitHubIssueTool()
  const pullsTool = new GitHubPullsTool()
  const pullTool = new GitHubPullTool()

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('元数据：三个工具都是只读声明（免权限门、无副作用、connector 域）', () => {
    expect(reposTool.metadata.name).toBe('read_github_repos')
    expect(issuesTool.metadata.name).toBe('read_github_issues')
    expect(issueTool.metadata.name).toBe('read_github_issue')
    for (const tool of [reposTool, issuesTool, issueTool]) {
      expect(tool.metadata.requiresPermission).toBe(false)
      expect(tool.metadata.sideEffect).toBe(false)
      expect(tool.metadata.domain).toBe('connector')
    }
  })

  it('元数据：两个 PR 工具都是只读声明（免权限门、无副作用、connector 域）', () => {
    expect(pullsTool.metadata.name).toBe('read_github_pulls')
    expect(pullTool.metadata.name).toBe('read_github_pull')
    for (const tool of [pullsTool, pullTool]) {
      expect(tool.metadata.requiresPermission).toBe(false)
      expect(tool.metadata.sideEffect).toBe(false)
      expect(tool.metadata.domain).toBe('connector')
    }
  })

  it('read_github_issue 缺 number 在工具层拦截', async () => {
    const r = await issueTool.execute({})
    expect(r.ok).toBe(false)
    expect(r.error).toContain('number')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('read_github_issue 非正整数 number 在工具层拦截', async () => {
    const r = await issueTool.execute({ number: 0 })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('number')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('list_repos：limit 透传，条目与 hasMore 如实格式化', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: {
        count: 2,
        hasMore: true,
        repos: [
          { fullName: 'octocat/hello-world', name: 'hello-world', owner: 'octocat', description: 'My first repo', url: 'https://github.com/octocat/hello-world', isPrivate: false, isFork: false, language: 'TypeScript', stars: 12, openIssues: 3 },
          { fullName: 'acme/internal', name: 'internal', owner: 'acme', url: 'https://github.com/acme/internal', isPrivate: true, isFork: true, stars: 0, openIssues: 0 },
        ],
      },
    })
    const r = await reposTool.execute({ limit: 2 })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith({ verb: 'list_repos', args: { limit: 2 } }, {})
    expect(r.result).toContain('GitHub 仓库')
    expect(r.result).toContain('- octocat/hello-world（TypeScript） ★12')
    expect(r.result).toContain('[私有 fork]')
    expect(r.result).toContain('还有更多未列出')
    expect(r.result).toContain('issue 3')
  })

  it('list_repos：空列表如实提示', async () => {
    mocks.execute.mockResolvedValue({ ok: true, data: { count: 0, hasMore: false, repos: [] } })
    const r = await reposTool.execute({})
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith({ verb: 'list_repos', args: {} }, {})
    expect(r.result).toContain('GitHub 仓库列表为空')
  })

  it('list_issues：owner/repo/state 透传，PR 标注与标签如实格式化', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: {
        owner: 'octocat',
        repo: 'hello-world',
        state: 'open',
        count: 2,
        hasMore: false,
        issues: [
          { number: 7, title: '登录报错', state: 'open', author: 'u1', comments: 2, url: 'https://github.com/octocat/hello-world/issues/7', labels: ['bug', 'p1'], body: '复现步骤……', isPullRequest: false },
          { number: 9, title: 'chore: bump deps', state: 'open', comments: 0, url: 'https://github.com/octocat/hello-world/pull/9', labels: [], isPullRequest: true },
        ],
      },
    })
    const r = await issuesTool.execute({ owner: 'octocat', repo: 'hello-world', state: 'open' })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith(
      { verb: 'list_issues', args: { owner: 'octocat', repo: 'hello-world', state: 'open' } },
      {},
    )
    expect(r.result).toContain('octocat/hello-world')
    expect(r.result).toContain('state=open')
    expect(r.result).toContain('- [issue] #7 登录报错')
    expect(r.result).toContain('标签:bug/p1')
    expect(r.result).toContain('- [PR] #9')
  })

  it('get_issue：详情含正文与标签格式化', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: {
        owner: 'octocat',
        repo: 'hello-world',
        issue: { number: 7, title: '登录报错', state: 'open', author: 'u1', comments: 2, url: 'https://github.com/octocat/hello-world/issues/7', labels: ['bug'], body: '复现步骤：点击登录无响应。', isPullRequest: false },
      },
    })
    const r = await issueTool.execute({ number: 7 })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith({ verb: 'get_issue', args: { number: 7 } }, {})
    expect(r.result).toContain('issue #7「登录报错」')
    expect(r.result).toContain('octocat/hello-world')
    expect(r.result).toContain('标签：bug')
    expect(r.result).toContain('复现步骤：点击登录无响应。')
  })

  it('连接器未接入失败如实透传', async () => {
    mocks.execute.mockResolvedValue({
      ok: false,
      error: 'GitHub 未接入：无法执行 list_repos。配置 GitHub 访问令牌（PAT）后即可读取仓库与 issue。',
    })
    const r = await reposTool.execute({})
    expect(r.ok).toBe(false)
    expect(r.error).toContain('GitHub 未接入')
  })

  it('read_github_pull 缺 number 在工具层拦截', async () => {
    const r = await pullTool.execute({})
    expect(r.ok).toBe(false)
    expect(r.error).toContain('number')
    expect(mocks.execute).not.toHaveBeenCalled()
  })

  it('list_pulls：参数透传与格式化（已合并/草稿标注、标签、hasMore）', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: {
        owner: 'octocat',
        repo: 'hello-world',
        state: 'all',
        count: 2,
        hasMore: true,
        pulls: [
          { number: 9, title: 'feat: 深色模式', state: 'closed', merged: true, draft: false, author: 'dev', comments: 2, url: 'https://github.com/octocat/hello-world/pull/9', labels: ['enhancement'], body: '……' },
          { number: 12, title: 'wip: 试验', state: 'open', merged: false, draft: true, comments: 0, url: 'https://github.com/octocat/hello-world/pull/12', labels: [] },
        ],
      },
    })
    const r = await pullsTool.execute({ owner: 'octocat', repo: 'hello-world', state: 'all' })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith(
      { verb: 'list_pulls', args: { owner: 'octocat', repo: 'hello-world', state: 'all' } },
      {},
    )
    expect(r.result).toContain('octocat/hello-world')
    expect(r.result).toContain('state=all')
    expect(r.result).toContain('已合并')
    expect(r.result).toContain('草稿')
    expect(r.result).toContain('标签:enhancement')
    expect(r.result).toContain('还有更多未列出')
  })

  it('list_pulls：空列表如实提示', async () => {
    mocks.execute.mockResolvedValue({ ok: true, data: { owner: 'octocat', repo: 'hello-world', state: 'open', count: 0, hasMore: false, pulls: [] } })
    const r = await pullsTool.execute({})
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith({ verb: 'list_pulls', args: {} }, {})
    expect(r.result).toContain('GitHub PR 列表为空')
  })

  it('get_pull：详情格式化（已合并、分支、增删行、正文与标签）', async () => {
    mocks.execute.mockResolvedValue({
      ok: true,
      data: {
        owner: 'octocat',
        repo: 'hello-world',
        pull: { number: 9, title: 'feat: 深色模式', state: 'closed', merged: true, draft: false, author: 'dev', comments: 2, url: 'https://github.com/octocat/hello-world/pull/9', labels: ['bug'], body: '改动说明：新增深色模式开关。', head: 'feat/dark-mode', base: 'main', additions: 120, deletions: 8, changedFiles: 6 },
      },
    })
    const r = await pullTool.execute({ number: 9 })
    expect(r.ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledWith({ verb: 'get_pull', args: { number: 9 } }, {})
    expect(r.result).toContain('PR #9「feat: 深色模式」')
    expect(r.result).toContain('已合并')
    expect(r.result).toContain('feat/dark-mode → main')
    expect(r.result).toContain('+120/-8')
    expect(r.result).toContain('6 个文件')
    expect(r.result).toContain('标签：bug')
    expect(r.result).toContain('改动说明：新增深色模式开关。')
  })

  it('get_pull：形状不符如实处理', async () => {
    mocks.execute.mockResolvedValue({ ok: true, data: { owner: 'octocat', repo: 'hello-world' } })
    const r = await pullTool.execute({ number: 9 })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('形状不符')
  })
})
