/**
 * New World - useChatSidebarResize 单测(自 Chat.vue 抽出)
 *
 * 侧栏宽度簇此前只有全视图级覆盖, 本文件补 composable 直接单测:
 * 默认宽度 280 / 拖拽中边界内更新与边界外忽略 / 未拖拽时 mousemove 忽略 /
 * stop 恢复 userSelect + 解绑监听 + 持久化 localStorage /
 * restoreSavedWidth 边界内采纳、越界与非数值丢弃、无存储保持默认 /
 * detachResizeListeners 仅解绑不持久化。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { useChatSidebarResize } from '../../src/composables/useChatSidebarResize'

const STORAGE_KEY = 'chatSidebarWidth'

function mousemove(clientX: number): void {
  document.dispatchEvent(new MouseEvent('mousemove', { clientX }))
}
function mouseup(): void {
  document.dispatchEvent(new MouseEvent('mouseup'))
}

beforeEach(() => {
  localStorage.clear()
  document.body.style.userSelect = ''
})

describe('useChatSidebarResize - 宽度状态与拖拽', () => {
  it('默认宽度 280', () => {
    const { chatSidebarWidth } = useChatSidebarResize()
    expect(chatSidebarWidth.value).toBe(280)
  })

  it('拖拽中边界内更新宽度, 边界外(199/401)忽略', () => {
    const { chatSidebarWidth, startChatSidebarResize } = useChatSidebarResize()
    startChatSidebarResize(new MouseEvent('mousedown'))
    expect(document.body.style.userSelect).toBe('none')

    mousemove(300)
    expect(chatSidebarWidth.value).toBe(300)

    mousemove(199)
    expect(chatSidebarWidth.value).toBe(300)
    mousemove(401)
    expect(chatSidebarWidth.value).toBe(300)

    mousemove(200)
    expect(chatSidebarWidth.value).toBe(200)
    mousemove(400)
    expect(chatSidebarWidth.value).toBe(400)
    mouseup()
  })

  it('未拖拽时 mousemove 不改变宽度', () => {
    const { chatSidebarWidth } = useChatSidebarResize()
    mousemove(350)
    expect(chatSidebarWidth.value).toBe(280)
  })

  it('stop 恢复 userSelect、解绑监听并持久化当前宽度', () => {
    const { chatSidebarWidth, startChatSidebarResize } = useChatSidebarResize()
    startChatSidebarResize(new MouseEvent('mousedown'))
    mousemove(320)
    mouseup()

    expect(document.body.style.userSelect).toBe('')
    expect(localStorage.getItem(STORAGE_KEY)).toBe('320')

    // 解绑后再次 mousemove 不生效
    mousemove(380)
    expect(chatSidebarWidth.value).toBe(320)
    expect(localStorage.getItem(STORAGE_KEY)).toBe('320')
  })
})

describe('useChatSidebarResize - restoreSavedWidth', () => {
  it('边界内整数值被采纳', () => {
    localStorage.setItem(STORAGE_KEY, '350')
    const { chatSidebarWidth, restoreSavedWidth } = useChatSidebarResize()
    restoreSavedWidth()
    expect(chatSidebarWidth.value).toBe(350)
  })

  it('越界值(199/401)静默丢弃, 保持默认', () => {
    localStorage.setItem(STORAGE_KEY, '199')
    const a = useChatSidebarResize()
    a.restoreSavedWidth()
    expect(a.chatSidebarWidth.value).toBe(280)

    localStorage.setItem(STORAGE_KEY, '401')
    const b = useChatSidebarResize()
    b.restoreSavedWidth()
    expect(b.chatSidebarWidth.value).toBe(280)
  })

  it('非数值/空串静默丢弃', () => {
    localStorage.setItem(STORAGE_KEY, 'abc')
    const { chatSidebarWidth, restoreSavedWidth } = useChatSidebarResize()
    restoreSavedWidth()
    expect(chatSidebarWidth.value).toBe(280)

    localStorage.setItem(STORAGE_KEY, '')
    const b = useChatSidebarResize()
    b.restoreSavedWidth()
    expect(b.chatSidebarWidth.value).toBe(280)
  })

  it('无存储记录时保持默认', () => {
    const { chatSidebarWidth, restoreSavedWidth } = useChatSidebarResize()
    restoreSavedWidth()
    expect(chatSidebarWidth.value).toBe(280)
  })
})

describe('useChatSidebarResize - detachResizeListeners', () => {
  it('仅解除监听, 不持久化宽度', () => {
    const { startChatSidebarResize, detachResizeListeners } = useChatSidebarResize()
    startChatSidebarResize(new MouseEvent('mousedown'))
    detachResizeListeners()

    mousemove(300)
    mouseup()
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
  })
})
