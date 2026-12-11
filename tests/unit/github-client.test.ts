/**
 * GitHubClient 测试（inc-48）
 *
 * 【这个测试守的是什么】
 * 协议层纪律：URL 构造（api.github.com 根 + 查询参数序）、Bearer 令牌只进
 * Authorization 头（绝不进 URL 与错误消息）、owner/repo 校验（空/含斜杠拒绝、
 * percent-encoding 安全）、issue 编号正整数校验、state 白名单、per_page 钳制
 * （[1,100]，非数回缺省 30）、状态码纪律（401 固定文案 / 403 区分速率限制与
 * 拒绝访问 / 404 / 422 / 其它 HTTP）、有界读体（content-length 预检拒绝）、
 * 响应形状校验（列表期望数组、详情期望对象、非法 JSON 显式失败）、
 * Link 头 rel="next" → hasMore 如实声明、PR 混入 isPullRequest 标注、
 * 超时与连接失败如实文案、写入路径 v1（inc-51）：createIssue/createIssueComment
 * 的 POST 纪律（URL/JSON 体/Authorization）、title/body/number 校验（不发请求即拒）、
 * 写路径 422 字段级原因提取（有界读、解析失败兜底、绝不回显令牌）、评论条目收窄映射、
 * PR 写入（inc-56）：setIssueState/mergePullRequest 的 PATCH/PUT 纪律、state 与 merge_method
 * 白名单、编号正整数校验、405 拒绝原因提取、合并结果映射（sha/merged/message）。
 * fetchImpl 注入、真实 Response 对象回放状态码与流，全程无真实网络。
 */
import { describe, expect, it } from 'vitest'
import {
  GitHubClient,
  type GitHubClientOptions,
  type GitHubFetch,
  type GitHubIssueState,
  type GitHubIssueStateTarget,
  type GitHubMergeMethod,
  type GitHubPrState,
} from '../../electron/connector/github/GitHubClient'

const TOKEN = 'ghp_test-token-abc123'
const BEARER = 'Bearer ' + TOKEN

interface CapturedCall {
  url: string
  init: RequestInit
}

function capturingFetch(
  impl: (url: string, init: RequestInit) => Response | Promise<Response>,
): { calls: CapturedCall[]; fetchImpl: GitHubFetch } {
  const calls: CapturedCall[] = []
  const fetchImpl: GitHubFetch = async (url, init) => {
    calls.push({ url, init })
    return impl(url, init)
  }
  return { calls, fetchImpl }
}

function clientWith(fetchImpl: GitHubFetch, overrides: Partial<GitHubClientOptions> = {}): GitHubClient {
  return new GitHubClient({ token: TOKEN, fetchImpl, ...overrides })
}

/** 构造仓库 JSON 样例（GitHub API 原始字段名） */
function repoRaw(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    full_name: 'octocat/hello-world',
    name: 'hello-world',
    owner: { login: 'octocat' },
    description: 'My first repository',
    html_url: 'https://github.com/octocat/hello-world',
    private: false,
    fork: false,
    language: 'TypeScript',
    open_issues_count: 3,
    stargazers_count: 7,
    updated_at: '2026-12-01T00:00:00Z',
    ...overrides,
  }
}

/** 构造 issue JSON 样例（GitHub API 原始字段名） */
function issueRaw(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    number: 42,
    title: '登录页样式错乱',
    state: 'open',
    user: { login: 'reporter' },
    created_at: '2026-11-30T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    comments: 5,
    html_url: 'https://github.com/octocat/hello-world/issues/42',
    labels: [{ name: 'bug' }, { name: 'P1' }],
    body: '复现步骤……',
    ...overrides,
  }
}

/** 构造 PR JSON 样例（GitHub API 原始字段名） */
function pullRaw(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    number: 9,
    title: 'feat: 深色模式',
    state: 'open',
    draft: false,
    merged: false,
    user: { login: 'dev' },
    created_at: '2026-12-05T00:00:00Z',
    updated_at: '2026-12-08T00:00:00Z',
    comments: 2,
    html_url: 'https://github.com/octocat/hello-world/pull/9',
    labels: [{ name: 'enhancement' }],
    body: '改动说明……',
    head: { ref: 'feat/dark-mode' },
    base: { ref: 'main' },
    additions: 120,
    deletions: 8,
    changed_files: 6,
    ...overrides,
  }
}

