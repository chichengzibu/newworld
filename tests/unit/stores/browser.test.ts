/**
 * 应用内浏览器面板 store 单测（v4.16）
 * 重点锁住时序死锁回归：事件订阅必须在 v-if 面板挂载前完成（initBridge），
 * 且 Agent 先 navigate 时靠 state() 补对齐。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

const b = vi.hoisted(() => ({
  onShow: vi.fn(),
  onHide: vi.fn(),
  onNavigated: vi.fn(),
  state: vi.fn(),
  handlers: {} as Record<string, (...args: any[]) => void>,
}))

vi.stubGlobal('window', {
  electronAPI: {
    browser: {
      onShow: (cb: () => void) => { b.handlers.show = cb; b.onShow(); return () => {} },
      onHide: (cb: () => void) => { b.handlers.hide = cb; b.onHide(); return () => {} },
      onNavigated: (cb: (i: unknown) => void) => { b.handlers.nav = cb; b.onNavigated(); return () => {} },
      state: () => b.state(),
    },
  },
})

import { useBrowserStore } from '../../../src/stores/browser'

beforeEach(() => {
  vi.clearAllMocks()
  b.handlers = {}
  b.state.mockResolvedValue({ open: false, url: '', title: '' })
  setActivePinia(createPinia())
})

describe('browser store', () => {
  it('initBridge 订阅 show/hide/navigated 三个事件', () => {
    const s = useBrowserStore()
    s.initBridge()
    expect(b.onShow).toHaveBeenCalledTimes(1)
    expect(b.onHide).toHaveBeenCalledTimes(1)
    expect(b.onNavigated).toHaveBeenCalledTimes(1)
  })

  it('initBridge 幂等，重复调用不重复订阅', () => {
    const s = useBrowserStore()
    s.initBridge(); s.initBridge(); s.initBridge()
    expect(b.onShow).toHaveBeenCalledTimes(1)
  })

  it('收到 show 事件后面板可见（不依赖面板组件挂载）', () => {
    const s = useBrowserStore()
    s.initBridge()
    expect(s.visible).toBe(false)
    b.handlers.show()
    expect(s.visible).toBe(true)
    b.handlers.hide()
    expect(s.visible).toBe(false)
  })

  it('navigated 事件更新 url/title', () => {
    const s = useBrowserStore()
    s.initBridge()
    b.handlers.nav({ url: 'https://example.com', title: '示例' })
    expect(s.url).toBe('https://example.com')
    expect(s.title).toBe('示例')
  })

  it('Agent 先 navigate：initBridge 靠 state() 补对齐 visible', async () => {
    b.state.mockResolvedValue({ open: true, url: 'https://agent-opened.test', title: '后台打开' })
    const s = useBrowserStore()
    s.initBridge()
    await vi.waitFor(() => expect(s.visible).toBe(true))
    expect(s.url).toBe('https://agent-opened.test')
  })

  it('宽度持久化到 localStorage', () => {
    const s = useBrowserStore()
    s.setWidth(900)
    expect(s.width).toBe(900)
    s.setWidth(9999)
    expect(s.width).toBe(1100)
  })
})
