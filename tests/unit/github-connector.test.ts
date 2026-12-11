/**
 * GitHubConnector 测试（inc-48）
 *
 * 【这个测试守的是什么】
 * 与 EmailConnector/CalendarConnector/WebDavConnector 同一底线：未配置时所有 verb
 * 必须显式 ok:false（「GitHub 未接入」），绝不返回伪造的仓库/issue 数据；
 * 配置了令牌写入路径 v1（inc-51）—— create_issue/comment_issue 实装参数校验与
 * 错误包装（确认门控在上层 ToolGate，本层绝不伪造创建/评论结果）；PR 写入（inc-56）——
 * merge_pull/close_pull/reopen_pull 同纪律（合并/关闭/重开经 ToolGate confirm 门控，
 * 本层绝不伪造合并结果）；issue 关闭/重开（inc-57）—— close_issue/reopen_issue 同路径
 * （只改状态不删除内容）。另守 inc-48 三条纪律：
 *   · list_issues/get_issue 的 owner/repo 参数校验与缺省仓库兜底
 *     （defaultOwner/defaultRepo），state 白名单（open/closed/all）；
 *   · get_issue 的 number 正整数校验（连接器层拦截，不触协议层）；
 *   · 令牌只进协议层，绝不出现在任何返回给上层的结果/错误消息里。
 *
 * GitHubClient 经构造器注入假实现，全程无真实网络。
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-test') },
}))

const mocks = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
}))

vi.mock('../../electron/connector/GitHubConfigStore', () => ({
  GitHubConfigStore: {
    getInstance: () => ({
      get: () => mocks.config,
    }),
  },
  isGitHubConfigured: (c: Record<string, unknown>): boolean => !!c.token,
}))

const { GitHubConnector } = await import('../../electron/connector/GitHubConnector')

const ACCOUNT = {
  enabled: true,
  token: 'ghp_secret-token',
  label: '工作',
  defaultOwner: 'acme',
  defaultRepo: 'main-app',
}

const SECRET = 'ghp_secret-token'

interface ClientStub {
  listRepos: ReturnType<typeof vi.fn>
  listIssues: ReturnType<typeof vi.fn>
  getIssue: ReturnType<typeof vi.fn>
  listPullRequests: ReturnType<typeof vi.fn>
  getPullRequest: ReturnType<typeof vi.fn>
  createIssue: ReturnType<typeof vi.fn>
  createIssueComment: ReturnType<typeof vi.fn>
  setIssueState: ReturnType<typeof vi.fn>
  mergePullRequest: ReturnType<typeof vi.fn>
}

function makeClient(): ClientStub {
  return {
    listRepos: vi.fn(async () => ({ repos: [], hasMore: false })),
    listIssues: vi.fn(async () => ({ issues: [], hasMore: false })),
    getIssue: vi.fn(async () => ({
      number: 1,
      title: 't',
      state: 'open',
      comments: 0,
      url: 'https://github.com/acme/main-app/issues/1',
      labels: [],
      isPullRequest: false,
    })),
    listPullRequests: vi.fn(async () => ({ pulls: [], hasMore: false })),
    getPullRequest: vi.fn(async () => pull(9)),
    createIssue: vi.fn(async () => issue(7)),
    createIssueComment: vi.fn(async () => ({
      id: 9001,
      body: 'ok',
      url: 'https://github.com/acme/main-app/issues/7#issuecomment-9001',
    })),
    setIssueState: vi.fn(async () => issue(42)),
    mergePullRequest: vi.fn(async () => ({ sha: 'abc1234', merged: true })),
  }
}

function repo(fullName: string) {
  return {
    fullName,
    name: fullName.split('/')[1],
    owner: fullName.split('/')[0],
    url: 'https://github.com/' + fullName,
    isPrivate: false,
    isFork: false,
    stars: 0,
    openIssues: 0,
  }
}

function issue(number: number) {
  return {
    number,
    title: 'issue ' + number,
    state: 'open',
    comments: 0,
    url: 'https://github.com/acme/main-app/issues/' + number,
    labels: [],
    isPullRequest: false,
  }
}

/** PR 样例（与协议层收窄视图同形） */
function pull(number: number, overrides: Record<string, unknown> = {}) {
  return {
    number,
    title: 'PR ' + number,
    state: 'open',
    merged: false,
    draft: false,
    comments: 0,
    url: 'https://github.com/acme/main-app/pull/' + number,
    labels: [],
    ...overrides,
  }
}