describe('GitHubClient.listRepos', () => {
  it('请求纪律：URL/查询序/GET/Bearer/Accept，令牌不入 URL，字段收窄映射', async () => {
    const { calls, fetchImpl } = capturingFetch(async () =>
      new Response(JSON.stringify([repoRaw()]), { status: 200 }),
    )
    const page = await clientWith(fetchImpl).listRepos()
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://api.github.com/user/repos?per_page=30&sort=updated')
    expect(calls[0].init.method).toBe('GET')
    const headers = calls[0].init.headers as Record<string, string>
    expect(headers.Authorization).toBe(BEARER)
    expect(headers.Accept).toBe('application/vnd.github+json')
    expect(headers['X-GitHub-Api-Version']).toBe('2022-11-28')
    expect(calls[0].url).not.toContain(TOKEN)
    expect(page.hasMore).toBe(false)
    expect(page.repos).toHaveLength(1)
    expect(page.repos[0]).toEqual({
      fullName: 'octocat/hello-world',
      name: 'hello-world',
      owner: 'octocat',
      description: 'My first repository',
      url: 'https://github.com/octocat/hello-world',
      isPrivate: false,
      isFork: false,
      language: 'TypeScript',
      stars: 7,
      openIssues: 3,
      updatedAt: '2026-12-01T00:00:00Z',
    })
  })

  it('per_page 钳制：超 100 → 100、小于 1 → 1、小数向下取整、非数回缺省 30', async () => {
    const a = capturingFetch(async () => new Response('[]', { status: 200 }))
    await clientWith(a.fetchImpl).listRepos(500)
    expect(a.calls[0].url).toContain('per_page=100')

    const b = capturingFetch(async () => new Response('[]', { status: 200 }))
    await clientWith(b.fetchImpl).listRepos(0)
    expect(b.calls[0].url).toContain('per_page=1')

    const c = capturingFetch(async () => new Response('[]', { status: 200 }))
    await clientWith(c.fetchImpl).listRepos(2.7)
    expect(c.calls[0].url).toContain('per_page=2')

    const d = capturingFetch(async () => new Response('[]', { status: 200 }))
    await clientWith(d.fetchImpl).listRepos(Number.NaN)
    expect(d.calls[0].url).toContain('per_page=30')
  })

  it('hasMore：Link 头含 rel="next" → true', async () => {
    const { fetchImpl } = capturingFetch(async () =>
      new Response('[]', {
        status: 200,
        headers: {
          link: '<https://api.github.com/user/repos?page=2>; rel="next", <https://api.github.com/user/repos?page=5>; rel="last"',
        },
      }),
    )
    const page = await clientWith(fetchImpl).listRepos()
    expect(page.hasMore).toBe(true)
  })

  it('响应形状：非数组显式失败；条目缺必填字段显式失败', async () => {
    const obj = capturingFetch(async () => new Response('{}', { status: 200 }))
    await expect(clientWith(obj.fetchImpl).listRepos()).rejects.toThrow('期望数组')

    const bad = capturingFetch(async () =>
      new Response(JSON.stringify([{ name: 'x' }]), { status: 200 }),
    )
    await expect(clientWith(bad.fetchImpl).listRepos()).rejects.toThrow('缺少必填字段')
  })
})

