/**
 * GitHubConfigStore 测试（inc-48）
 *
 * 【这个测试守的是什么】
 * GitHub 访问令牌（PAT）是敏感凭据：落盘必须加密（safeStorage），
 * 明文令牌绝不出现在 .enc 文件里；且 set/get 往返、跨重启恢复、get 返回副本
 * （防外部改坏内部态）、归一校验失败关闭（半套账号拒绝保存 ——
 * 任一账号字段出现即要求 token 齐备，避免连不上时错误难归因）。
 */
import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { TEST_USER_DATA } from './test-host'

const STORE_PATH = (): string => path.join(TEST_USER_DATA, 'github-config.json.enc')

describe('GitHubConfigStore', () => {
  it('set/get 往返：账号（含令牌与缺省仓库）原样读回', async () => {
    const { GitHubConfigStore } = await import('../../electron/connector/GitHubConfigStore')
    ;(GitHubConfigStore as unknown as { instance: unknown }).instance = undefined
    const store = GitHubConfigStore.getInstance()
    store.set({
      enabled: true,
      token: 'ghp_work-token',
      label: '工作 GitHub',
      defaultOwner: 'acme',
      defaultRepo: 'main-app',
    })
    expect(store.get()).toEqual({
      enabled: true,
      token: 'ghp_work-token',
      label: '工作 GitHub',
      defaultOwner: 'acme',
      defaultRepo: 'main-app',
    })
  })

  it('令牌落盘加密：.enc 文件不含明文', async () => {
    const { GitHubConfigStore } = await import('../../electron/connector/GitHubConfigStore')
    ;(GitHubConfigStore as unknown as { instance: unknown }).instance = undefined
    GitHubConfigStore.getInstance().set({ token: 'SECRET-GITHUB-TOKEN-XYZ' })
    expect(fs.existsSync(STORE_PATH())).toBe(true)
    expect(fs.readFileSync(STORE_PATH(), 'utf-8')).not.toContain('SECRET-GITHUB-TOKEN-XYZ')
  })

  it('跨重启恢复：复位单例后从加密盘读回', async () => {
    const { GitHubConfigStore } = await import('../../electron/connector/GitHubConfigStore')
    ;(GitHubConfigStore as unknown as { instance: unknown }).instance = undefined
    GitHubConfigStore.getInstance().set({
      token: 'ghp_persist',
      defaultOwner: 'acme',
      defaultRepo: 'main-app',
      label: 'L',
    })
    ;(GitHubConfigStore as unknown as { instance: unknown }).instance = undefined
    const got = GitHubConfigStore.getInstance().get()
    expect(got.token).toBe('ghp_persist')
    expect(got.defaultOwner).toBe('acme')
    expect(got.defaultRepo).toBe('main-app')
    expect(got.label).toBe('L')
  })

  it('get 返回副本：改返回值不污染 store 内部态', async () => {
    const { GitHubConfigStore } = await import('../../electron/connector/GitHubConfigStore')
    ;(GitHubConfigStore as unknown as { instance: unknown }).instance = undefined
    const store = GitHubConfigStore.getInstance()
    store.set({ token: 'ghp_copy-test', defaultRepo: 'main-app' })
    const got = store.get()
    got.token = 'tampered'
    got.defaultRepo = 'evil'
    expect(store.get().token).toBe('ghp_copy-test')
    expect(store.get().defaultRepo).toBe('main-app')
  })

  it('归一校验：半套账号 / 非法字段抛错（失败关闭）', async () => {
    const { normalizeGitHubConfig } = await import('../../electron/connector/GitHubConfigStore')
    // label 单独出现也失败关闭（账号字段出现检测含 label/defaultOwner/defaultRepo）
    expect(() => normalizeGitHubConfig({ label: 'L' })).toThrow('缺少 token')
    expect(() => normalizeGitHubConfig({ defaultOwner: 'acme' })).toThrow('缺少 token')
    expect(() => normalizeGitHubConfig({ defaultRepo: 'main-app' })).toThrow('缺少 token')
    expect(() => normalizeGitHubConfig({ token: '   ' })).toThrow('缺少 token')
    expect(() => normalizeGitHubConfig({ token: 123 })).toThrow('token')
    expect(() => normalizeGitHubConfig({ token: 't', defaultOwner: 5 })).toThrow('defaultOwner')
    expect(() => normalizeGitHubConfig({ enabled: 'yes' })).toThrow('enabled')
    expect(() => normalizeGitHubConfig('nope')).toThrow('必须是对象')
    expect(() => normalizeGitHubConfig([1])).toThrow('必须是对象')
  })

  it('归一校验：空配置放行、字段 trim、可选项全空白视为未提供', async () => {
    const { normalizeGitHubConfig } = await import('../../electron/connector/GitHubConfigStore')
    expect(normalizeGitHubConfig({})).toEqual({})
    expect(normalizeGitHubConfig({ enabled: false })).toEqual({ enabled: false })
    expect(normalizeGitHubConfig({ token: ' ghp_t ' })).toEqual({ token: 'ghp_t' })
    expect(
      normalizeGitHubConfig({ token: 't', label: '  L  ', defaultOwner: ' acme ', defaultRepo: ' main ' }),
    ).toEqual({ token: 't', label: 'L', defaultOwner: 'acme', defaultRepo: 'main' })
    // 全空白可选项视为未提供（不写入配置）
    expect(normalizeGitHubConfig({ token: 't', label: '   ' })).toEqual({ token: 't' })
  })

  it('isGitHubConfigured：令牌齐备才算已配置', async () => {
    const { isGitHubConfigured } = await import('../../electron/connector/GitHubConfigStore')
    expect(isGitHubConfigured({})).toBe(false)
    expect(isGitHubConfigured({ label: 'L' })).toBe(false)
    expect(isGitHubConfigured({ defaultOwner: 'acme', defaultRepo: 'r' })).toBe(false)
    expect(isGitHubConfigured({ token: 'ghp_x' })).toBe(true)
  })

  it('空配置：新目录 get 返回 {}', async () => {
    const { GitHubConfigStore } = await import('../../electron/connector/GitHubConfigStore')
    ;(GitHubConfigStore as unknown as { instance: unknown }).instance = undefined
    expect(GitHubConfigStore.getInstance().get()).toEqual({})
  })

  it('clear() 撤销授权（inc-63）：清空令牌与凭据、落盘为空、跨重启仍为空', async () => {
    const { GitHubConfigStore, isGitHubConfigured } = await import('../../electron/connector/GitHubConfigStore')
    ;(GitHubConfigStore as unknown as { instance: unknown }).instance = undefined
    const store = GitHubConfigStore.getInstance()
    store.set({ token: 'ghp_SECRET-REVOKE', label: '工作 GitHub', defaultOwner: 'acme', defaultRepo: 'main-app' })
    expect(isGitHubConfigured(store.get())).toBe(true)

    store.clear()
    // 内存清空：无账号字段、configured 为 false
    expect(store.get()).toEqual({})
    expect(isGitHubConfigured(store.get())).toBe(false)
    // 落盘不含明文令牌
    expect(fs.readFileSync(STORE_PATH(), 'utf-8')).not.toContain('ghp_SECRET-REVOKE')
    // 跨重启：复位单例后从盘读回仍为空（撤销已持久化）
    ;(GitHubConfigStore as unknown as { instance: unknown }).instance = undefined
    expect(GitHubConfigStore.getInstance().get()).toEqual({})
    // 幂等：对已空配置再次 clear 不抛错
    expect(() => store.clear()).not.toThrow()
  })
})