const ALL_VERBS = ['list_repos', 'list_issues', 'get_issue', 'list_pulls', 'get_pull', 'create_issue', 'comment_issue', 'merge_pull', 'close_pull', 'reopen_pull', 'close_issue', 'reopen_issue']

describe('GitHubConnector', () => {
  it('未配置：所有 verb 显式「GitHub 未接入」，客户端工厂不触发', async () => {
    mocks.config = {}
    const client = makeClient()
    const connector = new GitHubConnector(() => client)
    for (const verb of ALL_VERBS) {
      const res = await connector.execute({ verb, args: {} }, {})
      expect(res.ok).toBe(false)
      expect(res.error).toContain('GitHub 未接入')
      expect(res.error).toContain(verb)
    }
    expect(client.listRepos).not.toHaveBeenCalled()
    expect(client.listIssues).not.toHaveBeenCalled()
    expect(client.getIssue).not.toHaveBeenCalled()
    expect(client.listPullRequests).not.toHaveBeenCalled()
    expect(client.getPullRequest).not.toHaveBeenCalled()
    expect(client.setIssueState).not.toHaveBeenCalled()
    expect(client.mergePullRequest).not.toHaveBeenCalled()
  })

  it('enabled: false（令牌齐全）：仍「GitHub 未接入」', async () => {
    mocks.config = { ...ACCOUNT, enabled: false }
    const client = makeClient()
    const connector = new GitHubConnector(() => client)
    for (const verb of ALL_VERBS) {
      const res = await connector.execute({ verb, args: {} }, {})
      expect(res.ok).toBe(false)
      expect(res.error).toContain('GitHub 未接入')
    }
    expect(client.listRepos).not.toHaveBeenCalled()
  })

  it('未知 verb：显式 unknown verb', async () => {
    mocks.config = {}
    const res = await new GitHubConnector(() => makeClient()).execute({ verb: 'rm_rf', args: {} }, {})
    expect(res.ok).toBe(false)
    expect(res.error).toBe('unknown verb: rm_rf')
  })

  it('list_repos：成功形状（count/hasMore/repos）与 limit 透传', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    client.listRepos.mockResolvedValueOnce({ repos: [repo('acme/main-app'), repo('acme/tools')], hasMore: true })
    const connector = new GitHubConnector(() => client)
    const res = await connector.execute({ verb: 'list_repos', args: { limit: 10 } }, {})
    expect(res.ok).toBe(true)
    expect(client.listRepos).toHaveBeenLastCalledWith(10)
    const data = res.data as { count: number; hasMore: boolean; repos: unknown[] }
    expect(data.count).toBe(2)
    expect(data.hasMore).toBe(true)
    expect(data.repos).toHaveLength(2)
    // 无 limit → undefined 透传（协议层缺省 30）
    await connector.execute({ verb: 'list_repos', args: {} }, {})
    expect(client.listRepos).toHaveBeenLastCalledWith(undefined)
  })

  it('list_repos：协议层失败透传包装为「读取 GitHub 仓库列表失败」', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    client.listRepos.mockRejectedValueOnce(new Error('GitHub 请求超时（15000ms）'))
    const res = await new GitHubConnector(() => client).execute({ verb: 'list_repos', args: {} }, {})
    expect(res.ok).toBe(false)
    expect(res.error).toBe('读取 GitHub 仓库列表失败：GitHub 请求超时（15000ms）')
    expect(res.error).not.toContain(SECRET)
  })

  it('list_issues：缺 owner/repo 且无缺省仓库 → 显式报参数缺失，不触客户端', async () => {
    mocks.config = { enabled: true, token: SECRET }
    const client = makeClient()
    const connector = new GitHubConnector(() => client)
    const res = await connector.execute({ verb: 'list_issues', args: {} }, {})
    expect(res.ok).toBe(false)
    expect(res.error).toContain('owner/repo')
    expect(client.listIssues).not.toHaveBeenCalled()
  })

  it('list_issues：缺省仓库兜底、state 缺省 open、透传协议层', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    const connector = new GitHubConnector(() => client)
    const res = await connector.execute({ verb: 'list_issues', args: {} }, {})
    expect(res.ok).toBe(true)
    expect(client.listIssues).toHaveBeenLastCalledWith('acme', 'main-app', 'open', undefined)
    const data = res.data as { owner: string; repo: string; state: string; count: number; hasMore: boolean }
    expect(data.owner).toBe('acme')
    expect(data.repo).toBe('main-app')
    expect(data.state).toBe('open')
    expect(data.count).toBe(0)
    expect(data.hasMore).toBe(false)
    // 显式 state 透传
    await connector.execute({ verb: 'list_issues', args: { state: 'closed', limit: 5 } }, {})
    expect(client.listIssues).toHaveBeenLastCalledWith('acme', 'main-app', 'closed', 5)
    // args 优先于缺省仓库
    await connector.execute({ verb: 'list_issues', args: { owner: 'other', repo: 'repo2' } }, {})
    expect(client.listIssues).toHaveBeenLastCalledWith('other', 'repo2', 'open', undefined)
  })

  it('list_issues：非法 state 在连接器层拦截，不触客户端', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    const connector = new GitHubConnector(() => client)
    for (const bad of ['bogus', 42, '']) {
      const res = await connector.execute({ verb: 'list_issues', args: { state: bad } }, {})
      expect(res.ok).toBe(false)
      expect(res.error).toContain('open/closed/all')
    }
    expect(client.listIssues).not.toHaveBeenCalled()
  })

  it('list_issues：协议层失败包装为「读取 GitHub issue 列表失败」', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    client.listIssues.mockRejectedValueOnce(new Error('GitHub 资源不存在（HTTP 404）'))
    const connector = new GitHubConnector(() => client)
    const res = await connector.execute({ verb: 'list_issues', args: {} }, {})
    expect(res.ok).toBe(false)
    expect(res.error).toContain('读取 GitHub issue 列表失败')
    expect(res.error).not.toContain(SECRET)
  })

  it('get_issue：number 校验（缺省/非正整数）在连接器层拦截', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    const connector = new GitHubConnector(() => client)
    const noNumber = await connector.execute({ verb: 'get_issue', args: {} }, {})
    expect(noNumber.ok).toBe(false)
    expect(noNumber.error).toContain('number')
    const zero = await connector.execute({ verb: 'get_issue', args: { number: 0 } }, {})
    expect(zero.error).toContain('number')
    const frac = await connector.execute({ verb: 'get_issue', args: { number: 1.5 } }, {})
    expect(frac.error).toContain('number')
    expect(client.getIssue).not.toHaveBeenCalled()
  })

  it('get_issue：缺省仓库兜底 + 成功形状 { owner, repo, issue }', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    client.getIssue.mockResolvedValueOnce(issue(42))
    const connector = new GitHubConnector(() => client)
    const res = await connector.execute({ verb: 'get_issue', args: { number: 42 } }, {})
    expect(res.ok).toBe(true)
    expect(client.getIssue).toHaveBeenLastCalledWith('acme', 'main-app', 42)
    const data = res.data as { owner: string; repo: string; issue: { number: number } }
    expect(data.owner).toBe('acme')
    expect(data.repo).toBe('main-app')
    expect(data.issue.number).toBe(42)
  })

  it('get_issue：缺 owner/repo 且无缺省仓库 → 显式报参数缺失', async () => {
    mocks.config = { enabled: true, token: SECRET }
    const client = makeClient()
    const res = await new GitHubConnector(() => client).execute({ verb: 'get_issue', args: { number: 1 } }, {})
    expect(res.ok).toBe(false)
    expect(res.error).toContain('owner/repo')
    expect(client.getIssue).not.toHaveBeenCalled()
  })

  it('get_issue：协议层失败包装为「读取 GitHub issue 失败」', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    client.getIssue.mockRejectedValueOnce(new Error('GitHub 认证失败：请核对访问令牌是否有效且未过期'))
    const connector = new GitHubConnector(() => client)
    const res = await connector.execute({ verb: 'get_issue', args: { number: 42 } }, {})
    expect(res.ok).toBe(false)
    expect(res.error).toContain('读取 GitHub issue 失败')
    expect(res.error).not.toContain(SECRET)
  })

  it('create_issue：缺省仓库兜底 + title/body/labels 透传 + 成功形状 { owner, repo, issue }', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    client.createIssue.mockResolvedValueOnce(issue(7))
    const connector = new GitHubConnector(() => client)
    const res = await connector.execute({
      verb: 'create_issue',
      args: { title: '登录页样式错乱', body: '复现步骤……', labels: ['bug', 'p1'] },
    }, {})
    expect(res.ok).toBe(true)
    expect(client.createIssue).toHaveBeenLastCalledWith('acme', 'main-app', {
      title: '登录页样式错乱',
      body: '复现步骤……',
      labels: ['bug', 'p1'],
    })
    const data = res.data as { owner: string; repo: string; issue: { number: number } }
    expect(data.owner).toBe('acme')
    expect(data.repo).toBe('main-app')
    expect(data.issue.number).toBe(7)
  })

  it('create_issue：缺 title / 非法 labels 与 body 形状在连接器层拦截，不触客户端', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    const connector = new GitHubConnector(() => client)
    const noTitle = await connector.execute({ verb: 'create_issue', args: {} }, {})
    expect(noTitle.ok).toBe(false)
    expect(noTitle.error).toContain('title')
    const badLabels = await connector.execute({ verb: 'create_issue', args: { title: 't', labels: 'bug' } }, {})
    expect(badLabels.ok).toBe(false)
    expect(badLabels.error).toContain('labels')
    const badBody = await connector.execute({ verb: 'create_issue', args: { title: 't', body: 42 } }, {})
    expect(badBody.ok).toBe(false)
    expect(badBody.error).toContain('body')
    expect(client.createIssue).not.toHaveBeenCalled()
  })

  it('create_issue：缺 owner/repo 且无缺省仓库 → 显式报参数缺失', async () => {
    mocks.config = { enabled: true, token: SECRET }
    const client = makeClient()
    const res = await new GitHubConnector(() => client).execute({ verb: 'create_issue', args: { title: 't' } }, {})
    expect(res.ok).toBe(false)
    expect(res.error).toContain('owner/repo')
    expect(client.createIssue).not.toHaveBeenCalled()
  })

  it('create_issue：协议层失败包装为「创建 GitHub issue 失败」（不回显令牌）', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    client.createIssue.mockRejectedValueOnce(new Error('GitHub 请求校验失败（HTTP 422）'))
    const connector = new GitHubConnector(() => client)
    const res = await connector.execute({ verb: 'create_issue', args: { title: 't' } }, {})
    expect(res.ok).toBe(false)
    expect(res.error).toContain('创建 GitHub issue 失败')
    expect(res.error).not.toContain(SECRET)
  })

  it('comment_issue：缺省仓库兜底 + number/body 校验 + 成功形状 { owner, repo, number, comment }', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    client.createIssueComment.mockResolvedValueOnce({
      id: 9001,
      body: '收到，下周修复。',
      url: 'https://github.com/acme/main-app/issues/42#issuecomment-9001',
    })
    const connector = new GitHubConnector(() => client)
    const res = await connector.execute({ verb: 'comment_issue', args: { number: 42, body: '收到，下周修复。' } }, {})
    expect(res.ok).toBe(true)
    expect(client.createIssueComment).toHaveBeenLastCalledWith('acme', 'main-app', 42, '收到，下周修复。')
    const data = res.data as { owner: string; repo: string; number: number; comment: { id: number } }
    expect(data.owner).toBe('acme')
    expect(data.repo).toBe('main-app')
    expect(data.number).toBe(42)
    expect(data.comment.id).toBe(9001)
  })

  it('comment_issue：缺 number / 空 body 在连接器层拦截，不触客户端', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    const connector = new GitHubConnector(() => client)
    const noNumber = await connector.execute({ verb: 'comment_issue', args: { body: 'x' } }, {})
    expect(noNumber.ok).toBe(false)
    expect(noNumber.error).toContain('number')
    const emptyBody = await connector.execute({ verb: 'comment_issue', args: { number: 1, body: '   ' } }, {})
    expect(emptyBody.ok).toBe(false)
    expect(emptyBody.error).toContain('body')
    expect(client.createIssueComment).not.toHaveBeenCalled()
  })

  it('comment_issue：协议层失败包装为「评论 GitHub issue 失败」（不回显令牌）', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    client.createIssueComment.mockRejectedValueOnce(new Error('GitHub 资源不存在（HTTP 404）'))
    const connector = new GitHubConnector(() => client)
    const res = await connector.execute({ verb: 'comment_issue', args: { number: 42, body: 'x' } }, {})
    expect(res.ok).toBe(false)
    expect(res.error).toContain('评论 GitHub issue 失败')
    expect(res.error).not.toContain(SECRET)
  })

  it('list_pulls：缺省仓库兜底、state 缺省 open、透传协议层', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    const connector = new GitHubConnector(() => client)
    const res = await connector.execute({ verb: 'list_pulls', args: {} }, {})
    expect(res.ok).toBe(true)
    expect(client.listPullRequests).toHaveBeenLastCalledWith('acme', 'main-app', 'open', undefined)
    const data = res.data as { owner: string; repo: string; state: string; count: number; hasMore: boolean; pulls: unknown[] }
    expect(data.owner).toBe('acme')
    expect(data.repo).toBe('main-app')
    expect(data.state).toBe('open')
    expect(data.count).toBe(0)
    expect(data.hasMore).toBe(false)
    await connector.execute({ verb: 'list_pulls', args: { owner: 'other', repo: 'repo2', state: 'all', limit: 5 } }, {})
    expect(client.listPullRequests).toHaveBeenLastCalledWith('other', 'repo2', 'all', 5)
  })

  it('list_pulls：缺 owner/repo 且无缺省仓库 → 显式报参数缺失，不触客户端', async () => {
    mocks.config = { enabled: true, token: SECRET }
    const client = makeClient()
    const res = await new GitHubConnector(() => client).execute({ verb: 'list_pulls', args: {} }, {})
    expect(res.ok).toBe(false)
    expect(res.error).toContain('owner/repo')
    expect(client.listPullRequests).not.toHaveBeenCalled()
  })

  it('list_pulls：非法 state 在连接器层拦截，不触客户端', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    const connector = new GitHubConnector(() => client)
    for (const bad of ['bogus', 42, '']) {
      const res = await connector.execute({ verb: 'list_pulls', args: { state: bad } }, {})
      expect(res.ok).toBe(false)
      expect(res.error).toContain('open/closed/all')
    }
    expect(client.listPullRequests).not.toHaveBeenCalled()
  })

  it('get_pull：number 校验（缺省/非正整数）在连接器层拦截', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    const connector = new GitHubConnector(() => client)
    const noNumber = await connector.execute({ verb: 'get_pull', args: {} }, {})
    expect(noNumber.ok).toBe(false)
    expect(noNumber.error).toContain('number')
    const zero = await connector.execute({ verb: 'get_pull', args: { number: 0 } }, {})
    expect(zero.error).toContain('number')
    const frac = await connector.execute({ verb: 'get_pull', args: { number: 1.5 } }, {})
    expect(frac.error).toContain('number')
    expect(client.getPullRequest).not.toHaveBeenCalled()
  })

  it('get_pull：缺省仓库兜底 + 成功形状 { owner, repo, pull }', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    client.getPullRequest.mockResolvedValueOnce(pull(9, { state: 'closed', merged: true }))
    const connector = new GitHubConnector(() => client)
    const res = await connector.execute({ verb: 'get_pull', args: { number: 9 } }, {})
    expect(res.ok).toBe(true)
    expect(client.getPullRequest).toHaveBeenLastCalledWith('acme', 'main-app', 9)
    const data = res.data as { owner: string; repo: string; pull: { number: number; merged: boolean } }
    expect(data.owner).toBe('acme')
    expect(data.repo).toBe('main-app')
    expect(data.pull.number).toBe(9)
    expect(data.pull.merged).toBe(true)
  })

  it('PR 读取协议层失败包装如实（不回显令牌）', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    client.listPullRequests.mockRejectedValueOnce(new Error('GitHub 资源不存在（HTTP 404）'))
    client.getPullRequest.mockRejectedValueOnce(new Error('GitHub 请求超时（15000ms）'))
    const connector = new GitHubConnector(() => client)
    const listRes = await connector.execute({ verb: 'list_pulls', args: {} }, {})
    expect(listRes.ok).toBe(false)
    expect(listRes.error).toBe('读取 GitHub PR 列表失败：GitHub 资源不存在（HTTP 404）')
    expect(listRes.error).not.toContain(SECRET)
    const getRes = await connector.execute({ verb: 'get_pull', args: { number: 9 } }, {})
    expect(getRes.ok).toBe(false)
    expect(getRes.error).toBe('读取 GitHub PR 失败：GitHub 请求超时（15000ms）')
    expect(getRes.error).not.toContain(SECRET)
  })

  it('merge_pull：缺省仓库兜底 + merge_method/commit_title 透传 + 成功形状 { owner, repo, number, result }', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    const connector = new GitHubConnector(() => client)
    const res = await connector.execute({
      verb: 'merge_pull',
      args: { number: 9, merge_method: 'squash', commit_title: 'x' },
    }, {})
    expect(res.ok).toBe(true)
    expect(client.mergePullRequest).toHaveBeenLastCalledWith('acme', 'main-app', 9, { mergeMethod: 'squash', commitTitle: 'x' })
    const data = res.data as { owner: string; repo: string; number: number; result: { sha: string; merged: boolean } }
    expect(data.owner).toBe('acme')
    expect(data.repo).toBe('main-app')
    expect(data.number).toBe(9)
    expect(data.result.merged).toBe(true)
  })

  it('merge_pull：缺省 merge_method/commit_title → 客户端收到空 input', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    const res = await new GitHubConnector(() => client).execute({ verb: 'merge_pull', args: { number: 9 } }, {})
    expect(res.ok).toBe(true)
    expect(client.mergePullRequest).toHaveBeenLastCalledWith('acme', 'main-app', 9, {})
  })

  it('merge_pull：非法 merge_method / commit_title 形状在连接器层拦截，不触客户端', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    const connector = new GitHubConnector(() => client)
    const badMethod = await connector.execute({ verb: 'merge_pull', args: { number: 9, merge_method: 'bogus' } }, {})
    expect(badMethod.ok).toBe(false)
    expect(badMethod.error).toContain('merge/squash/rebase')
    const badTitle = await connector.execute({ verb: 'merge_pull', args: { number: 9, commit_title: 42 } }, {})
    expect(badTitle.ok).toBe(false)
    expect(badTitle.error).toContain('commit_title')
    expect(client.mergePullRequest).not.toHaveBeenCalled()
  })

  it('close_pull/reopen_pull：number 校验 + setIssueState 透传（closed/open）+ 成功形状 { owner, repo, number, issue }', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    const connector = new GitHubConnector(() => client)
    const bad = await connector.execute({ verb: 'close_pull', args: { number: 0 } }, {})
    expect(bad.ok).toBe(false)
    expect(bad.error).toContain('number')
    expect(client.setIssueState).not.toHaveBeenCalled()
    const closed = await connector.execute({ verb: 'close_pull', args: { number: 9 } }, {})
    expect(closed.ok).toBe(true)
    expect(client.setIssueState).toHaveBeenLastCalledWith('acme', 'main-app', 9, 'closed')
    const closedData = closed.data as { owner: string; repo: string; number: number; issue: { number: number } }
    expect(closedData.issue).toBeTruthy()
    const reopened = await connector.execute({ verb: 'reopen_pull', args: { number: 9 } }, {})
    expect(reopened.ok).toBe(true)
    expect(client.setIssueState).toHaveBeenLastCalledWith('acme', 'main-app', 9, 'open')
  })

  it('close_pull：缺 owner/repo 且无缺省仓库 → 显式报参数缺失', async () => {
    mocks.config = { enabled: true, token: SECRET }
    const client = makeClient()
    const res = await new GitHubConnector(() => client).execute({ verb: 'close_pull', args: { number: 9 } }, {})
    expect(res.ok).toBe(false)
    expect(res.error).toContain('owner/repo')
    expect(client.setIssueState).not.toHaveBeenCalled()
  })

  it('merge_pull：协议层失败包装为「合并 GitHub PR 失败」（405 拒绝原因透出，不回显令牌）', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    client.mergePullRequest.mockRejectedValueOnce(new Error('GitHub 拒绝该写操作（HTTP 405）：https://api.github.com/repos/acme/main-app/pulls/9/merge（Pull Request is not mergeable）'))
    const connector = new GitHubConnector(() => client)
    const res = await connector.execute({ verb: 'merge_pull', args: { number: 9 } }, {})
    expect(res.ok).toBe(false)
    expect(res.error).toContain('合并 GitHub PR 失败')
    expect(res.error).toContain('not mergeable')
    expect(res.error).not.toContain(SECRET)
  })
  it('close_issue/reopen_issue：setIssueState 透传（closed/open）+ 成功形状 { owner, repo, number, issue }', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    const connector = new GitHubConnector(() => client)
    const closed = await connector.execute({ verb: 'close_issue', args: { number: 5 } }, {})
    expect(closed.ok).toBe(true)
    expect(client.setIssueState).toHaveBeenLastCalledWith('acme', 'main-app', 5, 'closed')
    const closedData = closed.data as { owner: string; repo: string; number: number; issue: { number: number } }
    expect(closedData.issue).toBeTruthy()
    const reopened = await connector.execute({ verb: 'reopen_issue', args: { number: 5 } }, {})
    expect(reopened.ok).toBe(true)
    expect(client.setIssueState).toHaveBeenLastCalledWith('acme', 'main-app', 5, 'open')
  })

  it('close_issue：缺 owner/repo 且无缺省仓库 / number 非法 → 显式报参数缺失，不触客户端', async () => {
    mocks.config = { enabled: true, token: SECRET }
    const client = makeClient()
    const connector = new GitHubConnector(() => client)
    const noRepo = await connector.execute({ verb: 'close_issue', args: { number: 5 } }, {})
    expect(noRepo.ok).toBe(false)
    expect(noRepo.error).toContain('owner/repo')
    mocks.config = { ...ACCOUNT }
    const bad = await connector.execute({ verb: 'close_issue', args: { number: 0 } }, {})
    expect(bad.ok).toBe(false)
    expect(bad.error).toContain('issue 编号')
    expect(client.setIssueState).not.toHaveBeenCalled()
  })

  it('close_issue：协议层失败包装为「关闭 GitHub issue 失败」（不回显令牌）', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    client.setIssueState.mockRejectedValueOnce(new Error('GitHub 资源不存在（HTTP 404）'))
    const connector = new GitHubConnector(() => client)
    const res = await connector.execute({ verb: 'close_issue', args: { number: 5 } }, {})
    expect(res.ok).toBe(false)
    expect(res.error).toContain('关闭 GitHub issue 失败')
    expect(res.error).not.toContain(SECRET)
  })
  it('凭据卫生：令牌不出现在任何结果/错误消息里', async () => {
    mocks.config = { ...ACCOUNT }
    const client = makeClient()
    client.listRepos.mockRejectedValueOnce(new Error('boom'))
    client.listRepos.mockResolvedValue({ repos: [repo('acme/main-app')], hasMore: false })
    const connector = new GitHubConnector(() => client)
    const results = [
      await connector.execute({ verb: 'list_repos', args: {} }, {}),
      await connector.execute({ verb: 'list_issues', args: {} }, {}),
      await connector.execute({ verb: 'get_issue', args: { number: 1 } }, {}),
      await connector.execute({ verb: 'list_pulls', args: {} }, {}),
      await connector.execute({ verb: 'get_pull', args: { number: 1 } }, {}),
      await connector.execute({ verb: 'merge_pull', args: { number: 9 } }, {}),
      await connector.execute({ verb: 'close_pull', args: { number: 9 } }, {}),
      await connector.execute({ verb: 'close_issue', args: { number: 5 } }, {}),
    ]
    for (const res of results) {
      expect(JSON.stringify(res)).not.toContain(SECRET)
    }
  })
})