describe('GitHubClient.listIssues', () => {
  it('URL/state 缺省/PR 混入 isPullRequest 标注/labels 收窄', async () => {
    const { calls, fetchImpl } = capturingFetch(async () =>
      new Response(JSON.stringify([issueRaw(), issueRaw({ number: 43, pull_request: { url: 'https://api.github.com/repos/octocat/hello-world/pulls/43' } })]), {
        status: 200,
      }),
    )
    const page = await clientWith(fetchImpl).listIssues('octocat', 'hello-world')
    expect(calls[0].url).toBe('https://api.github.com/repos/octocat/hello-world/issues?state=open&per_page=30')
    expect(page.issues).toHaveLength(2)
    expect(page.issues[0].isPullRequest).toBe(false)
    expect(page.issues[1].isPullRequest).toBe(true)
    expect(page.issues[0].labels).toEqual(['bug', 'P1'])
    expect(page.issues[0].author).toBe('reporter')
    expect(page.issues[0].comments).toBe(5)
    expect(page.issues[0].body).toBe('复现步骤……')
  })

  it('state 透传与白名单：closed/all 放行，非法值拒绝且不发请求', async () => {
    const ok = capturingFetch(async () => new Response('[]', { status: 200 }))
    await clientWith(ok.fetchImpl).listIssues('o', 'r', 'closed' as GitHubIssueState)
    expect(ok.calls[0].url).toContain('state=closed')

    const bad = capturingFetch(async () => new Response('[]', { status: 200 }))
    await expect(
      clientWith(bad.fetchImpl).listIssues('o', 'r', 'bogus' as GitHubIssueState),
    ).rejects.toThrow('open/closed/all')
    expect(bad.calls).toHaveLength(0)
  })

  it('owner/repo 校验：空或含斜杠拒绝且不发请求；特殊字符 percent-encoding', async () => {
    const { calls, fetchImpl } = capturingFetch(async () => new Response('[]', { status: 200 }))
    const client = clientWith(fetchImpl)
    await expect(client.listIssues('', 'r')).rejects.toThrow('owner 不能为空')
    await expect(client.listIssues('o', '  ')).rejects.toThrow('repo 不能为空')
    await expect(client.listIssues('a/b', 'r')).rejects.toThrow('不能包含 /')
    expect(calls).toHaveLength(0)

    await client.listIssues('my team', 'repo+1')
    expect(calls[0].url).toContain('repos/my%20team/repo%2B1/issues')
  })

  it('响应形状：非数组显式失败', async () => {
    const { fetchImpl } = capturingFetch(async () => new Response('{}', { status: 200 }))
    await expect(clientWith(fetchImpl).listIssues('o', 'r')).rejects.toThrow('期望数组')
  })
})

describe('GitHubClient.getIssue', () => {
  it('详情：URL/编号/字段映射', async () => {
    const { calls, fetchImpl } = capturingFetch(async () =>
      new Response(JSON.stringify(issueRaw()), { status: 200 }),
    )
    const issue = await clientWith(fetchImpl).getIssue('octocat', 'hello-world', 42)
    expect(calls[0].url).toBe('https://api.github.com/repos/octocat/hello-world/issues/42')
    expect(issue.number).toBe(42)
    expect(issue.title).toBe('登录页样式错乱')
    expect(issue.state).toBe('open')
    expect(issue.isPullRequest).toBe(false)
    expect(issue.labels).toEqual(['bug', 'P1'])
  })

  it('编号校验：非正整数拒绝且不发请求', async () => {
    const { calls, fetchImpl } = capturingFetch(async () => new Response('{}', { status: 200 }))
    const client = clientWith(fetchImpl)
    await expect(client.getIssue('o', 'r', 0)).rejects.toThrow('正整数')
    await expect(client.getIssue('o', 'r', -1)).rejects.toThrow('正整数')
    await expect(client.getIssue('o', 'r', 1.5)).rejects.toThrow('正整数')
    expect(calls).toHaveLength(0)
  })

  it('响应形状：数组/空响应显式失败；条目缺必填字段显式失败', async () => {
    const arr = capturingFetch(async () => new Response('[]', { status: 200 }))
    await expect(clientWith(arr.fetchImpl).getIssue('o', 'r', 1)).rejects.toThrow('期望对象')

    const bad = capturingFetch(async () =>
      new Response(JSON.stringify({ title: 'x' }), { status: 200 }),
    )
    await expect(clientWith(bad.fetchImpl).getIssue('o', 'r', 1)).rejects.toThrow('缺少必填字段')
  })
})

