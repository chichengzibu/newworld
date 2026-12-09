/**
 * New World - useConversationActions 单测(自 Chat.vue 抽出)
 *
 * 会话管理动作簇此前只有全视图级覆盖, 本文件补 composable 直接单测:
 * 新建对话继承当前 provider/model(空值传 undefined)/ 切换会话 /
 * 会话动作分派(置顶/取消置顶/重命名有值空值取消静默/归档/导出/删除确认门)/
 * 单会话导出成功与双路失败 / 批量删除确认门 / 批量归档逐项与清选 /
 * 恢复归档 / 未知命令零调用。useChatStore 全替身, electronAPI 仅导出桩。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const ui = vi.hoisted(() => ({
  success: [] as string[],
  errors: [] as string[],
  confirmMode: 'ok' as 'ok' | 'cancel',
  promptValue: 'new-name' as string | null,
}))

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: {
    success: (m: string) => { ui.success.push(String(m)) },
    error: (m: string) => { ui.errors.push(String(m)) },
  },
}))

vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: {
    confirm: async () => {
      if (ui.confirmMode === 'cancel') throw new Error('cancel')
    },
    prompt: async () => {
      if (ui.promptValue === null) throw new Error('cancel')
      return { value: ui.promptValue }
    },
  },
}))

const store = vi.hoisted(() => ({
  selectedConversations: [] as any[],
  createConversation: vi.fn(),
  selectConversation: vi.fn(),
  pinConversation: vi.fn(),
  updateConversation: vi.fn(),
  archiveConversation: vi.fn(),
  deleteConversation: vi.fn(),
  batchDeleteConversations: vi.fn(),
  clearConversationSelection: vi.fn(),
  unarchiveConversation: vi.fn(),
}))

vi.mock('@/stores/chat', () => ({
  useChatStore: () => store,
}))

import { useConversationActions } from '../../src/composables/useConversationActions'

const exportApi = vi.fn()
;(globalThis as any).window = (globalThis as any).window || {}
;(globalThis as any).window.electronAPI = {
  conversation: { export: exportApi },
}

function setup(providerId: string | null = 'p1', modelId: string | null = 'm1') {
  return useConversationActions({
    currentProviderId: { value: providerId },
    currentModelId: { value: modelId },
  })
}

const storeFns = [
  store.createConversation,
  store.selectConversation,
  store.pinConversation,
  store.updateConversation,
  store.archiveConversation,
  store.deleteConversation,
  store.batchDeleteConversations,
  store.clearConversationSelection,
  store.unarchiveConversation,
]

beforeEach(() => {
  ui.success = []
  ui.errors = []
  ui.confirmMode = 'ok'
  ui.promptValue = 'new-name'
  store.selectedConversations = []
  exportApi.mockReset()
  for (const fn of storeFns) fn.mockReset()
})

describe('useConversationActions: 新建与切换', () => {
  it('handleNewChat 继承当前 provider/model 并提示', async () => {
    store.createConversation.mockResolvedValue({ id: 'c2' })
    const m = setup('p1', 'm1')
    await m.handleNewChat()
    expect(store.createConversation).toHaveBeenCalledWith({ providerId: 'p1', modelId: 'm1' })
    expect(ui.success).toEqual(['新对话已创建'])
  })

  it('handleNewChat 空选择传 undefined, 无会话不提示', async () => {
    store.createConversation.mockResolvedValue(null)
    const m = setup(null, null)
    await m.handleNewChat()
    expect(store.createConversation).toHaveBeenCalledWith({ providerId: undefined, modelId: undefined })
    expect(ui.success).toHaveLength(0)
  })

  it('handleSelectConversation 委托 store', () => {
    const m = setup()
    m.handleSelectConversation('c1')
    expect(store.selectConversation).toHaveBeenCalledWith('c1')
  })
})

describe('useConversationActions: 会话动作分派', () => {
  const conv = { id: 'c1', title: 'T' }

  it('pin 置顶并提示', async () => {
    store.pinConversation.mockResolvedValue(undefined)
    const m = setup()
    await m.handleConversationAction('pin', conv)
    expect(store.pinConversation).toHaveBeenCalledWith('c1', true)
    expect(ui.success).toEqual(['已置顶'])
  })

  it('unpin 取消置顶并提示', async () => {
    store.pinConversation.mockResolvedValue(undefined)
    const m = setup()
    await m.handleConversationAction('unpin', conv)
    expect(store.pinConversation).toHaveBeenCalledWith('c1', false)
    expect(ui.success).toEqual(['已取消置顶'])
  })

  it('rename 有值时更新标题并提示', async () => {
    store.updateConversation.mockResolvedValue(undefined)
    const m = setup()
    await m.handleConversationAction('rename', conv)
    expect(store.updateConversation).toHaveBeenCalledWith('c1', { title: 'new-name' })
    expect(ui.success).toEqual(['已重命名'])
  })

  it('rename 空值不更新', async () => {
    ui.promptValue = ''
    const m = setup()
    await m.handleConversationAction('rename', conv)
    expect(store.updateConversation).not.toHaveBeenCalled()
  })

  it('rename 取消 → 静默不处理(与 delete 同口径, 不上抛)', async () => {
    ui.promptValue = null
    const m = setup()
    await expect(m.handleConversationAction('rename', conv)).resolves.toBeUndefined()
    expect(store.updateConversation).not.toHaveBeenCalled()
  })

  it('archive 归档并提示', async () => {
    store.archiveConversation.mockResolvedValue(undefined)
    const m = setup()
    await m.handleConversationAction('archive', conv)
    expect(store.archiveConversation).toHaveBeenCalledWith('c1')
    expect(ui.success).toEqual(['已归档'])
  })

  it('export 走单会话导出(markdown)', async () => {
    exportApi.mockResolvedValue({ success: true, data: { filePath: 'D:/x.md' } })
    const m = setup()
    await m.handleConversationAction('export', conv)
    expect(exportApi).toHaveBeenCalledWith(conv, 'markdown')
    expect(ui.success).toEqual(['已导出到: D:/x.md'])
  })

  it('delete 确认门放行后删除', async () => {
    store.deleteConversation.mockResolvedValue(undefined)
    const m = setup()
    await m.handleConversationAction('delete', conv)
    expect(store.deleteConversation).toHaveBeenCalledWith('c1')
    expect(ui.success).toEqual(['已删除'])
  })

  it('delete 取消确认时零调用', async () => {
    ui.confirmMode = 'cancel'
    const m = setup()
    await m.handleConversationAction('delete', conv)
    expect(store.deleteConversation).not.toHaveBeenCalled()
  })

  it('未知命令零调用', async () => {
    const m = setup()
    await m.handleConversationAction('unknown-cmd', conv)
    for (const fn of storeFns) expect(fn).not.toHaveBeenCalled()
    expect(exportApi).not.toHaveBeenCalled()
  })
})

describe('useConversationActions: 单会话导出', () => {
  const conv = { id: 'c1', title: 'T' }

  it('导出失败透出 result.error', async () => {
    exportApi.mockResolvedValue({ success: false, error: 'busy' })
    const m = setup()
    await m.handleExportSingle(conv, 'pdf')
    expect(ui.errors).toEqual(['busy'])
  })

  it('导出异常透出 message, 无 message 时兜底', async () => {
    exportApi.mockRejectedValueOnce(new Error('net down'))
    exportApi.mockRejectedValueOnce({})
    const m = setup()
    await m.handleExportSingle(conv, 'pdf')
    await m.handleExportSingle(conv, 'pdf')
    expect(ui.errors).toEqual(['net down', '导出失败'])
  })
})

describe('useConversationActions: 批量操作', () => {
  it('批量删除确认后按选中集合删除', async () => {
    store.selectedConversations = ['c1', 'c2']
    store.batchDeleteConversations.mockResolvedValue(undefined)
    const m = setup()
    await m.handleBatchDelete()
    expect(store.batchDeleteConversations).toHaveBeenCalledWith(['c1', 'c2'])
    expect(ui.success).toEqual(['批量删除完成'])
  })

  it('批量删除取消时零调用', async () => {
    ui.confirmMode = 'cancel'
    store.selectedConversations = ['c1']
    const m = setup()
    await m.handleBatchDelete()
    expect(store.batchDeleteConversations).not.toHaveBeenCalled()
  })

  it('批量归档逐项执行并清选', async () => {
    store.selectedConversations = ['c1', 'c2']
    store.archiveConversation.mockResolvedValue(undefined)
    const m = setup()
    await m.handleBatchArchive()
    expect(store.archiveConversation).toHaveBeenCalledTimes(2)
    expect(store.clearConversationSelection).toHaveBeenCalledTimes(1)
    expect(ui.success).toEqual(['批量归档完成'])
  })

  it('handleUnarchive 恢复并提示', async () => {
    store.unarchiveConversation.mockResolvedValue(undefined)
    const m = setup()
    await m.handleUnarchive('c1')
    expect(store.unarchiveConversation).toHaveBeenCalledWith('c1')
    expect(ui.success).toEqual(['已恢复'])
  })
})