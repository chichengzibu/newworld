/**
 * New World - useMessageActions 单测(自 Chat.vue 抽出)
 *
 * 消息操作簇此前只有全视图级覆盖, 本文件补 composable 直接单测:
 * 时间格式化为时:分串 / 复制(无思考过程仅复制正文, 有思考过程拼接【思考过程】段,
 * 剪贴板写入失败提示复制失败且无成功提示)/ 重新生成(先上报最强负面接受度信号
 * verdict:rejected, 再按上一条 user 消息重发; 信号上报抛错仅 console.warn 不阻断重发;
 * 无当前会话/目标为首条消息/上一条消息非 user 角色均不重发)/ 继续生成(待核对恢复门
 * 拒绝自动重放并警告, 否则校验网关后继续)/ 放弃恢复(核对确认门通过后放弃并成功提示;
 * 无可恢复运行/非待核对直接返回; 取消确认或放弃失败不提示)。
 * chatStore / gatewayStore 全替身, navigator.clipboard.writeText 经 stubGlobal 捕获。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const ui = vi.hoisted(() => ({
  success: [] as string[],
  errors: [] as string[],
  warnings: [] as string[],
  confirmMode: 'ok' as 'ok' | 'cancel',
}))

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: {
    success: (m: string) => { ui.success.push(String(m)) },
    error: (m: string) => { ui.errors.push(String(m)) },
    warning: (m: string) => { ui.warnings.push(String(m)) },
  },
}))

vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: {
    confirm: async () => {
      if (ui.confirmMode === 'cancel') throw new Error('cancel')
    },
  },
}))

const chatStore = vi.hoisted(() => ({
  currentConversation: null as any,
  currentRecoverableRun: null as any,
  sendMessage: vi.fn(),
  continueGeneration: vi.fn(),
  abandonRecoverableRun: vi.fn(),
}))

vi.mock('@/stores/chat', () => ({
  useChatStore: () => chatStore,
}))

const gatewayStore = vi.hoisted(() => ({
  ensureRunning: vi.fn(),
}))

vi.mock('@/stores/gateway', () => ({
  useGatewayStore: () => gatewayStore,
}))

const recordAcceptance = vi.hoisted(() => vi.fn())
const writeText = vi.hoisted(() => vi.fn())

import { useMessageActions } from '../../src/composables/useMessageActions'

function makeMessage(overrides: any = {}) {
  return { id: 'm1', role: 'assistant', content: 'hello', timestamp: Date.now(), ...overrides }
}

function makeConversation(messages: any[]) {
  return { id: 'conv-1', messages }
}

beforeEach(() => {
  ui.success = []
  ui.errors = []
  ui.warnings = []
  ui.confirmMode = 'ok'
  chatStore.currentConversation = null
  chatStore.currentRecoverableRun = null
  chatStore.sendMessage.mockReset()
  chatStore.continueGeneration.mockReset()
  chatStore.abandonRecoverableRun.mockReset()
  gatewayStore.ensureRunning.mockReset()
  recordAcceptance.mockReset()
  writeText.mockReset()
  writeText.mockResolvedValue(undefined)
  gatewayStore.ensureRunning.mockResolvedValue(undefined)
  ;(globalThis as any).window = (globalThis as any).window || {}
  ;(globalThis as any).window.electronAPI = { learning: { recordAcceptance } }
  vi.stubGlobal('navigator', { clipboard: { writeText } })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('useMessageActions: formatTime', () => {
  it('时间戳格式化为 时:分 串', () => {
    const m = useMessageActions()
    expect(m.formatTime(Date.now())).toMatch(/\d{1,2}:\d{2}/)
  })
})

describe('useMessageActions: handleCopy', () => {
  it('无思考过程时仅复制正文并提示成功', async () => {
    const m = useMessageActions()
    await m.handleCopy(makeMessage({ content: '仅正文' }))
    expect(writeText).toHaveBeenCalledWith('仅正文')
    expect(ui.success).toEqual(['已复制'])
    expect(ui.errors).toEqual([])
  })

  it('有思考过程时拼接思考过程段与正文', async () => {
    const m = useMessageActions()
    await m.handleCopy(makeMessage({ thinking: '思考内容', content: '正文内容' }))
    expect(writeText).toHaveBeenCalledWith('【思考过程】\n' + '思考内容' + '\n\n' + '正文内容')
    expect(ui.success).toEqual(['已复制'])
  })

  it('剪贴板写入失败时提示复制失败且无成功提示', async () => {
    writeText.mockRejectedValue(new Error('denied'))
    const m = useMessageActions()
    await m.handleCopy(makeMessage({ content: 'x' }))
    expect(ui.errors).toEqual(['复制失败'])
    expect(ui.success).toEqual([])
  })
})

describe('useMessageActions: handleRegenerate', () => {
  it('无当前会话时直接返回零调用', async () => {
    const m = useMessageActions()
    await m.handleRegenerate('m1')
    expect(recordAcceptance).not.toHaveBeenCalled()
    expect(gatewayStore.ensureRunning).not.toHaveBeenCalled()
    expect(chatStore.sendMessage).not.toHaveBeenCalled()
  })

  it('先上报负面接受度信号再按上一条 user 消息重发', async () => {
    chatStore.currentConversation = makeConversation([
      makeMessage({ id: 'u1', role: 'user', content: '问题', providerId: 'p1', modelId: 'mo1' }),
      makeMessage({ id: 'a1', role: 'assistant', content: '回答' }),
    ])
    const m = useMessageActions()
    await m.handleRegenerate('a1')
    expect(recordAcceptance).toHaveBeenCalledWith({
      conversationId: 'conv-1',
      messageId: 'a1',
      verdict: 'rejected',
      reason: '用户点击了「重新生成」',
    })
    expect(gatewayStore.ensureRunning).toHaveBeenCalledTimes(1)
    expect(chatStore.sendMessage).toHaveBeenCalledWith('问题', 'p1', 'mo1')
  })

  it('信号上报抛错仅警告不阻断重发', async () => {
    recordAcceptance.mockImplementation(() => { throw new Error('boom') })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    chatStore.currentConversation = makeConversation([
      makeMessage({ id: 'u1', role: 'user', content: 'q', providerId: 'p', modelId: 'mo' }),
      makeMessage({ id: 'a1' }),
    ])
    const m = useMessageActions()
    await m.handleRegenerate('a1')
    expect(warnSpy).toHaveBeenCalled()
    expect(chatStore.sendMessage).toHaveBeenCalledWith('q', 'p', 'mo')
  })

  it('目标为首条消息时仍校验网关但不重发', async () => {
    chatStore.currentConversation = makeConversation([
      makeMessage({ id: 'u1', role: 'user', content: 'q' }),
      makeMessage({ id: 'a1' }),
    ])
    const m = useMessageActions()
    await m.handleRegenerate('u1')
    expect(recordAcceptance).toHaveBeenCalledTimes(1)
    expect(gatewayStore.ensureRunning).toHaveBeenCalledTimes(1)
    expect(chatStore.sendMessage).not.toHaveBeenCalled()
  })

  it('上一条消息非 user 角色时不重发', async () => {
    chatStore.currentConversation = makeConversation([
      makeMessage({ id: 'a0', role: 'assistant' }),
      makeMessage({ id: 'a1', role: 'assistant' }),
    ])
    const m = useMessageActions()
    await m.handleRegenerate('a1')
    expect(recordAcceptance).toHaveBeenCalledTimes(1)
    expect(gatewayStore.ensureRunning).toHaveBeenCalledTimes(1)
    expect(chatStore.sendMessage).not.toHaveBeenCalled()
  })
})

describe('useMessageActions: handleContinue', () => {
  it('待核对恢复门时警告且不自动重放', async () => {
    chatStore.currentRecoverableRun = { runId: 'r1', requiresReconciliation: true }
    const m = useMessageActions()
    await m.handleContinue()
    expect(ui.warnings).toEqual(['上次工具执行结果尚未核对，系统不会自动重放'])
    expect(gatewayStore.ensureRunning).not.toHaveBeenCalled()
    expect(chatStore.continueGeneration).not.toHaveBeenCalled()
  })

  it('无待核对时校验网关后继续生成', async () => {
    chatStore.currentRecoverableRun = { runId: 'r1', requiresReconciliation: false }
    const m = useMessageActions()
    await m.handleContinue()
    expect(gatewayStore.ensureRunning).toHaveBeenCalledTimes(1)
    expect(chatStore.continueGeneration).toHaveBeenCalledTimes(1)
    expect(ui.warnings).toEqual([])
  })
})

describe('useMessageActions: handleAbandonRecovery', () => {
  it('无可恢复运行时直接返回', async () => {
    const m = useMessageActions()
    await m.handleAbandonRecovery()
    expect(chatStore.abandonRecoverableRun).not.toHaveBeenCalled()
    expect(ui.success).toEqual([])
  })

  it('非待核对状态直接返回不弹确认', async () => {
    chatStore.currentRecoverableRun = { runId: 'r1', requiresReconciliation: false }
    const m = useMessageActions()
    await m.handleAbandonRecovery()
    expect(chatStore.abandonRecoverableRun).not.toHaveBeenCalled()
    expect(ui.success).toEqual([])
  })

  it('确认门通过且放弃成功后关闭 checkpoint 并提示', async () => {
    chatStore.currentRecoverableRun = { runId: 'r1', requiresReconciliation: true }
    chatStore.abandonRecoverableRun.mockResolvedValue(true)
    const m = useMessageActions()
    await m.handleAbandonRecovery()
    expect(chatStore.abandonRecoverableRun).toHaveBeenCalledWith('r1')
    expect(ui.success).toEqual(['已放弃恢复，本次 checkpoint 不再提示'])
  })

  it('确认门取消时不执行放弃', async () => {
    ui.confirmMode = 'cancel'
    chatStore.currentRecoverableRun = { runId: 'r1', requiresReconciliation: true }
    const m = useMessageActions()
    await m.handleAbandonRecovery()
    expect(chatStore.abandonRecoverableRun).not.toHaveBeenCalled()
    expect(ui.success).toEqual([])
  })

  it('放弃返回失败时不提示成功', async () => {
    chatStore.currentRecoverableRun = { runId: 'r1', requiresReconciliation: true }
    chatStore.abandonRecoverableRun.mockResolvedValue(false)
    const m = useMessageActions()
    await m.handleAbandonRecovery()
    expect(chatStore.abandonRecoverableRun).toHaveBeenCalledWith('r1')
    expect(ui.success).toEqual([])
  })
})