describe('GitHubClient PR 读取（inc-55）', () => {
  it('listPullRequests：URL/查询序/GET/Bearer，state 缺省 open，字段收窄映射', async () => {
    const { calls, fetchImpl } = capturingFetch(async () =>
      new Response(JSON.stringify([pullRaw()]), { status: 200 }),
    )
    const page = await clientWith(fetchImpl).listPullRequests('octocat', 'hello-world')
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://api.github.com/repos/octocat/hello-world/pulls?state=open&per_page=30')
    expect(calls[0].init.method).toBe('GET')
    const headers = calls[0].init.headers as Record<string, string>
    expect(headers.Authorization).toBe(BEARER)
    expect(headers.Accept).toBe('application/vnd.github+json')
    expect(calls[0].url).not.toContain(TOKEN)
    expect(page.hasMore).toBe(false)
    expect(page.pulls).toHaveLength(1)
    expect(page.pulls[0]).toEqual({
      number: 9,
      title: 'feat: 深色模式',
      state: 'open',
      merged: false,
      draft: false,
      author: 'dev',
      createdAt: '2026-12-05T00:00:00Z',
      updatedAt: '2026-12-08T00:00:00Z',
      comments: 2,
      url: 'https://github.com/octocat/hello-world/pull/9',
      labels: ['enhancement'],
      body: '改动说明……',
      head: 'feat/dark-mode',
      base: 'main',
      additions: 120,
      deletions: 8,
      changedFiles: 6,
    })
  })

  it('listPullRequests：state/limit 透传与白名单：all 放行，非法值拒绝且不发请求', async () => {
    const ok = capturingFetch(async () => new Response('[]', { status: 200 }))
    await clientWith(ok.fetchImpl).listPullRequests('o', 'r', 'all', 5)
    expect(ok.calls[0].url).toContain('state=all&per_page=5')

    const bad = capturingFetch(async () => new Response('[]', { status: 200 }))
    await expect(
      clientWith(bad.fetchImpl).listPullRequests('o', 'r', 'opened' as GitHubPrState),
    ).rejects.toThrow('open/closed/all')
    expect(bad.calls).toHaveLength(0)
  })

  it('listPullRequests：Link 头 rel="next" → hasMore 如实', async () => {
    const { calls, fetchImpl } = capturingFetch(async () =>
      new Response(JSON.stringify([pullRaw()]), {
        status: 200,
        headers: { link: '<https://api.github.com/repositories/1/pulls?per_page=5&page=2>; rel="next"' },
      }),
    )
    const page = await clientWith(fetchImpl).listPullRequests('octocat', 'hello-world', 'open', 5)
    expect(calls[0].url).toContain('state=open&per_page=5')
    expect(page.hasMore).toBe(true)
  })

  it('listPullRequests：非数组响应显式失败', async () => {
    const { fetchImpl } = capturingFetch(async () => new Response('{}', { status: 200 }))
    await expect(clientWith(fetchImpl).listPullRequests('o', 'r')).rejects.toThrow('期望数组')
  })

  it('getPullRequest：URL 与 merged 如实映射（state=closed 也透出 merged:true）', async () => {
    const { calls, fetchImpl } = capturingFetch(async () =>
      new Response(JSON.stringify(pullRaw({ state: 'closed', merged: true })), { status: 200 }),
    )
    const pull = await clientWith(fetchImpl).getPullRequest('octocat', 'hello-world', 9)
    expect(calls[0].url).toBe('https://api.github.com/repos/octocat/hello-world/pulls/9')
    expect(pull.state).toBe('closed')
    expect(pull.merged).toBe(true)
    expect(pull.draft).toBe(false)
  })

  it('getPullRequest：编号非正整数拒绝不发请求；数组/缺必填字段显式失败', async () => {
    const { calls, fetchImpl } = capturingFetch(async () =>
      new Response(JSON.stringify(pullRaw()), { status: 200 }),
    )
    const client = clientWith(fetchImpl)
    await expect(client.getPullRequest('o', 'r', 0)).rejects.toThrow('正整数')
    await expect(client.getPullRequest('o', 'r', 1.5)).rejects.toThrow('正整数')
    expect(calls).toHaveLength(0)

    const arr = capturingFetch(async () => new Response('[]', { status: 200 }))
    await expect(clientWith(arr.fetchImpl).getPullRequest('o', 'r', 1)).rejects.toThrow('期望对象')

    const missing = capturingFetch(async () =>
      new Response(JSON.stringify({ title: 'x' }), { status: 200 }),
    )
    await expect(clientWith(missing.fetchImpl).getPullRequest('o', 'r', 1)).rejects.toThrow('缺少必填字段')
  })
})

