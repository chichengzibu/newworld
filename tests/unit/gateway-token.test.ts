/**
 * New World - useGatewayToken 单测(inc-168,网关伙伴令牌不可达收口)
 *
 * 设置页网关访问令牌的 composable 接线:
 * 加载六态(成功信封有 token → ready / token:null → disabled 鉴权禁用口径 /
 * success:false → error 带主进程文案 / 无文案回退通用提示 / 调用异常 → error 落账 /
 * API 缺失 → 显式不可用)/掩码固定长度不泄露真实令牌长度/显示隐藏切换/
 * 复制成功(clipboard + 1.6s 自动复位)/复制降级(无 clipboard 走 execCommand)/
 * 复制异常显式提示/copied 期间重复复制 no-op/无令牌复制 no-op。
 * ElMessage 替身 + window.electronAPI defineProperty 注入(同 inc-166 window-mode-settings 单测模式)。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const holder = vi.hoisted(() => ({
  messageError: vi.fn(),
}))

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: {
    error: (...args: any[]) => holder.messageError(...args),
  },
}))

import { useGatewayToken } from '../../src/composables/useGatewayToken'

const t = (key: string) => `t:${key}`

const TOKEN = 'a'.repeat(64)

function mockWindowApi(api: Record<string, unknown>) {
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { gateway: api },
  })
}

function setClipboard(value: unknown) {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value,
  })
}

function setup() {
  return useGatewayToken({ t } as any)
}

beforeEach(() => {
  holder.messageError.mockReset()
  mockWindowApi({})
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useGatewayToken - 加载', () => {
  it('成功信封有 token → ready', async () => {
    mockWindowApi({ getAuthToken: vi.fn().mockResolvedValue({ success: true, data: { token: TOKEN } }) })
    const { status, token, loadGatewayToken } = setup()
    await loadGatewayToken()
    expect(status.value).toBe('ready')
    expect(token.value).toBe(TOKEN)
  })

  it('token:null → disabled(鉴权禁用口径)', async () => {
    mockWindowApi({ getAuthToken: vi.fn().mockResolvedValue({ success: true, data: { token: null } }) })
    const { status, token, loadGatewayToken } = setup()
    await loadGatewayToken()
    expect(status.value).toBe('disabled')
    expect(token.value).toBeNull()
  })

  it('success:false → error 带主进程文案', async () => {
    mockWindowApi({ getAuthToken: vi.fn().mockResolvedValue({ success: false, error: 'boom' }) })
    const { status, errorMessage, loadGatewayToken } = setup()
    await loadGatewayToken()
    expect(status.value).toBe('error')
    expect(errorMessage.value).toBe('boom')
  })

  it('success:false 无文案 → 回退通用提示', async () => {
    mockWindowApi({ getAuthToken: vi.fn().mockResolvedValue({ success: false }) })
    const { errorMessage, loadGatewayToken } = setup()
    await loadGatewayToken()
    expect(errorMessage.value).toBe('t:settings.gatewayTokenLoadFailed')
  })

  it('调用异常 → error 并落账', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockWindowApi({ getAuthToken: vi.fn().mockRejectedValue(new Error('x')) })
    const { status, errorMessage, loadGatewayToken } = setup()
    await loadGatewayToken()
    expect(status.value).toBe('error')
    expect(errorMessage.value).toBe('t:settings.gatewayTokenLoadFailed')
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })

  it('API 缺失 → 显式不可用', async () => {
    mockWindowApi({})
    const { status, errorMessage, loadGatewayToken } = setup()
    await loadGatewayToken()
    expect(status.value).toBe('error')
    expect(errorMessage.value).toBe('t:settings.gatewayTokenUnavailable')
  })
})

describe('useGatewayToken - 掩码与显示', () => {
  it('掩码固定长度且不含真实令牌', async () => {
    mockWindowApi({ getAuthToken: vi.fn().mockResolvedValue({ success: true, data: { token: TOKEN } }) })
    const { maskedValue, loadGatewayToken } = setup()
    await loadGatewayToken()
    expect(maskedValue.value.length).toBe(16)
    expect(maskedValue.value).not.toContain(TOKEN)
  })

  it('显示隐藏切换', () => {
    const { revealed, toggleReveal } = setup()
    expect(revealed.value).toBe(false)
    toggleReveal()
    expect(revealed.value).toBe(true)
    toggleReveal()
    expect(revealed.value).toBe(false)
  })
})

describe('useGatewayToken - 复制', () => {
  async function loadReady() {
    mockWindowApi({ getAuthToken: vi.fn().mockResolvedValue({ success: true, data: { token: TOKEN } }) })
    const ctx = setup()
    await ctx.loadGatewayToken()
    return ctx
  }

  it('clipboard 成功 → copied 置位并 1.6s 自动复位', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn().mockResolvedValue(undefined)
    setClipboard({ writeText })
    const { copied, copyGatewayToken } = await loadReady()
    await copyGatewayToken()
    expect(writeText).toHaveBeenCalledWith(TOKEN)
    expect(copied.value).toBe(true)
    vi.advanceTimersByTime(1600)
    expect(copied.value).toBe(false)
  })

  it('无 clipboard → 降级 execCommand', async () => {
    setClipboard(undefined)
    const execCommand = vi.fn().mockReturnValue(true)
    ;(document as any).execCommand = execCommand
    const { copied, copyGatewayToken } = await loadReady()
    await copyGatewayToken()
    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(copied.value).toBe(true)
  })

  it('复制异常 → 显式提示且 copied 不置位', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const writeText = vi.fn().mockRejectedValue(new Error('denied'))
    setClipboard({ writeText })
    const { copied, copyGatewayToken } = await loadReady()
    await copyGatewayToken()
    expect(copied.value).toBe(false)
    expect(holder.messageError).toHaveBeenCalledWith('t:settings.gatewayTokenCopyFailed')
    spy.mockRestore()
  })

  it('copied 期间重复复制 no-op', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    setClipboard({ writeText })
    const { copyGatewayToken } = await loadReady()
    await copyGatewayToken()
    expect(writeText).toHaveBeenCalledTimes(1)
    await copyGatewayToken()
    expect(writeText).toHaveBeenCalledTimes(1)
  })

  it('无令牌复制 no-op', async () => {
    const { copied, copyGatewayToken } = setup()
    await copyGatewayToken()
    expect(copied.value).toBe(false)
    expect(holder.messageError).not.toHaveBeenCalled()
  })
})
