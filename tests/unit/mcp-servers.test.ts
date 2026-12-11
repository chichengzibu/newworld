/**
 * New World - useMcpServers 单测(自 Settings.vue 抽出)
 *
 * MCP server 管理簇的直接单测:列表加载与异常降级 / 新增-编辑对话框状态 /
 * 保存新增与更新双路径(含失败与异常提示) / 删除确认门(确认与取消静默) /
 * 连接测试三态 / 运行态加载(inc-172:mcp:list-servers 零消费者收口) /
 * 运行时控制(inc-174:mcp:start-server/stop-server/start-all-enabled/stop-all 零消费者收口)。
 * electronAPI.mcp 全替身,ElMessage/ElMessageBox 深路径桩。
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

const mcpApi = vi.hoisted(() => ({
  list: vi.fn(),
  add: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  test: vi.fn(),
  listServers: vi.fn(),
  startServer: vi.fn(),
  stopServer: vi.fn(),
  startAllEnabled: vi.fn(),
  stopAll: vi.fn(),
  listTools: vi.fn(),
  listPrompts: vi.fn(),
  listResources: vi.fn(),
  readResource: vi.fn(),
  getPrompt: vi.fn(),
}))

import { useMcpServers } from '../../src/composables/useMcpServers'

function setup() {
  return useMcpServers()
}

beforeEach(() => {
  ui.success = []
  ui.errors = []
  ui.warnings = []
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

describe('useMcpServers: 运行态加载(inc-172)', () => {
  function statusOf(name: string, over: Record<string, unknown> = {}) {
    return {
      name,
      state: 'ready',
      pid: 1234,
      startedAt: Date.now(),
      lastError: null,
      toolCount: 3,
      transport: 'stdio',
      resourceCount: 0,
      promptCount: 0,
      capabilities: {},
      ...over,
    }
  }

  it('loadMcpServers 并行加载配置与运行态,状态按 name 映射', async () => {
    mcpApi.list.mockResolvedValue({ success: true, data: [{ name: 'alpha' }, { name: 'beta' }] })
    mcpApi.listServers.mockResolvedValue({
      success: true,
      data: [
        statusOf('alpha'),
        statusOf('beta', { state: 'crashed', lastError: 'boom', toolCount: 0 }),
      ],
    })
    const m = setup()
    await m.loadMcpServers()
    expect(m.mcpServers.value).toHaveLength(2)
    expect(m.mcpStatusByName.value.alpha?.state).toBe('ready')
    expect(m.mcpStatusByName.value.beta?.state).toBe('crashed')
    expect(m.mcpStatusByName.value.beta?.lastError).toBe('boom')
  })

  it('listServers API 缺失 → 配置照常加载,运行态映射为空(不谎报)', async () => {
    ;(globalThis as any).window.electronAPI = { mcp: { list: vi.fn().mockResolvedValue({ success: true, data: [{ name: 'alpha' }] }) } }
    const m = setup()
    await m.loadMcpServers()
    expect(m.mcpServers.value).toHaveLength(1)
    expect(Object.keys(m.mcpStatusByName.value)).toHaveLength(0)
  })

  it('listServers success:false → 不抛错,映射保持为空', async () => {
    mcpApi.list.mockResolvedValue({ success: true, data: [{ name: 'alpha' }] })
    mcpApi.listServers.mockResolvedValue({ success: false, error: 'main crashed' })
    const m = setup()
    await expect(m.loadMcpServers()).resolves.toBeUndefined()
    expect(m.mcpServers.value).toHaveLength(1)
    expect(Object.keys(m.mcpStatusByName.value)).toHaveLength(0)
  })

  it('listServers 调用异常 → 降级不抛错,配置不受影响', async () => {
    mcpApi.list.mockResolvedValue({ success: true, data: [{ name: 'alpha' }] })
    mcpApi.listServers.mockRejectedValue(new Error('ipc down'))
    const m = setup()
    await expect(m.loadMcpServers()).resolves.toBeUndefined()
    expect(m.mcpServers.value).toHaveLength(1)
    expect(Object.keys(m.mcpStatusByName.value)).toHaveLength(0)
    expect(console.error).toHaveBeenCalled()
  })

  it('二次加载整体覆盖映射:运行时消失的 server 如实移出', async () => {
    mcpApi.list.mockResolvedValue({ success: true, data: [] })
    mcpApi.listServers
      .mockResolvedValueOnce({ success: true, data: [statusOf('alpha'), statusOf('beta')] })
      .mockResolvedValueOnce({ success: true, data: [statusOf('alpha')] })
    const m = setup()
    await m.loadMcpServers()
    expect(m.mcpStatusByName.value.beta).toBeDefined()
    await m.loadMcpServers()
    expect(m.mcpStatusByName.value.beta).toBeUndefined()
    expect(m.mcpStatusByName.value.alpha?.state).toBe('ready')
  })

  it('配置加载失败不阻塞运行态(两路独立)', async () => {
    mcpApi.list.mockResolvedValue({ success: false, error: 'config broken' })
    mcpApi.listServers.mockResolvedValue({ success: true, data: [statusOf('alpha')] })
    const m = setup()
    await m.loadMcpServers()
    expect(m.mcpServers.value).toHaveLength(0)
    expect(m.mcpStatusByName.value.alpha?.state).toBe('ready')
  })
})

describe('useMcpServers: 运行时控制(inc-174)', () => {
  const SERVER = { name: 'alpha', transport: 'stdio', command: 'a.exe', enabled: true }

  it('handleStartServer 成功 → 以完整配置调 startServer,提示已启动并重读运行态', async () => {
    mcpApi.startServer.mockResolvedValue({ success: true, data: { name: 'alpha', state: 'ready' } })
    mcpApi.listServers.mockResolvedValue({ success: true, data: [] })
    const s = setup()
    await s.handleStartServer(SERVER)
    expect(mcpApi.startServer).toHaveBeenCalledWith(SERVER)
    expect(ui.success).toContain('"alpha" 已启动')
    expect(mcpApi.listServers).toHaveBeenCalled()
    expect(s.mcpControlPending.value.alpha).toBeUndefined()
  })

  it('handleStartServer 失败 → 提示后端错误文案,仍重读运行态', async () => {
    mcpApi.startServer.mockResolvedValue({ success: false, error: 'spawn a.exe ENOENT' })
    const s = setup()
    await s.handleStartServer(SERVER)
    expect(ui.errors.some((e) => e.includes('spawn a.exe ENOENT'))).toBe(true)
    expect(mcpApi.listServers).toHaveBeenCalled()
  })

  it('handleStartServer 调用异常 → 提示启动失败并记日志,不上抛', async () => {
    mcpApi.startServer.mockRejectedValue(new Error('boom'))
    const s = setup()
    await s.handleStartServer(SERVER)
    expect(ui.errors).toContain('启动失败')
    expect(mcpApi.listServers).toHaveBeenCalled()
  })

  it('handleStartServer API 缺失 → 显式提示不支持,不调用', async () => {
    ;(globalThis as any).window.electronAPI = { mcp: {} }
    const s = setup()
    await s.handleStartServer(SERVER)
    expect(ui.warnings).toHaveLength(1)
    expect(mcpApi.startServer).not.toHaveBeenCalled()
  })

  it('handleStartServer 防重入 → 进行中忽略重复触发,完成后解除', async () => {
    let release: (v: unknown) => void = () => {}
    mcpApi.startServer.mockReturnValue(new Promise((r) => { release = r }))
    const s = setup()
    const first = s.handleStartServer(SERVER)
    expect(s.mcpControlPending.value.alpha).toBe(true)
    await s.handleStartServer(SERVER)
    expect(mcpApi.startServer).toHaveBeenCalledTimes(1)
    release({ success: true })
    await first
    expect(s.mcpControlPending.value.alpha).toBeUndefined()
  })

  it('handleStopServer 成功 → 调 stopServer(name),提示已停止并重读运行态', async () => {
    mcpApi.stopServer.mockResolvedValue({ success: true })
    const s = setup()
    await s.handleStopServer('alpha')
    expect(mcpApi.stopServer).toHaveBeenCalledWith('alpha')
    expect(ui.success).toContain('"alpha" 已停止')
    expect(mcpApi.listServers).toHaveBeenCalled()
  })

  it('handleStopServer 失败 → 提示后端错误文案', async () => {
    mcpApi.stopServer.mockResolvedValue({ success: false, error: 'MCP Server 不存在' })
    const s = setup()
    await s.handleStopServer('alpha')
    expect(ui.errors.some((e) => e.includes('MCP Server 不存在'))).toBe(true)
  })

  it('handleStartAllEnabled 成功 → 按 ready 计数如实提示', async () => {
    mcpApi.startAllEnabled.mockResolvedValue({
      success: true,
      data: [
        { name: 'alpha', state: 'ready' },
        { name: 'beta', state: 'ready' },
        { name: 'gamma', state: 'crashed' },
      ],
    })
    const s = setup()
    await s.handleStartAllEnabled()
    expect(ui.success).toContain('已启动 2/3 个已启用服务')
    expect(mcpApi.listServers).toHaveBeenCalled()
  })

  it('handleStartAllEnabled API 缺失 → 显式提示不支持', async () => {
    ;(globalThis as any).window.electronAPI = { mcp: {} }
    const s = setup()
    await s.handleStartAllEnabled()
    expect(ui.warnings).toHaveLength(1)
    expect(mcpApi.startAllEnabled).not.toHaveBeenCalled()
  })

  it('handleStopAll 成功与失败提示', async () => {
    mcpApi.stopAll.mockResolvedValue({ success: true })
    const s = setup()
    await s.handleStopAll()
    expect(ui.success).toContain('已全部停止 MCP Server')
    mcpApi.stopAll.mockResolvedValue({ success: false, error: 'x' })
    await s.handleStopAll()
    expect(ui.errors.some((e) => e.includes('x'))).toBe(true)
  })
})

describe('useMcpServers: 能力检视图(inc-180 工具 + inc-182 提示词/资源)', () => {
  const SERVER = { name: 'alpha', transport: 'stdio', command: 'a.exe', enabled: true }

  beforeEach(() => {
    // 默认提示词/资源空目录成功,使工具聚焦用例不产生无关目录的报错噪音;单路失败用例各自覆写。
    mcpApi.listPrompts.mockResolvedValue({ success: true, data: [] })
    mcpApi.listResources.mockResolvedValue({ success: true, data: [] })
  })

  it('成功 → 按 server 名过滤,对话框打开,标题落点', async () => {
    mcpApi.listTools.mockResolvedValue({
      success: true,
      data: [
        { name: 'create_issue', description: '创建 issue', server: 'alpha', inputSchema: { type: 'object', required: ['title'] } },
        { name: 'other_tool', description: '别的', server: 'beta' },
        { name: 'list_prs', description: '列 PR', server: 'alpha' },
      ],
    })
    const s = setup()
    await s.handleInspectServer(SERVER)
    expect(s.mcpToolsDialogVisible.value).toBe(true)
    expect(s.inspectedServerName.value).toBe('alpha')
    expect(s.inspectedTools.value.map((t) => t.name)).toEqual(['create_issue', 'list_prs'])
    expect(s.mcpToolsLoading.value).toBe(false)
  })

  it('坏行过滤:无名工具剔除,坏 description/inputSchema 归一', async () => {
    mcpApi.listTools.mockResolvedValue({
      success: true,
      data: [
        { name: '', server: 'alpha' },
        { name: 'ok', server: 'alpha', description: 123, inputSchema: 'bad' },
        null,
      ],
    })
    const s = setup()
    await s.handleInspectServer(SERVER)
    expect(s.inspectedTools.value).toEqual([{ name: 'ok', description: '', inputSchema: undefined }])
  })

  it('API 缺失 → 显式提示不支持,不调用,对话框仍开呈空态', async () => {
    ;(globalThis as any).window.electronAPI = { mcp: {} }
    const s = setup()
    await s.handleInspectServer(SERVER)
    expect(ui.warnings).toHaveLength(1)
    expect(s.mcpToolsDialogVisible.value).toBe(true)
    expect(s.inspectedTools.value).toEqual([])
    expect(mcpApi.listTools).not.toHaveBeenCalled()
  })

  it('success:false → 报错提示,工具为空', async () => {
    mcpApi.listTools.mockResolvedValue({ success: false, error: '未就绪' })
    const s = setup()
    await s.handleInspectServer(SERVER)
    expect(ui.errors.some((e) => e.includes('未就绪'))).toBe(true)
    expect(s.inspectedTools.value).toEqual([])
    expect(s.mcpToolsLoading.value).toBe(false)
  })

  it('调用异常 → console.error + 报错提示,不上抛', async () => {
    mcpApi.listTools.mockRejectedValue(new Error('network'))
    const s = setup()
    await s.handleInspectServer(SERVER)
    expect(console.error).toHaveBeenCalled()
    expect(ui.errors).toContain('工具列表读取失败')
    expect(s.mcpToolsLoading.value).toBe(false)
  })

  it('提示词/资源按 server 过滤并防御归一(inc-182)', async () => {
    mcpApi.listPrompts.mockResolvedValue({
      success: true,
      data: [
        { name: 'review', description: '评审', server: 'alpha', arguments: [{ name: 'pr', required: true }, { name: 'draft' }, null] },
        { name: 'other', server: 'beta' },
      ],
    })
    mcpApi.listResources.mockResolvedValue({
      success: true,
      data: [
        { uri: 'file:///a.txt', name: 'A', description: '文件 A', mimeType: 'text/plain', server: 'alpha' },
        { uri: '', name: '', server: 'alpha' },
        { uri: 'file:///b.txt', name: 'B', server: 'beta' },
      ],
    })
    const s = setup()
    await s.handleInspectServer(SERVER)
    expect(s.inspectedPrompts.value).toEqual([
      { name: 'review', description: '评审', arguments: [{ name: 'pr', required: true }, { name: 'draft', required: false }] },
    ])
    expect(s.inspectedResources.value).toEqual([
      { uri: 'file:///a.txt', name: 'A', description: '文件 A', mimeType: 'text/plain' },
    ])
  })

  it('单路失败不阻塞其余:工具成功 + 提示词失败 → 工具仍注入(inc-182)', async () => {
    mcpApi.listTools.mockResolvedValue({ success: true, data: [{ name: 'create_issue', server: 'alpha' }] })
    mcpApi.listPrompts.mockRejectedValue(new Error('prompts down'))
    const s = setup()
    await s.handleInspectServer(SERVER)
    expect(s.inspectedTools.value.map((t) => t.name)).toEqual(['create_issue'])
    expect(s.inspectedPrompts.value).toEqual([])
    expect(ui.errors.some((e) => e.includes('提示词列表读取失败'))).toBe(true)
    expect(console.error).toHaveBeenCalled()
    expect(s.mcpToolsLoading.value).toBe(false)
  })
})

describe('useMcpServers: 资源内容检阅(inc-183)', () => {
  const RESOURCE = { uri: 'file:///a.txt', name: 'A', description: '文件 A', mimeType: 'text/plain' }

  it('文本成功 → 嵌套信封解包归一,标题落点,加载收尾', async () => {
    mcpApi.readResource.mockResolvedValue({
      success: true,
      data: { success: true, data: { contents: [{ text: 'hello', mimeType: 'text/plain' }] } },
    })
    const s = setup()
    await s.handleViewResource('alpha', RESOURCE)
    expect(mcpApi.readResource).toHaveBeenCalledWith('alpha', 'file:///a.txt')
    expect(s.inspectResourceDetail.value).not.toBeNull()
    expect(s.inspectResourceDetail.value!.title).toBe('A')
    expect(s.inspectResourceDetail.value!.contents).toEqual([{ text: 'hello', mimeType: 'text/plain' }])
    expect(s.inspectResourceDetail.value!.truncated).toBe(false)
    expect(s.inspectResourceDetail.value!.loading).toBe(false)
  })

  it('名称缺失 → 标题回退 uri;无 mimeType 文本行归一为空串', async () => {
    mcpApi.readResource.mockResolvedValue({
      success: true,
      data: { success: true, data: { contents: [{ text: 'x' }] } },
    })
    const s = setup()
    await s.handleViewResource('alpha', { ...RESOURCE, name: '' })
    expect(s.inspectResourceDetail.value!.title).toBe('file:///a.txt')
    expect(s.inspectResourceDetail.value!.contents).toEqual([{ text: 'x', mimeType: '' }])
  })

  it('二进制内容 → blob 占位呈现,不内联', async () => {
    mcpApi.readResource.mockResolvedValue({
      success: true,
      data: { success: true, data: { contents: [{ blob: 'iVBORw0KGgo=', mimeType: 'image/png' }] } },
    })
    const s = setup()
    await s.handleViewResource('alpha', RESOURCE)
    expect(s.inspectResourceDetail.value!.contents).toEqual([{ blob: 'iVBORw0KGgo=', mimeType: 'image/png' }])
  })

  it('超长文本 → 截断至上限并标注', async () => {
    mcpApi.readResource.mockResolvedValue({
      success: true,
      data: { success: true, data: { contents: [{ text: 'x'.repeat(8001), mimeType: 'text/plain' }] } },
    })
    const s = setup()
    await s.handleViewResource('alpha', RESOURCE)
    const d = s.inspectResourceDetail.value!
    expect(d.truncated).toBe(true)
    expect(d.contents[0]!.text).toHaveLength(8000)
  })

  it('坏行过滤:空行/非对象/既无文本也无 blob 的行剔除', async () => {
    mcpApi.readResource.mockResolvedValue({
      success: true,
      data: {
        success: true,
        data: { contents: [null, 'str', { mimeType: 'text/plain' }, { text: 'ok', mimeType: 'text/plain' }] },
      },
    })
    const s = setup()
    await s.handleViewResource('alpha', RESOURCE)
    expect(s.inspectResourceDetail.value!.contents).toEqual([{ text: 'ok', mimeType: 'text/plain' }])
  })

  it('内层 op.success:false → 错误提示携带服务端错误', async () => {
    mcpApi.readResource.mockResolvedValue({ success: true, data: { success: false, error: 'server 未就绪' } })
    const s = setup()
    await s.handleViewResource('alpha', RESOURCE)
    const d = s.inspectResourceDetail.value!
    expect(d.contents).toEqual([])
    expect(d.error).toContain('资源内容读取失败')
    expect(d.error).toContain('server 未就绪')
    expect(d.loading).toBe(false)
  })

  it('外层 success:false 且无信封 → 回退外层错误', async () => {
    mcpApi.readResource.mockResolvedValue({ success: false, error: 'ipc down' })
    const s = setup()
    await s.handleViewResource('alpha', RESOURCE)
    expect(s.inspectResourceDetail.value!.error).toBe('资源内容读取失败:ipc down')
  })

  it('调用异常 → console.error + 失败提示,不上抛', async () => {
    mcpApi.readResource.mockRejectedValue(new Error('network'))
    const s = setup()
    await s.handleViewResource('alpha', RESOURCE)
    expect(console.error).toHaveBeenCalled()
    expect(s.inspectResourceDetail.value!.error).toBe('资源内容读取失败')
    expect(s.inspectResourceDetail.value!.loading).toBe(false)
  })

  it('API 缺失 → 显式提示不支持,不调用', async () => {
    ;(globalThis as any).window.electronAPI = { mcp: {} }
    const s = setup()
    await s.handleViewResource('alpha', RESOURCE)
    expect(s.inspectResourceDetail.value!.error).toBe('当前环境不支持资源内容读取')
    expect(s.inspectResourceDetail.value!.loading).toBe(false)
    expect(mcpApi.readResource).not.toHaveBeenCalled()
  })

  it('竞态安全:详情已关闭后返回的过期结果直接丢弃', async () => {
    let release: (v: unknown) => void = () => {}
    mcpApi.readResource.mockReturnValue(new Promise((r) => { release = r }))
    const s = setup()
    const pending = s.handleViewResource('alpha', RESOURCE)
    expect(s.inspectResourceDetail.value!.loading).toBe(true)
    s.closeResourceDetail()
    expect(s.inspectResourceDetail.value).toBeNull()
    release({ success: true, data: { success: true, data: { contents: [{ text: 'late' }] } } })
    await pending
    expect(s.inspectResourceDetail.value).toBeNull()
  })
})

describe('useMcpServers: 提示词渲染(inc-184)', () => {

  it('handleRenderPrompt → 详情落点,generated 初始 false,且互斥作废资源检阅', () => {
    const s = setup()
    s.inspectResourceDetail.value = { serverName: 'alpha', uri: 'u', title: 'T', loading: false, error: '', contents: [], truncated: false }
    const prompt = { name: 'review_code', description: '评审', arguments: [{ name: 'pr', required: true }] }
    s.handleRenderPrompt('alpha', prompt)
    expect(s.inspectPromptDetail.value).not.toBeNull()
    expect(s.inspectPromptDetail.value!.name).toBe('review_code')
    expect(s.inspectPromptDetail.value!.description).toBe('评审')
    expect(s.inspectPromptDetail.value!.arguments).toEqual([{ name: 'pr', required: true }])
    expect(s.inspectPromptDetail.value!.generated).toBe(false)
    expect(s.inspectPromptDetail.value!.loading).toBe(false)
    expect(s.inspectResourceDetail.value).toBeNull()
  })

  it('生成文本成功 → 嵌套信封解包归一,generated 落点,description 呈现', async () => {
    mcpApi.getPrompt.mockResolvedValue({
      success: true,
      data: { success: true, data: { description: '评审提示', messages: [
        { role: 'user', content: { type: 'text', text: '请评审 PR #42' } },
        { role: 'assistant', content: { type: 'text', text: '好的' } },
      ] } },
    })
    const s = setup()
    s.handleRenderPrompt('alpha', { name: 'review_code', description: '', arguments: [] })
    await s.handleGeneratePrompt('alpha', { pr: '42' })
    expect(mcpApi.getPrompt).toHaveBeenCalledWith('alpha', 'review_code', { pr: '42' })
    const d = s.inspectPromptDetail.value!
    expect(d.generated).toBe(true)
    expect(d.loading).toBe(false)
    expect(d.description).toBe('评审提示')
    expect(d.messages).toEqual([
      { role: 'user', text: '请评审 PR #42', truncated: false },
      { role: 'assistant', text: '好的', truncated: false },
    ])
  })

  it('图像消息 → 仅呈 mimeType 占位,不携带 base64', async () => {
    mcpApi.getPrompt.mockResolvedValue({
      success: true,
      data: { success: true, data: { messages: [
        { role: 'user', content: { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' } },
      ] } },
    })
    const s = setup()
    s.handleRenderPrompt('alpha', { name: 'p', description: '', arguments: [] })
    await s.handleGeneratePrompt('alpha', {})
    expect(s.inspectPromptDetail.value!.messages).toEqual([
      { role: 'user', image: { mimeType: 'image/png' } },
    ])
  })

  it('资源消息 → 含文本呈 uri+文本,无文本呈 uri 占位', async () => {
    mcpApi.getPrompt.mockResolvedValue({
      success: true,
      data: { success: true, data: { messages: [
        { role: 'user', content: { type: 'resource', resource: { uri: 'file:///a.txt', text: '内容' } } },
        { role: 'assistant', content: { type: 'resource', resource: { uri: 'db://x' } } },
      ] } },
    })
    const s = setup()
    s.handleRenderPrompt('alpha', { name: 'p', description: '', arguments: [] })
    await s.handleGeneratePrompt('alpha', {})
    expect(s.inspectPromptDetail.value!.messages).toEqual([
      { role: 'user', resource: { uri: 'file:///a.txt', text: '内容' }, truncated: false },
      { role: 'assistant', resource: { uri: 'db://x' } },
    ])
  })

  it('超长文本 → 截断至上限并标注', async () => {
    mcpApi.getPrompt.mockResolvedValue({
      success: true,
      data: { success: true, data: { messages: [
        { role: 'user', content: { type: 'text', text: 'x'.repeat(8001) } },
      ] } },
    })
    const s = setup()
    s.handleRenderPrompt('alpha', { name: 'p', description: '', arguments: [] })
    await s.handleGeneratePrompt('alpha', {})
    const d = s.inspectPromptDetail.value!
    expect(d.messages[0]!.truncated).toBe(true)
    expect(d.messages[0]!.text).toHaveLength(8000)
  })

  it('坏行过滤:空行/非对象/无内容行剔除', async () => {
    mcpApi.getPrompt.mockResolvedValue({
      success: true,
      data: { success: true, data: { messages: [
        null, 'str', { role: 'user' }, { role: 'user', content: null },
        { role: 'user', content: { type: 'text', text: 'ok' } },
      ] } },
    })
    const s = setup()
    s.handleRenderPrompt('alpha', { name: 'p', description: '', arguments: [] })
    await s.handleGeneratePrompt('alpha', {})
    expect(s.inspectPromptDetail.value!.messages).toEqual([
      { role: 'user', text: 'ok', truncated: false },
    ])
  })

  it('内层 op.success:false → 错误提示携带服务端错误', async () => {
    mcpApi.getPrompt.mockResolvedValue({ success: true, data: { success: false, error: 'prompt 不存在' } })
    const s = setup()
    s.handleRenderPrompt('alpha', { name: 'p', description: '', arguments: [] })
    await s.handleGeneratePrompt('alpha', {})
    const d = s.inspectPromptDetail.value!
    expect(d.generated).toBe(false)
    expect(d.messages).toEqual([])
    expect(d.error).toContain('提示词渲染失败')
    expect(d.error).toContain('prompt 不存在')
    expect(d.loading).toBe(false)
  })

  it('外层 success:false 且无信封 → 回退外层错误', async () => {
    mcpApi.getPrompt.mockResolvedValue({ success: false, error: 'ipc down' })
    const s = setup()
    s.handleRenderPrompt('alpha', { name: 'p', description: '', arguments: [] })
    await s.handleGeneratePrompt('alpha', {})
    expect(s.inspectPromptDetail.value!.error).toBe('提示词渲染失败:ipc down')
  })

  it('调用异常 → console.error + 失败提示,不上抛', async () => {
    mcpApi.getPrompt.mockRejectedValue(new Error('network'))
    const s = setup()
    s.handleRenderPrompt('alpha', { name: 'p', description: '', arguments: [] })
    await s.handleGeneratePrompt('alpha', {})
    expect(console.error).toHaveBeenCalled()
    expect(s.inspectPromptDetail.value!.error).toBe('提示词渲染失败')
    expect(s.inspectPromptDetail.value!.loading).toBe(false)
  })

  it('API 缺失 → 显式提示不支持,不调用', async () => {
    ;(globalThis as any).window.electronAPI = { mcp: {} }
    const s = setup()
    s.handleRenderPrompt('alpha', { name: 'p', description: '', arguments: [] })
    await s.handleGeneratePrompt('alpha', {})
    expect(s.inspectPromptDetail.value!.error).toBe('当前环境不支持提示词渲染')
    expect(s.inspectPromptDetail.value!.loading).toBe(false)
    expect(mcpApi.getPrompt).not.toHaveBeenCalled()
  })

  it('无渲染详情时生成 → 直接返回,不调用', async () => {
    const s = setup()
    await s.handleGeneratePrompt('alpha', {})
    expect(mcpApi.getPrompt).not.toHaveBeenCalled()
    expect(s.inspectPromptDetail.value).toBeNull()
  })

  it('竞态安全:生成中关闭后返回的过期结果直接丢弃', async () => {
    let release: (v: unknown) => void = () => {}
    mcpApi.getPrompt.mockReturnValue(new Promise((r) => { release = r }))
    const s = setup()
    s.handleRenderPrompt('alpha', { name: 'p', description: '', arguments: [] })
    const pending = s.handleGeneratePrompt('alpha', {})
    expect(s.inspectPromptDetail.value!.loading).toBe(true)
    s.closePromptDetail()
    expect(s.inspectPromptDetail.value).toBeNull()
    release({ success: true, data: { success: true, data: { messages: [{ role: 'user', content: { type: 'text', text: 'late' } }] } } })
    await pending
    expect(s.inspectPromptDetail.value).toBeNull()
  })

  it('竞态安全:重复生成时第一次的过期结果被丢弃', async () => {
    let releaseFirst: (v: unknown) => void = () => {}
    let releaseSecond: (v: unknown) => void = () => {}
    let call = 0
    mcpApi.getPrompt.mockImplementation(() => new Promise((r) => { if (call++ === 0) releaseFirst = r; else releaseSecond = r }))
    const s = setup()
    s.handleRenderPrompt('alpha', { name: 'p', description: '', arguments: [] })
    const first = s.handleGeneratePrompt('alpha', { v: '1' })
    const second = s.handleGeneratePrompt('alpha', { v: '2' })
    releaseSecond({ success: true, data: { success: true, data: { messages: [{ role: 'user', content: { type: 'text', text: 'second' } }] } } })
    await second
    releaseFirst({ success: true, data: { success: true, data: { messages: [{ role: 'user', content: { type: 'text', text: 'first' } }] } } })
    await first
    expect(s.inspectPromptDetail.value!.messages).toEqual([
      { role: 'user', text: 'second', truncated: false },
    ])
  })
})