describe('GitHubClient PR 写入（inc-56）', () => {
  it('setIssueState：PATCH/URL/JSON 体/Authorization，令牌不入 URL，响应收窄映射', async () => {
    const { calls, fetchImpl } = capturingFetch(async () =>
      new Response(JSON.stringify(issueRaw({ state: 'closed' })), { status: 200 }),
    )
    const issue = await clientWith(fetchImpl).setIssueState('octocat', 'hello-world', 42, 'closed')
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://api.github.com/repos/octocat/hello-world/issues/42')
    expect(calls[0].init.method).toBe('PATCH')
    const headers = calls[0].init.headers as Record<string, string>
    expect(headers.Authorization).toBe(BEARER)
    expect(calls[0].url).not.toContain(TOKEN)
    const body = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>
    expect(body).toEqual({ state: 'closed' })
    expect(issue.number).toBe(42)
    expect(issue.state).toBe('closed')
  })

  it('setIssueState：state 白名单与编号校验（不发请求即拒）', async () => {
    const { calls, fetchImpl } = capturingFetch(async () => new Response('{}', { status: 200 }))
    const client = clientWith(fetchImpl)
    await expect(client.setIssueState('o', 'r', 1, 'bogus' as GitHubIssueStateTarget)).rejects.toThrow('open/closed')
    await expect(client.setIssueState('o', 'r', 0, 'closed')).rejects.toThrow('正整数')
    expect(calls).toHaveLength(0)
  })

  it('setIssueState：响应形状非对象显式失败', async () => {
    const { fetchImpl } = capturingFetch(async () => new Response('[]', { status: 200 }))
    await expect(clientWith(fetchImpl).setIssueState('o', 'r', 1, 'closed')).rejects.toThrow('期望对象')
  })

  it('mergePullRequest：PUT/URL/缺省空体/Authorization，合并结果映射（sha/merged/message）', async () => {
    const { calls, fetchImpl } = capturingFetch(async () =>
      new Response(JSON.stringify({ sha: 'abc1234def567', merged: true, message: 'Merge successful' }), { status: 200 }),
    )
    const result = await clientWith(fetchImpl).mergePullRequest('octocat', 'hello-world', 9)
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://api.github.com/repos/octocat/hello-world/pulls/9/merge')
    expect(calls[0].init.method).toBe('PUT')
    const headers = calls[0].init.headers as Record<string, string>
    expect(headers.Authorization).toBe(BEARER)
    expect(calls[0].url).not.toContain(TOKEN)
    const body = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>
    expect(body).toEqual({})
    expect(result).toEqual({ sha: 'abc1234def567', merged: true, message: 'Merge successful' })
  })

  it('mergePullRequest：merge_method/commit_title 透传（trim）与白名单拒绝', async () => {
    const { calls, fetchImpl } = capturingFetch(async () =>
      new Response(JSON.stringify({ sha: 'abc1234', merged: true }), { status: 200 }),
    )
    await clientWith(fetchImpl).mergePullRequest('o', 'r', 9, { mergeMethod: 'squash', commitTitle: ' feat: x ' })
    const body = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>
    expect(body.merge_method).toBe('squash')
    expect(body.commit_title).toBe('feat: x')

    const bad = capturingFetch(async () =>
      new Response(JSON.stringify({ sha: 'abc1234', merged: true }), { status: 200 }),
    )
    await expect(
      clientWith(bad.fetchImpl).mergePullRequest('o', 'r', 9, { mergeMethod: 'squash squash' as GitHubMergeMethod }),
    ).rejects.toThrow('merge/squash/rebase')
    expect(bad.calls).toHaveLength(0)
  })

  it('mergePullRequest：编号校验与响应缺 sha 显式失败', async () => {
    const { calls, fetchImpl } = capturingFetch(async () => new Response('{}', { status: 200 }))
    await expect(clientWith(fetchImpl).mergePullRequest('o', 'r', 0)).rejects.toThrow('正整数')
    expect(calls).toHaveLength(0)

    const noSha = capturingFetch(async () => new Response(JSON.stringify({ merged: true }), { status: 200 }))
    await expect(clientWith(noSha.fetchImpl).mergePullRequest('o', 'r', 9)).rejects.toThrow('缺少必填字段（sha）')
  })

  it('mergePullRequest：405 拒绝（冲突/检查未过/分支保护）有界读体透出原因，不回显令牌', async () => {
    const { fetchImpl } = capturingFetch(async () =>
      new Response(JSON.stringify({ message: 'Pull Request is not mergeable' }), { status: 405 }),
    )
    let message = ''
    try {
      await clientWith(fetchImpl).mergePullRequest('octocat', 'hello-world', 9)
    } catch (e) {
      message = e instanceof Error ? e.message : String(e)
    }
    expect(message).toContain('HTTP 405')
    expect(message).toContain('Pull Request is not mergeable')
    expect(message).not.toContain(TOKEN)
  })
})
describe('GitHubClient 状态码与错误纪律', () => {
  it('401：固定文案，不回显服务器文本，不泄露令牌', async () => {
    const { fetchImpl } = capturingFetch(async () =>
      new Response('server secret detail', { status: 401 }),
    )
    const err = await clientWith(fetchImpl).listRepos().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toBe('GitHub 认证失败：请核对访问令牌是否有效且未过期')
    expect((err as Error).message).not.toContain('server secret detail')
    expect((err as Error).message).not.toContain(TOKEN)
    expect((err as Error).message).not.toContain(BEARER)
  })

  it('403：剩余配额 0 → 速率限制文案（含重置时间）；普通 403 → 拒绝访问', async () => {
    const limited = capturingFetch(async () =>
      new Response(null, {
        status: 403,
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1893456000' },
      }),
    )
    await expect(clientWith(limited.fetchImpl).listRepos()).rejects.toThrow('速率限制已耗尽')
    await expect(clientWith(limited.fetchImpl).listRepos()).rejects.toThrow('2030-01-01T00:00:00.000Z')

    const denied = capturingFetch(async () => new Response(null, { status: 403 }))
    await expect(clientWith(denied.fetchImpl).listRepos()).rejects.toThrow('拒绝访问（HTTP 403）')
  })

  it('404/422/500：各状态码显式报错', async () => {
    const c404 = capturingFetch(async () => new Response(null, { status: 404 }))
    await expect(clientWith(c404.fetchImpl).listRepos()).rejects.toThrow('资源不存在（HTTP 404）')
    const c422 = capturingFetch(async () => new Response(null, { status: 422 }))
    await expect(clientWith(c422.fetchImpl).listRepos()).rejects.toThrow('校验失败（HTTP 422）')
    const c500 = capturingFetch(async () => new Response(null, { status: 500 }))
    await expect(clientWith(c500.fetchImpl).listRepos()).rejects.toThrow('HTTP 500')
  })

  it('超时：AbortSignal.timeout 触发，如实报超时文案', async () => {
    const fetchImpl: GitHubFetch = (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const err = new Error('signal aborted')
          err.name = 'TimeoutError'
          reject(err)
        })
      })
    const client = new GitHubClient({ token: TOKEN, timeoutMs: 50, fetchImpl })
    await expect(client.listRepos()).rejects.toThrow('GitHub 请求超时（50ms）')
  })

  it('AbortError 同样按超时文案处理', async () => {
    const fetchImpl: GitHubFetch = async () => {
      const err = new Error('aborted')
      err.name = 'AbortError'
      throw err
    }
    await expect(clientWith(fetchImpl).listRepos()).rejects.toThrow('GitHub 请求超时（15000ms）')
  })

  it('连接失败：TypeError 如实带原始消息', async () => {
    const { fetchImpl } = capturingFetch(async () => {
      throw new TypeError('fetch failed')
    })
    await expect(clientWith(fetchImpl).listRepos()).rejects.toThrow('GitHub 请求失败：fetch failed')
  })

  it('非法 JSON：显式报不是合法 JSON', async () => {
    const { fetchImpl } = capturingFetch(async () =>
      new Response('<html>not json</html>', { status: 200 }),
    )
    await expect(clientWith(fetchImpl).listRepos()).rejects.toThrow('不是合法 JSON')
  })

  it('有界读体：content-length 超限在读取前即拒', async () => {
    const { fetchImpl } = capturingFetch(async () =>
      new Response(null, { status: 200, headers: { 'content-length': '999' } }),
    )
    const client = new GitHubClient({ token: TOKEN, maxResponseBytes: 10, fetchImpl })
    await expect(client.listRepos()).rejects.toThrow('仓库列表响应超过大小上限 10 字节')
  })
})

