import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { messageBox, message } = vi.hoisted(() => ({
  messageBox: { confirm: vi.fn() },
  message: { success: vi.fn(), error: vi.fn() },
}))

vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: messageBox }))

import i18n from '../../../src/locales'
import MemoryAuditPanel from '../../../src/components/settings/MemoryAuditPanel.vue'

const edit = {
  editId: 'e7e5806d-5e36-4d3e-b2f8-ab25cc92f336',
  ts: '2026-12-05T10:00:00.000Z',
  action: 'update' as const,
  targetId: 'mem_preference',
  beforeSummary: '旧偏好：本地处理',
  afterSummary: '新偏好：云端处理',
}

function installApi() {
  const hermes = {
    getMemories: vi.fn().mockResolvedValue({
      success: true,
      data: { coreMemory: '', experienceMemory: '', memories: [] },
    }),
    listEdits: vi.fn().mockResolvedValue({ success: true, data: [edit] }),
    rollbackEdit: vi.fn().mockResolvedValue({
      success: true,
      data: {
        editId: 'rollback-id',
        originalEditId: edit.editId,
        previousCount: 2,
        restoredCount: 1,
      },
    }),
  }
  ;(window as any).electronAPI = { hermes }
  return hermes
}

describe('MemoryAuditPanel', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    messageBox.confirm.mockResolvedValue('confirm')
  })

  it('展示完整编辑摘要并可一键回滚', async () => {
    const hermes = installApi()
    const wrapper = mount(MemoryAuditPanel, {
      global: {
        plugins: [i18n],
        stubs: {
          'el-icon': { template: '<i><slot /></i>' },
          'el-skeleton': true,
        },
      },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('编辑历史与回滚')
    expect(wrapper.text()).toContain('旧偏好：本地处理')
    expect(wrapper.text()).toContain('新偏好：云端处理')

    const rollback = wrapper.findAll('button').find((button) => button.text().includes('回滚到此快照'))
    expect(rollback).toBeDefined()
    await rollback!.trigger('click')
    await flushPromises()

    expect(messageBox.confirm).toHaveBeenCalledOnce()
    expect(hermes.rollbackEdit).toHaveBeenCalledWith(edit.editId)
    expect(hermes.listEdits).toHaveBeenCalledTimes(2)
    expect(hermes.getMemories).toHaveBeenCalledOnce()
    expect(message.success).toHaveBeenCalled()
  })
})
