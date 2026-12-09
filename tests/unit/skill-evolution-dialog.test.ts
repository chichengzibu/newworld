import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'

const { confirmMock } = vi.hoisted(() => ({
  confirmMock: vi.fn(() => Promise.resolve('confirm')),
}))

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: { success: vi.fn(), error: vi.fn() },
}))
vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: { confirm: confirmMock },
}))
vi.mock('@element-plus/icons-vue', () => ({
  Plus: { template: '<i />' },
  Refresh: { template: '<i />' },
  RefreshLeft: { template: '<i />' },
}))

import SkillEvolutionDialog from '../../src/components/skills/SkillEvolutionDialog.vue'

function installApi() {
  const api = {
    learning: {
      getSkillHistory: vi.fn().mockResolvedValue({
        success: true,
        data: [{ id: 'rev-1-1700000000000.md', revision: 1, at: 1_700_000_000_000 }],
      }),
      reviseSkill: vi.fn().mockResolvedValue({ success: true, data: { revision: 2 } }),
      rollbackSkill: vi.fn().mockResolvedValue({ success: true, data: { revision: 3 } }),
    },
  }
  ;(window as any).electronAPI = api
  return api
}

describe('SkillEvolutionDialog', () => {
  beforeEach(() => {
    confirmMock.mockClear()
  })

  it('queries history by skill id and never by filesystem path', async () => {
    const api = installApi()
    const wrapper = mount(SkillEvolutionDialog as any, {
      props: { modelValue: true, skill: { id: 'skill-1', name: '技能一' } },
    })

    await (wrapper.vm as any).loadHistory()

    expect(api.learning.getSkillHistory).toHaveBeenCalledWith('skill-1')
    expect((wrapper.vm as any).history).toHaveLength(1)
  })

  it('submits revision additions with a skill id', async () => {
    const api = installApi()
    const wrapper = mount(SkillEvolutionDialog as any, {
      props: { modelValue: true, skill: { id: 'skill-2', name: '技能二' } },
    })
    const vm = wrapper.vm as any
    vm.additionsText = '补充登录检查'
    vm.note = '用户纠正'

    await vm.submitRevision()

    expect(api.learning.reviseSkill).toHaveBeenCalledWith({
      skillId: 'skill-2',
      additions: ['补充登录检查'],
      note: '用户纠正',
      source: 'correction',
    })
  })

  it('rolls back with a history id resolved by the main process', async () => {
    const api = installApi()
    const wrapper = mount(SkillEvolutionDialog as any, {
      props: { modelValue: true, skill: { id: 'skill-3', name: '技能三' } },
    })

    await (wrapper.vm as any).rollback({
      id: 'rev-1-1700000000000.md',
      revision: 1,
      at: 1_700_000_000_000,
    })

    expect(api.learning.rollbackSkill).toHaveBeenCalledWith({
      skillId: 'skill-3',
      historyId: 'rev-1-1700000000000.md',
    })
  })
})
