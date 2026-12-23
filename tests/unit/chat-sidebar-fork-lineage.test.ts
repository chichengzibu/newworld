/**
 * inc-430: ChatSidebar 分叉血缘子行契约测试
 * 钉住三件事:
 *  ① forkInfo 带 iteration → 常驻子行「来自 · 步 N」(Share 图标 + tertiary 小字号);
 *  ② forkInfo 缺 iteration → 降级「来自父会话」(store 侧 ForkMarker.iteration 可选);
 *  ③ 有子分叉的父会话 → 原生 title「已分叉 · N 个子会话」;普通会话两者皆无。
 * 不联网: 真 pinia + 本地 seeding,无 electronAPI( store setup 对此 fail-safe)。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import { createPinia, setActivePinia } from 'pinia'
import zhMessages from '../../src/locales/zh-CN'
import ChatSidebar from '../../src/components/chat/ChatSidebar.vue'
import { useChatStore, type Conversation } from '../../src/stores/chat'

const i18n = createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': zhMessages } })

function makeConv(over: Partial<Conversation> & Pick<Conversation, 'id' | 'title'>): Conversation {
  return {
    messages: [],
    createdAt: 1,
    updatedAt: 1,
    status: 'active',
    pinned: false,
    ...over,
  }
}

async function mountSidebar() {
  const ElementPlus = (await import('element-plus')).default
  return mount(ChatSidebar, {
    props: { chatSidebarWidth: 280 },
    global: { plugins: [ElementPlus, i18n] },
  })
}

describe('ChatSidebar 分叉血缘 (inc-430)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    const store = useChatStore()
    store.conversations = [
      makeConv({ id: 'parent', title: '父会话' }),
      makeConv({ id: 'child-a', title: '分叉A', forkInfo: { parentId: 'parent', checkpointId: 'cp1', at: 2, iteration: 3 } }),
      makeConv({ id: 'child-b', title: '分叉B', forkInfo: { parentId: 'parent', checkpointId: 'cp2', at: 3 } }),
      makeConv({ id: 'plain', title: '普通会话' }),
    ]
  })

  it('带 iteration 的 fork 会话渲染「来自 · 步 N」子行', async () => {
    const w = await mountSidebar()
    const hints = w.findAll('.conversation-fork-hint')
    expect(hints).toHaveLength(2)
    expect(hints[0]!.text()).toContain('来自 · 步 3')
  })

  it('缺 iteration 的 fork 会话降级「来自父会话」', async () => {
    const w = await mountSidebar()
    const hints = w.findAll('.conversation-fork-hint')
    expect(hints[1]!.text()).toContain('来自父会话')
  })

  it('普通会话无子行且 title 直接渲染', async () => {
    const w = await mountSidebar()
    const items = w.findAll('.conversation-item')
    const plain = items.find((it) => it.text().includes('普通会话'))
    expect(plain).toBeDefined()
    expect(plain!.find('.conversation-fork-hint').exists()).toBe(false)
    expect(plain!.find('.conversation-title').text()).toBe('普通会话')
  })

  it('父会话原生 title 提示子分叉数, 无子会话则无 title', async () => {
    const w = await mountSidebar()
    const items = w.findAll('.conversation-item')
    const parent = items.find((it) => it.text().includes('父会话'))!
    expect(parent.attributes('title')).toBe('已分叉 · 2 个子会话')
    const plain = items.find((it) => it.text().includes('普通会话'))!
    expect(plain.attributes('title')).toBeUndefined()
  })
})
