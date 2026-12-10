/**
 * New World - useWebFetchNetworkPolicy 单测 (inc-194,web_fetch 内网显式放行设置页可视化开关)
 *
 * 加载(信封 data true → 开 / false → 关 / 非布尔不误判为开 / 失败信封 → 关 /
 * API 缺失静默保持关 / 调用异常落账不中断)/
 * 切换(success:true → 翻转 / success:false → 不翻转 + 主进程文案显式提示 /
 * 无文案回退通用提示 / API 缺失显式提示不可用不调用 / 调用异常显式失败并落账)/
 * 键纪律(config 键恒为 network.webFetchAllowPrivateNetwork,防漂移)。
 * ElMessage 替身 + window.electronAPI defineProperty 注入(同 inc-169 autostart-settings 单测模式)。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const holder = vi.hoisted(() => ({
  messageError: vi.fn(),
  messageWarning: vi.fn(),
}))

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: {
    error: (...args: any[]) => holder.messageError(...args),
    warning: (...args: any[]) => holder.messageWarning(...args),
  },
}))

import {
  useWebFetchNetworkPolicy,
  WEB_FETCH_ALLOW_PRIVATE_CONFIG_KEY,
} from '../../src/composables/useWebFetchNetworkPolicy'

function mockWindowApi(api: Record<string, unknown>) {
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { config: api },
  })
}

beforeEach(() => {
  holder.messageError.mockReset()
  holder.messageWarning.mockReset()
  mockWindowApi({})
})

describe('useWebFetchNetworkPolicy - 加载', () => {
  it('信封 data true → 开,且按约定键读取', async () => {
    expect(WEB_FETCH_ALLOW_PRIVATE_CONFIG_KEY).toBe('network.webFetchAllowPrivateNetwork')
    const get = vi.fn().mockResolvedValue({ success: true, data: true })
    mockWindowApi({ get })
    const { allowPrivate, loadWebFetchNetworkPolicy } = useWebFetchNetworkPolicy()
    await loadWebFetchNetworkPolicy()
    expect(allowPrivate.value).toBe(true)
    expect(get).toHaveBeenCalledWith('network.webFetchAllowPrivateNetwork')
  })

  it('信封 data false → 关', async () => {
    mockWindowApi({ get: vi.fn().mockResolvedValue({ success: true, data: false }) })
    const { allowPrivate, loadWebFetchNetworkPolicy } = useWebFetchNetworkPolicy()
    await loadWebFetchNetworkPolicy()
    expect(allowPrivate.value).toBe(false)
  })

  it('非布尔 data(字符串/数字/null/对象)→ 关,不误判为开', async () => {
    for (const bad of ['true', 1, null, {}, []]) {
      mockWindowApi({ get: vi.fn().mockResolvedValue({ success: true, data: bad }) })
      const { allowPrivate, loadWebFetchNetworkPolicy } = useWebFetchNetworkPolicy()
      await loadWebFetchNetworkPolicy()
      expect(allowPrivate.value, 'data=' + JSON.stringify(bad)).toBe(false)
    }
  })

  it('失败信封 → 关(不误判为开)', async () => {
    mockWindowApi({ get: vi.fn().mockResolvedValue({ success: false, error: 'boom' }) })
    const { allowPrivate, loadWebFetchNetworkPolicy } = useWebFetchNetworkPolicy()
    await loadWebFetchNetworkPolicy()
    expect(allowPrivate.value).toBe(false)
  })

  it('API 缺失 → 静默保持关', async () => {
    mockWindowApi({})
    const { allowPrivate, loadWebFetchNetworkPolicy } = useWebFetchNetworkPolicy()
    await loadWebFetchNetworkPolicy()
    expect(allowPrivate.value).toBe(false)
  })

  it('调用异常 → 落账不中断(保持关)', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockWindowApi({ get: vi.fn().mockRejectedValue(new Error('x')) })
    const { allowPrivate, loadWebFetchNetworkPolicy } = useWebFetchNetworkPolicy()
    await loadWebFetchNetworkPolicy()
    expect(allowPrivate.value).toBe(false)
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })
})

describe('useWebFetchNetworkPolicy - 切换', () => {
  it('success:true → 翻转开与关,且按约定键写入', async () => {
    const set = vi.fn().mockResolvedValue({ success: true })
    mockWindowApi({ set })
    const { allowPrivate, handleWebFetchAllowPrivateChange } = useWebFetchNetworkPolicy()
    await handleWebFetchAllowPrivateChange(true)
    expect(allowPrivate.value).toBe(true)
    await handleWebFetchAllowPrivateChange(false)
    expect(allowPrivate.value).toBe(false)
    expect(set).toHaveBeenCalledWith('network.webFetchAllowPrivateNetwork', true)
    expect(set).toHaveBeenCalledWith('network.webFetchAllowPrivateNetwork', false)
    expect(holder.messageError).not.toHaveBeenCalled()
  })

  it('success:false → 不翻转 + 主进程文案显式提示', async () => {
    mockWindowApi({ set: vi.fn().mockResolvedValue({ success: false, error: '磁盘写入失败' }) })
    const { allowPrivate, handleWebFetchAllowPrivateChange } = useWebFetchNetworkPolicy()
    await handleWebFetchAllowPrivateChange(true)
    expect(allowPrivate.value).toBe(false)
    expect(holder.messageError).toHaveBeenCalledWith('磁盘写入失败')
  })

  it('失败无文案 → 回退通用提示', async () => {
    mockWindowApi({ set: vi.fn().mockResolvedValue({ success: false }) })
    const { allowPrivate, handleWebFetchAllowPrivateChange } = useWebFetchNetworkPolicy()
    await handleWebFetchAllowPrivateChange(true)
    expect(allowPrivate.value).toBe(false)
    expect(holder.messageError).toHaveBeenCalledTimes(1)
    expect(String(holder.messageError.mock.calls[0][0])).toContain('失败')
  })

  it('API 缺失 → 显式提示不可用,不调用', async () => {
    mockWindowApi({})
    const { allowPrivate, handleWebFetchAllowPrivateChange } = useWebFetchNetworkPolicy()
    await handleWebFetchAllowPrivateChange(true)
    expect(allowPrivate.value).toBe(false)
    expect(holder.messageWarning).toHaveBeenCalledTimes(1)
    expect(holder.messageError).not.toHaveBeenCalled()
  })

  it('调用异常 → 显式失败提示并落账', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockWindowApi({ set: vi.fn().mockRejectedValue(new Error('x')) })
    const { allowPrivate, handleWebFetchAllowPrivateChange } = useWebFetchNetworkPolicy()
    await handleWebFetchAllowPrivateChange(true)
    expect(allowPrivate.value).toBe(false)
    expect(holder.messageError).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalled()
    spy.mockRestore()
  })
})