describe('GitHubClient 构造纪律', () => {
  it('缺令牌：显式抛错', () => {
    expect(() => new GitHubClient({ token: '' })).toThrow('需要访问令牌')
    expect(() => new GitHubClient({ token: '   ' })).toThrow('需要访问令牌')
  })
})

describe('GitHubClient.createIssue（inc-51 写入路径）', () => {
  it('请求纪律：POST/URL/JSON 体/Authorization/Content-Type，令牌不入 URL，title trim，body/labels 透传，响应收窄映射', async () => {
    const { calls, fetchImpl } = capturingFetch(async () =>
      new Response(JSON.stringify(issueRaw()), { status: 201 }),
    )
    const issue = await clientWith(fetchImpl).createIssue('octocat', 'hello-world', {
      title: '  登录页样式错乱  ',
      body: '复现步骤……',
      labels: [' bug ', 'P1'],
    })
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://api.github.com/repos/octocat/hello-world/issues')
    expect(calls[0].init.method).toBe('POST')
    const headers = calls[0].init.headers as Record<string, string>
    expect(headers.Authorization).toBe(BEARER)
    expect(headers.Accept).toBe('application/vnd.github+json')
    expect(headers['Content-Type']).toBe('application/json')
    expect(headers['X-GitHub-Api-Version']).toBe('2022-11-28')
    expect(calls[0].url).not.toContain(TOKEN)
    const body = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>
    expect(body.title).toBe('登录页样式错乱')
    expect(body.body).toBe('复现步骤……')
    expect(body.labels).toEqual(['bug', 'P1'])
    expect(issue.number).toBe(42)
    expect(issue.title).toBe('登录页样式错乱')
    expect(issue.isPullRequest).toBe(false)
  })

  it('title 空/纯空白 → 显式失败，不发请求', async () => {
    const { calls, fetchImpl } = capturingFetch(async () => new Response('{}', { status: 200 }))
    await expect(clientWith(fetchImpl).createIssue('o', 'r', { title: '   ' })).rejects.toThrow('标题不能为空')
    await expect(clientWith(fetchImpl).createIssue('o', 'r', { title: '' })).rejects.toThrow('标题不能为空')
    expect(calls).toHaveLength(0)
  })

  it('labels 非法形状（含非字符串）→ 显式失败，不发请求', async () => {
    const { calls, fetchImpl } = capturingFetch(async () => new Response('{}', { status: 200 }))
    await expect(
      clientWith(fetchImpl).createIssue('o', 'r', { title: 't', labels: ['ok', 42] as unknown as string[] }),
    ).rejects.toThrow('非空字符串数组')
    expect(calls).toHaveLength(0)
  })

  it('body/labels 缺省 → 请求体只有 title 键', async () => {
    const { calls, fetchImpl } = capturingFetch(async () =>
      new Response(JSON.stringify(issueRaw()), { status: 201 }),
    )
    await clientWith(fetchImpl).createIssue('o', 'r', { title: 't' })
    const body = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>
    expect(Object.keys(body)).toEqual(['title'])
  })

  it('owner/repo 校验与读路径一致（空/含斜杠拒绝）', async () => {
    const { calls, fetchImpl } = capturingFetch(async () => new Response('{}', { status: 200 }))
    await expect(clientWith(fetchImpl).createIssue('', 'r', { title: 't' })).rejects.toThrow('不能为空')
    await expect(clientWith(fetchImpl).createIssue('a/b', 'r', { title: 't' })).rejects.toThrow('不能包含 /')
    expect(calls).toHaveLength(0)
  })

  it('写路径 422：有界读体提取字段级原因，绝不回显令牌', async () => {
    const { fetchImpl } = capturingFetch(async () =>
      new Response(JSON.stringify({
        message: 'Validation Failed',
        errors: [{ resource: 'Issue', field: 'labels', code: 'custom', message: 'Label does not exist' }],
      }), { status: 422 }),
    )
    let message = ''
    try {
      await clientWith(fetchImpl).createIssue('octocat', 'hello-world', { title: 't', labels: ['nope'] })
    } catch (e) {
      message = e instanceof Error ? e.message : String(e)
    }
    expect(message).toContain('HTTP 422')
    expect(message).toContain('Validation Failed')
    expect(message).toContain('labels：Label does not exist')
    expect(message).not.toContain(TOKEN)
  })

  it('写路径 422 体非法 JSON → 兜底通用文案', async () => {
    const { fetchImpl } = capturingFetch(async () => new Response('not-json', { status: 422 }))
    await expect(
      clientWith(fetchImpl).createIssue('octocat', 'hello-world', { title: 't' }),
    ).rejects.toThrow('GitHub 请求校验失败（HTTP 422）')
  })

  it('响应形状：非对象显式失败；条目缺必填字段显式失败', async () => {
    const arr = capturingFetch(async () => new Response('[]', { status: 201 }))
    await expect(clientWith(arr.fetchImpl).createIssue('o', 'r', { title: 't' })).rejects.toThrow('期望对象')
    const bad = capturingFetch(async () => new Response(JSON.stringify({ title: 'x' }), { status: 201 }))
    await expect(clientWith(bad.fetchImpl).createIssue('o', 'r', { title: 't' })).rejects.toThrow('缺少必填字段')
  })
})

