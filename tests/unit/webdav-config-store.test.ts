/**
 * WebDavConfigStore 测试（inc-44）
 *
 * 【这个测试守的是什么】
 * WebDAV 口令（应用密码/口令）是敏感凭据：落盘必须加密（safeStorage），
 * 明文口令绝不出现在 .enc 文件里；且 set/get 往返、跨重启恢复、get 返回副本
 * （防外部改坏内部态）、归一校验失败关闭（半套账号拒绝保存 ——
 * serverUrl/username/password 必须齐备，避免连不上时错误难归因）、
 * serverUrl 保存即校验（必须 http(s) 且为合法 URL）。
 */
import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { TEST_USER_DATA } from './test-host'

const STORE_PATH = (): string => path.join(TEST_USER_DATA, 'webdav-config.json.enc')

describe('WebDavConfigStore', () => {
  it('set/get 往返：账号（含口令）原样读回', async () => {
    const { WebDavConfigStore } = await import('../../electron/connector/WebDavConfigStore')
    ;(WebDavConfigStore as unknown as { instance: unknown }).instance = undefined
    const store = WebDavConfigStore.getInstance()
    store.set({
      enabled: true,
      serverUrl: 'https://dav.jianguoyun.com/dav',
      username: 'u@example.com',
      password: 'app-p@ss',
      label: '坚果云',
    })
    expect(store.get()).toEqual({
      enabled: true,
      serverUrl: 'https://dav.jianguoyun.com/dav',
      username: 'u@example.com',
      password: 'app-p@ss',
      label: '坚果云',
    })
  })

  it('口令落盘加密：.enc 文件不含明文', async () => {
    const { WebDavConfigStore } = await import('../../electron/connector/WebDavConfigStore')
    ;(WebDavConfigStore as unknown as { instance: unknown }).instance = undefined
    WebDavConfigStore.getInstance().set({
      serverUrl: 'https://dav.example.com/dav',
      username: 'u@example.com',
      password: 'SECRET-WEBDAV-PASS-XYZ',
    })
    expect(fs.existsSync(STORE_PATH())).toBe(true)
    expect(fs.readFileSync(STORE_PATH(), 'utf-8')).not.toContain('SECRET-WEBDAV-PASS-XYZ')
  })

  it('跨重启恢复：复位单例后从加密盘读回', async () => {
    const { WebDavConfigStore } = await import('../../electron/connector/WebDavConfigStore')
    ;(WebDavConfigStore as unknown as { instance: unknown }).instance = undefined
    WebDavConfigStore.getInstance().set({
      serverUrl: 'https://dav.example.com/dav',
      username: 'u@163.com',
      password: 'p',
      label: 'L',
    })
    ;(WebDavConfigStore as unknown as { instance: unknown }).instance = undefined
    const got = WebDavConfigStore.getInstance().get()
    expect(got.serverUrl).toBe('https://dav.example.com/dav')
    expect(got.label).toBe('L')
    expect(got.password).toBe('p')
  })

  it('get 返回副本：改返回值不污染 store 内部态', async () => {
    const { WebDavConfigStore } = await import('../../electron/connector/WebDavConfigStore')
    ;(WebDavConfigStore as unknown as { instance: unknown }).instance = undefined
    const store = WebDavConfigStore.getInstance()
    store.set({ serverUrl: 'https://dav.example.com/dav', username: 'u@example.com', password: 'p' })
    const got = store.get()
    got.serverUrl = 'evil.example.com'
    got.password = 'tampered'
    expect(store.get().serverUrl).toBe('https://dav.example.com/dav')
    expect(store.get().password).toBe('p')
  })

  it('归一校验：半套账号 / 非法字段 / 非法 serverUrl 抛错（失败关闭）', async () => {
    const { normalizeWebDavConfig } = await import('../../electron/connector/WebDavConfigStore')
    expect(() => normalizeWebDavConfig({ serverUrl: 'https://dav.example.com/dav' })).toThrow('缺少 username')
    expect(() => normalizeWebDavConfig({ username: 'u', password: 'p' })).toThrow('缺少 serverUrl')
    expect(() => normalizeWebDavConfig({ serverUrl: 'https://dav.example.com/dav', username: 'u' })).toThrow('缺少 password')
    expect(() => normalizeWebDavConfig({ serverUrl: 'ftp://dav.example.com', username: 'u', password: 'p' })).toThrow('http(s) URL')
    expect(() => normalizeWebDavConfig({ serverUrl: 'http://ex ample.com', username: 'u', password: 'p' })).toThrow('不是合法 URL')
    expect(() => normalizeWebDavConfig({ enabled: 'yes' })).toThrow('enabled')
    expect(() => normalizeWebDavConfig('nope')).toThrow('必须是对象')
    expect(() => normalizeWebDavConfig({ serverUrl: 'https://dav.example.com', username: 'u', password: 123 })).toThrow('password')
    // label 单独出现也失败关闭（账号字段出现检测含 label）
    expect(() => normalizeWebDavConfig({ label: 'L' })).toThrow('缺少 serverUrl')
  })

  it('归一校验：空配置放行、字段 trim、label 可选', async () => {
    const { normalizeWebDavConfig } = await import('../../electron/connector/WebDavConfigStore')
    expect(normalizeWebDavConfig({})).toEqual({})
    expect(normalizeWebDavConfig({ enabled: true })).toEqual({ enabled: true })
    expect(
      normalizeWebDavConfig({ serverUrl: ' https://dav.jianguoyun.com/dav ', username: ' u ', password: ' p ' }),
    ).toEqual({ serverUrl: 'https://dav.jianguoyun.com/dav', username: 'u', password: 'p' })
    expect(
      normalizeWebDavConfig({ serverUrl: 'https://dav.example.com', username: 'u', password: 'p', label: '  L  ' }).label,
    ).toBe('L')
    // label 全空白视为未提供（不写入配置）
    expect(
      normalizeWebDavConfig({ serverUrl: 'https://dav.example.com', username: 'u', password: 'p', label: '   ' }),
    ).toEqual({ serverUrl: 'https://dav.example.com', username: 'u', password: 'p' })
  })

  it('isWebDavConfigured：三项必填齐备才算已配置', async () => {
    const { isWebDavConfigured } = await import('../../electron/connector/WebDavConfigStore')
    expect(isWebDavConfigured({})).toBe(false)
    expect(isWebDavConfigured({ serverUrl: 'https://dav.example.com' })).toBe(false)
    expect(isWebDavConfigured({ serverUrl: 'https://dav.example.com', username: 'u' })).toBe(false)
    expect(isWebDavConfigured({ serverUrl: 'https://dav.example.com', username: 'u', password: 'p' })).toBe(true)
  })

  it('空配置：新目录 get 返回 {}', async () => {
    const { WebDavConfigStore } = await import('../../electron/connector/WebDavConfigStore')
    ;(WebDavConfigStore as unknown as { instance: unknown }).instance = undefined
    expect(WebDavConfigStore.getInstance().get()).toEqual({})
  })

  it('clear() 撤销授权（inc-63）：清空账号与凭据、落盘为空、跨重启仍为空', async () => {
    const { WebDavConfigStore, isWebDavConfigured } = await import('../../electron/connector/WebDavConfigStore')
    ;(WebDavConfigStore as unknown as { instance: unknown }).instance = undefined
    const store = WebDavConfigStore.getInstance()
    store.set({ serverUrl: 'https://dav.example.com/dav', username: 'u@example.com', password: 'SECRET-DAV', label: '公司云盘' })
    expect(isWebDavConfigured(store.get())).toBe(true)

    store.clear()
    // 内存清空：无账号字段、configured 为 false
    expect(store.get()).toEqual({})
    expect(isWebDavConfigured(store.get())).toBe(false)
    // 落盘不含明文口令
    expect(fs.readFileSync(STORE_PATH(), 'utf-8')).not.toContain('SECRET-DAV')
    // 跨重启：复位单例后从盘读回仍为空（撤销已持久化）
    ;(WebDavConfigStore as unknown as { instance: unknown }).instance = undefined
    expect(WebDavConfigStore.getInstance().get()).toEqual({})
    // 幂等：对已空配置再次 clear 不抛错
    expect(() => store.clear()).not.toThrow()
  })
})