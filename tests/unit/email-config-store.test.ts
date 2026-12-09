/**
 * EmailConfigStore 测试（inc-39）
 *
 * 【这个测试守的是什么】
 * 邮箱口令（授权码）是敏感凭据。本 store 与 LLM/IM/Embedding/日历订阅源同一纪律：
 * 落盘必须加密（safeStorage），明文口令绝不出现在 .enc 文件里；
 * 且 set/get 往返、跨重启恢复、get 返回副本（防外部改坏内部态）、归一校验失败关闭
 * （半套账号配置拒绝保存，避免连不上时错误难归因）。
 */
import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { TEST_USER_DATA } from './test-host'

const STORE_PATH = (): string => path.join(TEST_USER_DATA, 'email-config.json.enc')

describe('EmailConfigStore', () => {
  it('set/get 往返：账号（含口令）原样读回', async () => {
    const { EmailConfigStore } = await import('../../electron/connector/EmailConfigStore')
    ;(EmailConfigStore as unknown as { instance: unknown }).instance = undefined
    const store = EmailConfigStore.getInstance()
    store.set({
      enabled: true,
      host: 'imap.qq.com',
      port: 993,
      username: 'u@qq.com',
      password: 'auth-code-p@ss',
      mailbox: 'INBOX',
      label: '工作邮箱',
    })
    expect(store.get()).toEqual({
      enabled: true,
      host: 'imap.qq.com',
      port: 993,
      username: 'u@qq.com',
      password: 'auth-code-p@ss',
      mailbox: 'INBOX',
      label: '工作邮箱',
    })
  })

  it('口令落盘加密：.enc 文件不含明文', async () => {
    const { EmailConfigStore } = await import('../../electron/connector/EmailConfigStore')
    ;(EmailConfigStore as unknown as { instance: unknown }).instance = undefined
    EmailConfigStore.getInstance().set({
      host: 'imap.qq.com',
      username: 'u@qq.com',
      password: 'SECRET-AUTH-CODE-XYZ',
    })
    expect(fs.existsSync(STORE_PATH())).toBe(true)
    expect(fs.readFileSync(STORE_PATH(), 'utf-8')).not.toContain('SECRET-AUTH-CODE-XYZ')
  })

  it('跨重启恢复：复位单例后从加密盘读回', async () => {
    const { EmailConfigStore } = await import('../../electron/connector/EmailConfigStore')
    ;(EmailConfigStore as unknown as { instance: unknown }).instance = undefined
    EmailConfigStore.getInstance().set({ host: 'imap.163.com', username: 'u@163.com', password: 'p', label: 'L' })
    ;(EmailConfigStore as unknown as { instance: unknown }).instance = undefined
    const got = EmailConfigStore.getInstance().get()
    expect(got.host).toBe('imap.163.com')
    expect(got.label).toBe('L')
    expect(got.password).toBe('p')
  })

  it('get 返回副本：改返回值不污染 store 内部态', async () => {
    const { EmailConfigStore } = await import('../../electron/connector/EmailConfigStore')
    ;(EmailConfigStore as unknown as { instance: unknown }).instance = undefined
    const store = EmailConfigStore.getInstance()
    store.set({ host: 'imap.qq.com', username: 'u@qq.com', password: 'p' })
    const got = store.get()
    got.host = 'evil.example.com'
    got.password = 'tampered'
    expect(store.get().host).toBe('imap.qq.com')
    expect(store.get().password).toBe('p')
  })

  it('归一校验：半套账号 / 非法字段 / 非法 port / 非法 enabled 抛错（失败关闭）', async () => {
    const { normalizeEmailConfig } = await import('../../electron/connector/EmailConfigStore')
    expect(() => normalizeEmailConfig({ host: 'h' })).toThrow('缺少 username')
    expect(() => normalizeEmailConfig({ username: 'u', password: 'p' })).toThrow('缺少 host')
    expect(() => normalizeEmailConfig({ host: 'h', username: 'u' })).toThrow('缺少 password')
    expect(() => normalizeEmailConfig({ host: 'h', username: 'u', password: 'p', port: 0 })).toThrow('port')
    expect(() => normalizeEmailConfig({ host: 'h', username: 'u', password: 'p', port: 70000 })).toThrow('port')
    expect(() => normalizeEmailConfig({ host: 'h', username: 'u', password: 'p', port: 1.5 })).toThrow('port')
    expect(() => normalizeEmailConfig({ enabled: 'yes' })).toThrow('enabled')
    expect(() => normalizeEmailConfig('nope')).toThrow('必须是对象')
    expect(() => normalizeEmailConfig({ host: 'h', username: 'u', password: 123 })).toThrow('password')
  })

  it('归一校验：空配置放行、字段 trim、port 数字化', async () => {
    const { normalizeEmailConfig } = await import('../../electron/connector/EmailConfigStore')
    expect(normalizeEmailConfig({})).toEqual({})
    expect(normalizeEmailConfig({ enabled: true })).toEqual({ enabled: true })
    expect(normalizeEmailConfig({ host: ' h ', username: ' u ', password: ' p ' })).toEqual({
      host: 'h', username: 'u', password: 'p',
    })
    expect(normalizeEmailConfig({ host: 'h', username: 'u', password: 'p', port: '993' }).port).toBe(993)
  })

  it('isEmailConfigured：三项必填齐备才算已配置', async () => {
    const { isEmailConfigured } = await import('../../electron/connector/EmailConfigStore')
    expect(isEmailConfigured({})).toBe(false)
    expect(isEmailConfigured({ host: 'h' })).toBe(false)
    expect(isEmailConfigured({ host: 'h', username: 'u' })).toBe(false)
    expect(isEmailConfigured({ host: 'h', username: 'u', password: 'p' })).toBe(true)
  })

  it('空配置：新目录 get 返回 {}', async () => {
    const { EmailConfigStore } = await import('../../electron/connector/EmailConfigStore')
    ;(EmailConfigStore as unknown as { instance: unknown }).instance = undefined
    expect(EmailConfigStore.getInstance().get()).toEqual({})
  })

  it('归一校验：smtpHost/smtpPort（inc-42）—— trim、数字化、失败关闭', async () => {
    const { normalizeEmailConfig } = await import('../../electron/connector/EmailConfigStore')
    expect(
      normalizeEmailConfig({ host: ' h ', username: 'u', password: 'p', smtpHost: ' smtp.qq.com ', smtpPort: '465' }),
    ).toEqual({
      host: 'h', username: 'u', password: 'p', smtpHost: 'smtp.qq.com', smtpPort: 465,
    })
    expect(() => normalizeEmailConfig({ host: 'h', username: 'u', password: 'p', smtpPort: 0 })).toThrow('smtpPort')
    expect(() => normalizeEmailConfig({ host: 'h', username: 'u', password: 'p', smtpPort: 70000 })).toThrow('smtpPort')
    expect(() => normalizeEmailConfig({ host: 'h', username: 'u', password: 'p', smtpPort: 1.5 })).toThrow('smtpPort')
    // smtpHost/smtpPort 单独出现也失败关闭（账号字段出现检测含新字段）
    expect(() => normalizeEmailConfig({ smtpHost: 'smtp.qq.com' })).toThrow('缺少 host')
    expect(() => normalizeEmailConfig({ smtpPort: 465 })).toThrow('缺少 host')
    // 全空白 smtpHost 视为未提供（不写入配置）
    expect(normalizeEmailConfig({ host: 'h', username: 'u', password: 'p', smtpHost: '   ' })).toEqual({
      host: 'h', username: 'u', password: 'p',
    })
  })

  it('clear() 撤销授权（inc-63）：清空账号与凭据、落盘为空、跨重启仍为空', async () => {
    const { EmailConfigStore, isEmailConfigured } = await import('../../electron/connector/EmailConfigStore')
    ;(EmailConfigStore as unknown as { instance: unknown }).instance = undefined
    const store = EmailConfigStore.getInstance()
    store.set({ host: 'imap.qq.com', username: 'u@qq.com', password: 'SECRET-REVOKE-ME', label: '工作邮箱' })
    expect(isEmailConfigured(store.get())).toBe(true)

    store.clear()
    // 内存清空：无账号字段、configured 为 false
    expect(store.get()).toEqual({})
    expect(isEmailConfigured(store.get())).toBe(false)
    // 落盘不含明文口令（与「口令落盘加密」同一不变量）
    expect(fs.readFileSync(STORE_PATH(), 'utf-8')).not.toContain('SECRET-REVOKE-ME')
    // 跨重启：复位单例后从加密盘读回仍为空（撤销已持久化，凭据未残留）
    ;(EmailConfigStore as unknown as { instance: unknown }).instance = undefined
    const reloaded = EmailConfigStore.getInstance().get()
    expect(reloaded).toEqual({})
    expect(isEmailConfigured(reloaded)).toBe(false)
    // 幂等：对已空配置再次 clear 不抛错
    expect(() => store.clear()).not.toThrow()
  })
})