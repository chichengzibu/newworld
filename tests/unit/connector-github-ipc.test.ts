/**
 * connector:github IPC 测试（inc-49）
 *
 * 守的是「令牌脱敏 + 保存合并 + 测试不回显」三条安全底线：
 *   · get/save 回渲染端一律脱敏（hasToken/configured 标志），明文令牌不出主进程；
 *   · 账号字段编辑留空令牌时保留已存令牌；仅开关保存不清空账号（防误删凭据）；
 *   · test 只回可访问仓库数，失败如实回显原因且不回显令牌；半套账号失败关闭。
 *
 * GitHubClient 模块级 mock（test 用例不触真实网络）；GitHubConfigStore 用真实现
 * （TEST_USER_DATA 每用例清空，验证真实加密落盘与脱敏链路）。
 */
import { ipcMain } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GitHubConfigStore } from '../../electron/connector/GitHubConfigStore'
import { registerConnectorConfigIpc } from '../../electron/ipc/connector-config'

const githubMocks = vi.hoisted(() => ({
  ctors: [] as Array<Record<string, unknown>>,
  listRepos: vi.fn(),
}))

vi.mock('../../electron/connector/github/GitHubClient', () => ({
  GitHubClient: class MockGitHubClient {
    constructor(opts: Record<string, unknown>) {
      githubMocks.ctors.push(opts)
    }
    listRepos(limit?: number): Promise<unknown> {
      return githubMocks.listRepos(limit)
    }
  },
}))

