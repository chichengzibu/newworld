/**
 * CDP 接管后端单测
 * ═══════════════════════════════════════════════════════════════
 * 锁住三件事：
 *   ① SSRF 防护 —— 只允许本机端点，拒绝内网/公网地址
 *   ② 脚本共享 —— CDP 与内置后端用同一份 DOM 脚本（防行为漂移）
 *   ③ CDP 语义 —— Runtime.evaluate 带 returnByValue、ref 代次、close 只 detach
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/nw-cdp', getVersion: () => '0.0.0', getName: () => 'newworld' },
  ipcMain: { handle: () => {}, on: () => {}, removeHandler: () => {} },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: { showMessageBox: () => {}, showOpenDialog: () => {} },
  shell: { openExternal: () => {}, openPath: () => {} },
}))
vi.mock('electron-log', () => ({
  default: {
    info: () => {}, warn: () => {}, error: () => {}, debug: () => {},
    transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } },
  },
}))

import { normalizeCdpEndpoint, CdpClient } from '../../electron/browser/CdpClient'
import { TAG_SCRIPT, CHECK_REF_SCRIPT, FIND_BY_REF_SCRIPT, parseRef, fillScript } from '../../electron/browser/browserScripts'
import { CdpBrowserSession } from '../../electron/browser/CdpBrowserSession'

describe('CDP ① SSRF 防护：只连本机端点', () => {
  it('纯端口 → 127.0.0.1', () => {
    const r = normalizeCdpEndpoint('9222')
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.base).toBe('http://127.0.0.1:9222')
  })

  it('完整本机 URL 接受', () => {
    const r = normalizeCdpEndpoint('http://localhost:9333')
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.base).toBe('http://localhost:9333')
  })

  it('内网地址拒绝', () => {
    expect(normalizeCdpEndpoint('http://192.168.1.10:9222').ok).toBe(false)
    expect(normalizeCdpEndpoint('http://10.0.0.1:9222').ok).toBe(false)
  })

  it('公网地址拒绝', () => {
    const r = normalizeCdpEndpoint('http://example.com:9222')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('本机')
  })

  it('非 http 协议拒绝（防 file/data 注入）', () => {
    expect(normalizeCdpEndpoint('file:///etc/passwd').ok).toBe(false)
  })
})

describe('CDP ② 脚本共享：两后端零漂移', () => {
  it('共享脚本导出非空且含关键语义', () => {
    expect(TAG_SCRIPT).toContain('data-nw-ref-gen')
    expect(TAG_SCRIPT).toContain('shadowRoot')
    expect(CHECK_REF_SCRIPT).toContain('STALE')
    expect(CHECK_REF_SCRIPT).toContain('elementFromPoint')
    expect(FIND_BY_REF_SCRIPT).toContain('shadowRoot')
  })

  it('parseRef 格式与内置后端一致', () => {
    expect(parseRef('f0-nw3')).toEqual({ frameIdx: 0, innerRef: 'nw3' })
    expect(parseRef('f2-nw11')).toEqual({ frameIdx: 2, innerRef: 'nw11' })
    expect(parseRef('nw5')).toEqual({ frameIdx: 0, innerRef: 'nw5' })
    expect(parseRef('garbage')).toBeNull()
  })

  it('fillScript 用 setter + input/change 事件，且 JSON 序列化注入', () => {
    const script = fillScript('nw1', 'hello "quoted"')
    expect(script).toContain("new Event('input'")
    expect(script).toContain("new Event('change'")
    expect(script).toContain('\\"quoted\\"')
  })
})

describe('CDP ③ 客户端协议语义', () => {
  let client: CdpClient
  beforeEach(() => { client = new CdpClient() })

  it('未连接时 call 抛错（不伪造成功）', async () => {
    await expect(client.call('Page.navigate', { url: 'http://x' })).rejects.toThrow('CDP 未连接')
  })

  it('isConnected 未连接为 false', () => {
    expect(client.isConnected()).toBe(false)
  })

  it('disconnect 幂等不抛错', () => {
    expect(() => client.disconnect()).not.toThrow()
    expect(() => client.disconnect()).not.toThrow()
  })
})

describe('CDP ④ 会话只读契约', () => {
  it('未连接时 snapshot/navigate/click 都返回 ok:false 而非伪造结果', async () => {
    const s = CdpBrowserSession.getInstance()
    // 确保干净初始态
    s.close()
    const snap = await s.snapshot()
    const nav = await s.navigate('http://example.com')
    const click = await s.click('f0-nw0')
    expect(snap.ok).toBe(false)
    expect(nav.ok).toBe(false)
    expect(click.ok).toBe(false)
  })

  it('clearCookies 在 CDP 模式恒定拒绝（保护用户真实 Chrome 登录态）', async () => {
    const r = await CdpBrowserSession.getInstance().clearCookies()
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('真实 Chrome')
  })

  it('close() 只 detach、不关标签页：消息如实说明', () => {
    const r = CdpBrowserSession.getInstance().close()
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.message).toContain('未关闭')
  })
})