describe('GitHubClient.createIssueComment（inc-51 写入路径）', () => {
  it('请求纪律：POST .../issues/42/comments，body trim，评论收窄映射，令牌不入 URL', async () => {
    const { calls, fetchImpl } = capturingFetch(async () =>
      new Response(JSON.stringify({
        id: 9001,
        user: { login: 'reviewer' },
        created_at: '2026-12-09T00:00:00Z',
        body: '收到，下周修复。',
        html_url: 'https://github.com/octocat/hello-world/issues/42#issuecomment-9001',
      }), { status: 201 }),
    )
    const comment = await clientWith(fetchImpl).createIssueComment('octocat', 'hello-world', 42, '  收到，下周修复。  ')
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://api.github.com/repos/octocat/hello-world/issues/42/comments')
    expect(calls[0].init.method).toBe('POST')
    const body = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>
    expect(body.body).toBe('收到，下周修复。')
    expect(comment).toEqual({
      id: 9001,
      author: 'reviewer',
      createdAt: '2026-12-09T00:00:00Z',
      body: '收到，下周修复。',
      url: 'https://github.com/octocat/hello-world/issues/42#issuecomment-9001',
    })
    expect(calls[0].url).not.toContain(TOKEN)
  })

  it('body 空/纯空白 → 显式失败，不发请求', async () => {
    const { calls, fetchImpl } = capturingFetch(async () => new Response('{}', { status: 200 }))
    await expect(clientWith(fetchImpl).createIssueComment('o', 'r', 1, '  ')).rejects.toThrow('正文不能为空')
    expect(calls).toHaveLength(0)
  })

  it('number 非正整数 → 显式失败，不发请求', async () => {
    const { calls, fetchImpl } = capturingFetch(async () => new Response('{}', { status: 200 }))
    await expect(clientWith(fetchImpl).createIssueComment('o', 'r', 0, 'x')).rejects.toThrow('正整数')
    await expect(clientWith(fetchImpl).createIssueComment('o', 'r', 1.5, 'x')).rejects.toThrow('正整数')
    expect(calls).toHaveLength(0)
  })

  it('写路径 404 → 仓库/issue 可能不存在归因与读路径一致', async () => {
    const { fetchImpl } = capturingFetch(async () => new Response('Not Found', { status: 404 }))
    await expect(
      clientWith(fetchImpl).createIssueComment('octocat', 'hello-world', 42, 'x'),
    ).rejects.toThrow('GitHub 资源不存在（HTTP 404）')
  })

  it('评论条目缺必填字段 → 显式失败', async () => {
    const { fetchImpl } = capturingFetch(async () =>
      new Response(JSON.stringify({ id: 1 }), { status: 201 }),
    )
    await expect(
      clientWith(fetchImpl).createIssueComment('o', 'r', 1, 'x'),
    ).rejects.toThrow('缺少必填字段')
  })
})
