/**
 * browser / screen 工具层测试（v4.14）
 * mock 底层 session/vision，验证工具层：参数校验、不可信内容包装、错误透传、元数据契约。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const bs = vi.hoisted(() => ({
  navigate: vi.fn(),
  snapshot: vi.fn(),
  click: vi.fn(),
  fill: vi.fn(),
  waitFor: vi.fn(),
  assertState: vi.fn(),
  scroll: vi.fn(),
  close: vi.fn(),
  clearCookies: vi.fn(),
}))
const sv = vi.hoisted(() => ({ captureAndAnalyze: vi.fn() }))

vi.mock('../../electron/browser/BrowserSession', () => ({
  BrowserSession: { getInstance: () => bs },
}))
vi.mock('../../electron/computeruse/ScreenVision', () => ({
  ScreenVision: { getInstance: () => sv },
}))

import { BrowserTool, BrowserToolMetadata } from '../../electron/agent/tools/BrowserTool'
import { ScreenTool } from '../../electron/agent/tools/ScreenTool'

const SNAP = {
  ok: true, action: 'snapshot',
  snapshot: {
    url: 'https://example.com', title: '标题',
    text: '正文内容',
    elements: [{ ref: 'nw0', tag: 'button', text: '提交', visible: true }],
    truncated: false,
  },
  message: 'ok',
}

beforeEach(() => {
  vi.clearAllMocks()
  bs.navigate.mockResolvedValue({ ok: true, action: 'navigate', snapshot: SNAP.snapshot, message: '已打开' })
  bs.snapshot.mockResolvedValue(SNAP)
  bs.click.mockResolvedValue({ ok: true, action: 'click', message: '已点击 nw0' })
  bs.fill.mockResolvedValue({ ok: true, action: 'fill', message: '已输入 5 字符' })
  bs.waitFor.mockResolvedValue({ ok: true, action: 'wait', message: '条件已满足' })
  bs.assertState.mockResolvedValue({ ok: true, action: 'assert', message: '断言成立' })
  bs.scroll.mockResolvedValue({ ok: true, action: 'scroll', message: '已滚动' })
  delete process.env.NW_TEST_PASSWORD
  bs.close.mockReturnValue({ ok: true, action: 'close', message: '已关闭' })
  bs.clearCookies.mockResolvedValue({ ok: true, action: 'clear_cookies', message: '已清除' })
})

describe('BrowserTool', () => {
  it('元数据：requiresPermission=true（导航/点击是写操作，需确认）', () => {
    expect(BrowserToolMetadata.requiresPermission).toBe(true)
    expect(BrowserToolMetadata.name).toBe('browser')
    expect(BrowserToolMetadata.parametersJson).toHaveProperty('properties.action')
  })

  it('navigate 缺 url 时明确拒绝', async () => {
    const r = await new BrowserTool().execute({ action: 'navigate' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('缺少 url')
    expect(bs.navigate).not.toHaveBeenCalled()
  })

  it('navigate 后返回页面摘要，带不可信内容包装', async () => {
    const r = await new BrowserTool().execute({ action: 'navigate', url: 'https://example.com' })
    expect(r.ok).toBe(true)
    expect(bs.navigate).toHaveBeenCalledWith('https://example.com')
    expect(r.result).toContain('不可信外部内容')
    expect(r.result).toContain('[nw0]')
    expect(r.result).toContain('正文内容')
  })

  it('snapshot 带元素 ref 列表供后续 click', async () => {
    const r = await new BrowserTool().execute({ action: 'snapshot' })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('[nw0] <button> 提交')
  })

  it('click 缺 ref 时拒绝并提示先 snapshot', async () => {
    const r = await new BrowserTool().execute({ action: 'click' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('snapshot')
  })

  it('click 成功后附带点击后的页面快照', async () => {
    const r = await new BrowserTool().execute({ action: 'click', ref: 'nw0' })
    expect(r.ok).toBe(true)
    expect(bs.click).toHaveBeenCalledWith('nw0')
    expect(r.result).toContain('已点击')
    expect(r.result).toContain('不可信外部内容')
  })

  it('底层错误透传，不伪造成功', async () => {
    bs.fill.mockResolvedValue({ ok: false, action: 'fill', error: '找不到可填元素 ref=nw9' })
    const r = await new BrowserTool().execute({ action: 'fill', ref: 'nw9', text: 'x' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('找不到可填元素')
  })

  it('元数据契约：暴露 wait/assert/fill_from_env 和条件参数', () => {
    const props = BrowserToolMetadata.parametersJson.properties as Record<string, { enum?: string[] }>
    expect(props.action.enum).toEqual(expect.arrayContaining(['wait', 'assert', 'fill_from_env']))
    expect(props).toHaveProperty('condition')
    expect(props).toHaveProperty('env_name')
  })

  it('STALE_REF 错误原样透传，不伪造成功', async () => {
    bs.click.mockResolvedValue({ ok: false, action: 'click', error: 'STALE_REF: ref 代次已过期（ref=nw3）。请重新 snapshot' })
    const r = await new BrowserTool().execute({ action: 'click', ref: 'nw3' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('STALE_REF')
    expect(r.error).toContain('snapshot')
  })

  it('wait 调用底层等待并透传超时', async () => {
    const ok = await new BrowserTool().execute({ action: 'wait', condition: 'text', value: '提交成功', timeout_ms: 3000 })
    expect(ok.ok).toBe(true)
    expect(bs.waitFor).toHaveBeenCalledWith('text', '提交成功', 3000)

    bs.waitFor.mockResolvedValue({ ok: false, action: 'wait', error: '等待 3000ms 后条件仍未满足' })
    const bad = await new BrowserTool().execute({ action: 'wait', condition: 'text', value: '没有' })
    expect(bad.ok).toBe(false)
    expect(bad.error).toContain('条件仍未满足')
  })

  it('wait/assert 缺 value 时拒绝', async () => {
    expect((await new BrowserTool().execute({ action: 'wait' })).ok).toBe(false)
    expect((await new BrowserTool().execute({ action: 'assert' })).ok).toBe(false)
    expect(bs.waitFor).not.toHaveBeenCalled()
  })

  it('assert 形成操作后的断言闭环', async () => {
    const r = await new BrowserTool().execute({ action: 'assert', condition: 'url', value: '/dashboard' })
    expect(r.ok).toBe(true)
    expect(bs.assertState).toHaveBeenCalledWith('url', '/dashboard')
  })

  it('fill_from_env 值只从主进程环境变量取，结果不含明文', async () => {
    process.env.NW_TEST_PASSWORD = 'super-secret-value-123'
    bs.fill.mockResolvedValue({ ok: true, action: 'fill', message: '已输入 23 字符' })
    const r = await new BrowserTool().execute({ action: 'fill_from_env', ref: 'nw2', env_name: 'NW_TEST_PASSWORD' })
    expect(r.ok).toBe(true)
    expect(bs.fill).toHaveBeenCalledWith('nw2', 'super-secret-value-123')
    expect(JSON.stringify(r)).not.toContain('super-secret-value-123')
    delete process.env.NW_TEST_PASSWORD
  })

  it('fill_from_env 环境变量缺失时拒绝且不调用 fill', async () => {
    const r = await new BrowserTool().execute({ action: 'fill_from_env', ref: 'nw2', env_name: 'NW_TEST_MISSING_VAR' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('未设置')
    expect(bs.fill).not.toHaveBeenCalled()
  })

  it('fill_from_env 拒绝非法 env_name', async () => {
    const r = await new BrowserTool().execute({ action: 'fill_from_env', ref: 'nw2', env_name: 'A;rm -rf /' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('env_name')
    expect(bs.fill).not.toHaveBeenCalled()
  })

  it('fill 遇到疑似 API Key 时拒绝，要求改用 fill_from_env', async () => {
    const fakeKey = ['sk', 'abcdefghijklmnopqrstuvwxyz123456'].join('-')
    const r = await new BrowserTool().execute({ action: 'fill', ref: 'nw2', text: fakeKey })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('fill_from_env')
    expect(bs.fill).not.toHaveBeenCalled()
  })

  it('未知 action 明确拒绝', async () => {
    const r = await new BrowserTool().execute({ action: 'hack' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('未知 action')
  })
})

describe('ScreenTool', () => {
  it('视觉可用时返回结构化观察 + 不可信包装', async () => {
    sv.captureAndAnalyze.mockResolvedValue({
      durationMs: 120,
      ocr: { available: true, text: '确定', confidence: 0.8, blocks: [] },
      understanding: {
        available: true, description: '一个弹窗',
        elements: [{ type: 'button', bbox: { x: 1, y: 2, w: 3, h: 4 }, text: '确定' }],
        clickable: [],
      },
    })
    const r = await new ScreenTool().execute({ prompt: '读出按钮' })
    expect(r.ok).toBe(true)
    expect(sv.captureAndAnalyze).toHaveBeenCalledWith(expect.objectContaining({ prompt: '读出按钮' }))
    expect(r.result).toContain('不可信观察')
    expect(r.result).toContain('一个弹窗')
    expect(r.result).toContain('button')
  })

  it('视觉不可用时透传原因 + 配置引导', async () => {
    sv.captureAndAnalyze.mockResolvedValue({
      durationMs: 80,
      understanding: { available: false, unavailableReason: '视觉模型调用失败：HTTP 401', description: '', elements: [], clickable: [] },
    })
    const r = await new ScreenTool().execute({})
    expect(r.ok).toBe(false)
    expect(r.error).toContain('HTTP 401')
    expect(r.error).toContain('视觉模型')
  })

  it('ocr:false 时关掉文字提取', async () => {
    sv.captureAndAnalyze.mockResolvedValue({
      durationMs: 80,
      understanding: { available: true, description: '桌面', elements: [], clickable: [] },
    })
    await new ScreenTool().execute({ ocr: false })
    expect(sv.captureAndAnalyze).toHaveBeenCalledWith(expect.objectContaining({ ocr: false }))
  })
})
