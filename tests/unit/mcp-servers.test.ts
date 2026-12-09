/**
 * New World - useMcpServers 单测(自 Settings.vue 抽出)
 *
 * MCP server 管理簇的直接单测:列表加载与异常降级 / 新增-编辑对话框状态 /
 * 保存新增与更新双路径(含失败与异常提示) / 删除确认门(确认与取消静默) /
 * 连接测试三态。electronAPI.mcp 全替身,ElMessage/ElMessageBox 深路径桩。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const ui = vi.hoisted(() => ({
  success: [] as string[],
  errors: [] as string[],
  confirmMode: 'ok' as 'ok' | 'cancel',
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
  },
}))

const mcpApi = vi.hoisted(() => ({
  list: vi.fn(),
  add: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  test: vi.fn(),
}))

import { useMcpServers } from '../../src/composables/useMcpServers'

function setup() {
  return useMcpServers()
}

beforeEach(() => {
  ui.success = []
  ui.errors = []
  ui.confirmMode = 'ok'
  for (const fn of Object.values(mcpApi)) fn.mockReset()
  ;(globalThis as any).window = (globalThis as any).window || {}
  ;(globalThis as any).window.electronAPI = { mcp: mcpApi }
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useMcpServers: 列表加载与对话框状态', () => {
  it('初始状态为空列表、对话框不可见', () => {
    const m = setup()
    expect(m.mcpServers.value).toEqual([])
    expect(m.mcpDialogVisible.value).toBe(false)
    expect(m.editingServer.value).toBeNull()
  })

  it('加载成功填充列表', async () => {
    mcpApi.list.mockResolvedValue({ success: true, data: [{ name: 'a' }] })
    const m = setup()
    await m.loadMcpServers()
    expect(m.mcpServers.value).toEqual([{ name: 'a' }])
  })

  it('加载失败或异常:列表不变,不上抛', async () => {
    const m = setup()
    mcpApi.list.mockResolvedValue({ success: false, error: 'boom' })
    await m.loadMcpServers()
    expect(m.mcpServers.value).toEqual([])

    mcpApi.list.mockRejectedValue(new Error('network'))
    await m.loadMcpServers()
    expect(m.mcpServers.value).toEqual([])
    expect(console.error).toHaveBeenCalled()
  })

  it('openAddDialog 清空编辑对象并打开对话框', () => {
    const m = setup()
    m.editingServer.value = { name: 'x' }
    m.openAddDialog()
    expect(m.editingServer.value).toBeNull()
    expect(m.mcpDialogVisible.value).toBe(true)
  })

  it('openEditDialog 传入浅拷贝并打开对话框', () => {
    const m = setup()
    const server = { name: 'x', url: 'http://a' }
    m.openEditDialog(server)
    expect(m.editingServer.value).toEqual(server)
    expect(m.editingServer.value).not.toBe(server)
    expect(m.mcpDialogVisible.value).toBe(true)
  })
})

describe('useMcpServers: 保存', () => {
  it('新增保存走 add 并提示,关对话框并刷新列表', async () => {
    mcpApi.add.mockResolvedValue({ success: true })
    mcpApi.list.mockResolvedValue({ success: true, data: [] })
    const m = setup()
    m.mcpDialogVisible.value = true
    await m.handleSaveMcp({ name: 'new', isEdit: false })
    expect(mcpApi.add).toHaveBeenCalledWith({ name: 'new', isEdit: false })
    expect(mcpApi.update).not.toHaveBeenCalled()
    expect(ui.success).toEqual(['添加成功'])
    expect(m.mcpDialogVisible.value).toBe(false)
    expect(mcpApi.list).toHaveBeenCalled()
  })

  it('编辑保存走 update 并提示更新成功', async () => {
    mcpApi.update.mockResolvedValue({ success: true })
    const m = setup()
    await m.handleSaveMcp({ name: 'x', isEdit: true })
    expect(mcpApi.update).toHaveBeenCalledWith({ name: 'x', isEdit: true })
    expect(ui.success).toEqual(['更新成功'])
  })

  it('保存失败按后端错误提示,对话框保持打开', async () => {
    mcpApi.add.mockResolvedValue({ success: false, error: '名称重复' })
    const m = setup()
    m.mcpDialogVisible.value = true
    await m.handleSaveMcp({ name: 'x', isEdit: false })
    expect(ui.errors).toEqual(['名称重复'])
    expect(m.mcpDialogVisible.value).toBe(true)
  })

  it('保存异常提示保存失败并记志志', async () => {
    mcpApi.add.mockRejectedValue(new Error('boom'))
    const m = setup()
    await m.handleSaveMcp({ name: 'x', isEdit: false })
    expect(ui.errors).toEqual(['保存失败'])
    expect(console.error).toHaveBeenCalled()
  })
})

describe('useMcpServers: 删除与测试', () => {
  it('删除确认后移除并刷新列表', async () => {
    mcpApi.remove.mockResolvedValue({ success: true })
    mcpApi.list.mockResolvedValue({ success: true, data: [] })
    const m = setup()
    await m.handleDeleteServer('a')
    expect(mcpApi.remove).toHaveBeenCalledWith('a')
    expect(ui.success).toEqual(['删除成功'])
    expect(mcpApi.list).toHaveBeenCalled()
  })

  it('删除取消:静默不调 remove', async () => {
    ui.confirmMode = 'cancel'
    const m = setup()
    await m.handleDeleteServer('a')
    expect(mcpApi.remove).not.toHaveBeenCalled()
    expect(ui.success).toEqual([])
  })

  it('连接测试成功与失败提示', async () => {
    const m = setup()
    mcpApi.test.mockResolvedValue({ success: true })
    await m.handleTestServer('a')
    expect(ui.success).toEqual(['连接测试成功'])

    mcpApi.test.mockResolvedValue({ success: false, error: 'timeout' })
    await m.handleTestServer('a')
    expect(ui.errors).toEqual(['连接测试失败: timeout'])
  })

  it('连接测试异常:提示并记志志,不上抛', async () => {
    const m = setup()
    mcpApi.test.mockRejectedValue(new Error('boom'))
    await m.handleTestServer('a')
    expect(ui.errors).toEqual(['连接测试失败'])
    expect(console.error).toHaveBeenCalled()
  })
})