describe('connector:github IPC', () => {
  beforeEach(() => {
    vi.mocked(ipcMain.handle).mockClear()
    githubMocks.ctors.length = 0
    githubMocks.listRepos.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function register() {
    ;(GitHubConfigStore as unknown as { instance: unknown }).instance = undefined
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
    registerConnectorConfigIpc({ log } as never)
    const invoke = (channel: string, ...args: unknown[]): unknown => {
      const call = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channel)
      if (!call) throw new Error('missing IPC handler: ' + channel)
      return (call[1] as (event: unknown, ...args: unknown[]) => unknown)({}, ...args)
    }
    return { invoke, log }
  }

  it('get 脱敏：不回明文令牌，只回 hasToken / configured 标志', async () => {
    const { invoke } = register()
    await invoke('connector:github:set', {
      token: 'TOP-SECRET-GITHUB-TOKEN',
      label: '测试 GitHub',
      defaultOwner: 'acme',
      defaultRepo: 'main-app',
    })
    const got = (await invoke('connector:github:get')) as {
      success: boolean
      data: Record<string, unknown>
    }
    expect(got.success).toBe(true)
    expect(got.data).not.toHaveProperty('token')
    expect(got.data).toMatchObject({
      label: '测试 GitHub',
      defaultOwner: 'acme',
      defaultRepo: 'main-app',
      hasToken: true,
      configured: true,
    })
  })

  it('get 未配置：configured=false，hasToken=false', async () => {
    const { invoke } = register()
    const got = (await invoke('connector:github:get')) as { success: boolean; data: Record<string, unknown> }
    expect(got.success).toBe(true)
    expect(got.data).toMatchObject({ hasToken: false, configured: false })
  })

  it('set 令牌合并：留空保留已存令牌，新值替换；仅开关保存不清空账号', async () => {
    const { invoke } = register()
    const store = GitHubConfigStore.getInstance()
    await invoke('connector:github:set', { token: 'OLD-TOKEN' })
    expect(store.get().token).toBe('OLD-TOKEN')
    // 账号字段编辑但令牌留空 → 保留 OLD-TOKEN
    await invoke('connector:github:set', { label: '新标签', defaultOwner: 'acme' })
    expect(store.get().token).toBe('OLD-TOKEN')
    expect(store.get().label).toBe('新标签')
    expect(store.get().defaultOwner).toBe('acme')
    // 完整账号编辑 + 新令牌 → 替换（与面板保存流一致：表单永远发全量非空字段）
    await invoke('connector:github:set', { token: 'NEW-TOKEN', label: '新标签', defaultOwner: 'acme' })
    expect(store.get().token).toBe('NEW-TOKEN')
    // 仅开关保存（无账号字段）→ 账号与凭据完整保留
    await invoke('connector:github:set', { enabled: false })
    expect(store.get()).toMatchObject({
      enabled: false,
      token: 'NEW-TOKEN',
      label: '新标签',
      defaultOwner: 'acme',
    })
  })

  it('set 半套账号：缺令牌失败关闭回错误，不落盘', async () => {
    const { invoke } = register()
    const store = GitHubConfigStore.getInstance()
    const res = (await invoke('connector:github:set', {
      label: '只有标签',
    })) as { success: boolean; error?: string }
    expect(res.success).toBe(false)
    expect(String(res.error)).toContain('缺少 token')
    expect(store.get()).toEqual({})
  })

  it('测试连接：回可访问仓库数，令牌取已存配置且只进协议层', async () => {
    const { invoke } = register()
    await invoke('connector:github:set', { token: 'SAVED-TOKEN' })
    githubMocks.listRepos.mockResolvedValue({ repos: [{}, {}], hasMore: false })
    const res = (await invoke('connector:github:test', {})) as {
      success: boolean
      data?: { repoCount: number }
      error?: string
    }
    expect(res.success).toBe(true)
    expect(res.data).toEqual({ repoCount: 2 })
    expect(githubMocks.listRepos).toHaveBeenCalledWith(10)
    expect(githubMocks.ctors).toHaveLength(1)
    expect(githubMocks.ctors[0]).toMatchObject({ token: 'SAVED-TOKEN' })
  })

  it('测试连接：账号未配置完整显式回「未配置完整」，不触协议层', async () => {
    const { invoke } = register()
    const res = (await invoke('connector:github:test', {})) as { success: boolean; error?: string }
    expect(res.success).toBe(false)
    expect(res.error).toContain('未配置完整')
    expect(githubMocks.listRepos).not.toHaveBeenCalled()
    expect(githubMocks.ctors).toHaveLength(0)
  })

  it('测试连接：失败原因如实透传且不回显令牌；显式入参优先于已存配置', async () => {
    const { invoke } = register()
    await invoke('connector:github:set', { token: 'SAVED-TOKEN' })
    githubMocks.listRepos.mockRejectedValue(
      new Error('GitHub 认证失败：请核对访问令牌是否有效且未过期'),
    )
    const res = (await invoke('connector:github:test', { token: 'ARGS-TOKEN' })) as {
      success: boolean
      error?: string
    }
    expect(res.success).toBe(false)
    expect(res.error).toContain('认证失败')
    expect(res.error).not.toContain('SAVED-TOKEN')
    expect(res.error).not.toContain('ARGS-TOKEN')
    expect(githubMocks.ctors[0]).toMatchObject({ token: 'ARGS-TOKEN' })
  })

  it('revoke 撤销授权（inc-63）：清除令牌并回空视图（configured=false），后续 get 未配置', async () => {
    const { invoke } = register()
    await invoke('connector:github:set', { token: 'TOP-SECRET-GITHUB-TOKEN', label: '测试 GitHub', defaultOwner: 'acme', defaultRepo: 'main-app' })
    const before = await invoke('connector:github:get') as { success: boolean; data: Record<string, unknown> }
    expect(before.data).toMatchObject({ configured: true, hasToken: true })

    const revoked = await invoke('connector:github:revoke') as { success: boolean; data: Record<string, unknown> }
    expect(revoked.success).toBe(true)
    expect(revoked.data).not.toHaveProperty('token')
    expect(revoked.data).toMatchObject({ hasToken: false, configured: false })
    // store 内存已清，后续 get 也是未配置
    expect(GitHubConfigStore.getInstance().get()).toEqual({})
    const after = await invoke('connector:github:get') as { success: boolean; data: Record<string, unknown> }
    expect(after.data).toMatchObject({ hasToken: false, configured: false })
  })
})
