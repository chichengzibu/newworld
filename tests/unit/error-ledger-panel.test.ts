/**
 * New World - ErrorLedgerPanel 单测(inc-179:error:summary 转活)
 *
 * 错误台账诊断面板:挂载加载/总数与类型计数/最近记录最新在前/空态/
 * API 缺失不支持态/success:false 与异常内联报错/刷新重取/坏行与坏计数值过滤。
 * icons 显式枚举桩(Refresh);el-icon/el-skeleton 桩;window.electronAPI 按用例装填。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

vi.mock('@element-plus/icons-vue', () => ({
  Refresh: { template: '<i class="refresh-stub" />' },
}))

import ErrorLedgerPanel from '../../src/components/settings/ErrorLedgerPanel.vue'

const stubs = {
  'el-icon': { template: '<i class="el-icon-stub"><slot /></i>' },
  'el-skeleton': { template: '<div class="el-skeleton-stub" />' },
}

function installApi(errors?: any): void {
  const api: Record<string, unknown> = {}
  if (errors) api.errors = errors
  ;(globalThis as any).window = (globalThis as any).window || {}
  ;(globalThis as any).window.electronAPI = api
}

function mountPanel() {
  return mount(ErrorLedgerPanel, { global: { stubs } })
}

const rec = (ts: number, kind: string, message: string) => ({ ts, kind, message, source: 'vue:errorHandler' })

describe('ErrorLedgerPanel(inc-179 错误台账诊断面板)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('挂载即加载:总数、类型计数与最近记录(最新在前)', async () => {
    const summary = vi.fn().mockResolvedValue({
      success: true,
      data: {
        total: 2,
        counts: { network: 2, auth: 1 },
        recent: [rec(1000, 'network', '错误一'), rec(2000, 'auth', '错误二')],
      },
    })
    installApi({ summary })
    const w = mountPanel()
    await flushPromises()
    expect(summary).toHaveBeenCalledTimes(1)
    expect(w.text()).toContain('总记录 2')
    expect(w.text()).toContain('network × 2')
    expect(w.text()).toContain('auth × 1')
    const messages = w.findAll('.error-ledger__message').map((n) => n.text())
    expect(messages).toEqual(['错误二', '错误一'])
    expect(w.findAll('.error-ledger__item time')).toHaveLength(2)
  })

  it('空台账呈空态', async () => {
    installApi({ summary: vi.fn().mockResolvedValue({ success: true, data: { total: 0, counts: {}, recent: [] } }) })
    const w = mountPanel()
    await flushPromises()
    expect(w.text()).toContain('暂无错误记录')
  })

  it('API 缺失呈不支持态且不调用', async () => {
    installApi()
    const w = mountPanel()
    await flushPromises()
    expect(w.text()).toContain('当前环境不支持错误台账')
  })

  it('success:false 内联报错,不谎报数据', async () => {
    installApi({ summary: vi.fn().mockResolvedValue({ success: false, error: '台账损坏' }) })
    const w = mountPanel()
    await flushPromises()
    expect(w.text()).toContain('台账损坏')
    expect(w.find('.error-ledger__overview').exists()).toBe(false)
  })

  it('调用异常内联报错', async () => {
    installApi({ summary: vi.fn().mockRejectedValue(new Error('boom')) })
    const w = mountPanel()
    await flushPromises()
    expect(w.text()).toContain('boom')
  })

  it('刷新按钮重新拉取', async () => {
    const summary = vi.fn().mockResolvedValue({ success: true, data: { total: 0, counts: {}, recent: [] } })
    installApi({ summary })
    const w = mountPanel()
    await flushPromises()
    expect(summary).toHaveBeenCalledTimes(1)
    await w.find('.error-ledger__icon-button').trigger('click')
    await flushPromises()
    expect(summary).toHaveBeenCalledTimes(2)
  })

  it('坏行过滤:非对象与非法时间戳不渲染,坏计数值不进总览', async () => {
    installApi({
      summary: vi.fn().mockResolvedValue({
        success: true,
        data: {
          total: 1,
          counts: { network: 2, bad: 'x' },
          recent: [null, { ts: 'abc', kind: 'network', message: '坏行' }, rec(1000, 'network', '好行')],
        },
      }),
    })
    const w = mountPanel()
    await flushPromises()
    expect(w.findAll('.error-ledger__item')).toHaveLength(1)
    expect(w.text()).toContain('好行')
    expect(w.text()).not.toContain('坏行')
    expect(w.text()).toContain('network × 2')
    expect(w.text()).not.toContain('bad')
  })
})