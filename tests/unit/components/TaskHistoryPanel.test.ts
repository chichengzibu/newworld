/**
 * New World - TaskHistoryPanel 组件单测 (inc-175)
 *
 * 面板装配与呈现的行为级证据:task 命名空间缺失呈「不支持」态 / 统计头部取自 getStats /
 * 过滤栏与列表渲染 / 行操作可见性(重试仅 failed/cancelled)/ 详情对话框(打开+补查+内容)/
 * 导出对话框(打开+内容+格式切换重取)/ 复制(clipboard)/ 行按钮触发 composable 动作。
 *
 * Stub 策略沿用 Schedule.test.ts 口径:el-table 不逐行迭代,el-table-column 用注入的
 * fixture 作为 scope.row 渲染单元格(行为级:断言 handler 收到该 fixture 与可见性);
 * el-dialog 桩尊重 modelValue(关闭不渲染内容,使「对话框打开」可断言),并渲染 footer 插槽。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { h } from 'vue'

const { ElMessageMock, ElMessageBoxMock } = vi.hoisted(() => ({
  ElMessageMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  ElMessageBoxMock: { confirm: vi.fn().mockResolvedValue('confirm') },
}))
vi.mock('element-plus', () => ({ ElMessage: ElMessageMock, ElMessageBox: ElMessageBoxMock }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: ElMessageMock }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: ElMessageBoxMock }))

const { taskApi } = vi.hoisted(() => {
  const taskApi: any = {
    queryLogs: vi.fn(),
    getStats: vi.fn(),
    getLog: vi.fn(),
    deleteLog: vi.fn(),
    exportLog: vi.fn(),
    retry: vi.fn(),
    cancelExecution: vi.fn(),
    cancel: vi.fn(),
  }
  ;(globalThis as any).window = (globalThis as any).window || {}
  ;(globalThis as any).window.electronAPI = { task: taskApi }
  return { taskApi }
})

import TaskHistoryPanel from '../../../src/components/schedule/TaskHistoryPanel.vue'

const FAILED_ENTRY = {
  id: 'task-1', conversationId: 'system_schedule', instruction: 'do cleanup', mode: 'safe',
  status: 'failed', steps: [{ order: 1, operation: 'filesystem', description: 'delete tmp', params: {}, status: 'failed', error: 'perm denied' }],
  summary: '', error: 'step failed', duration: 1500, createdAt: 1700000000000, retryCount: 0,
}
const SUCCESS_ENTRY = { ...FAILED_ENTRY, id: 'task-2', status: 'success', error: undefined, summary: 'done' }
const RUNNING_ENTRY = { ...FAILED_ENTRY, id: 'task-3', status: 'running', error: undefined, summary: '' }
const STATS = { total: 3, success: 1, failed: 1, cancelled: 1, byMode: { safe: 2, craft: 1 } }

function makeStubs(rowFixture: any) {
  const passthrough = (cls: string) => ({
    render(this: any) { return h('div', { class: cls }, this.$slots?.default?.()) },
  })
  return {
    'el-table': {
      props: { data: Array, stripe: Boolean, size: String },
      render(this: any) { return h('div', { class: 'el-table-stub' }, this.$slots?.default?.()) },
    },
    'el-table-column': {
      props: { label: String, prop: String, width: [String, Number], minWidth: [String, Number], fixed: [Boolean, String] },
      render(this: any) {
        const scope = { row: rowFixture, $index: 0, column: null }
        return h('div', { class: 'el-col-stub' }, this.$slots?.default?.(scope))
      },
    },
    'el-button': {
      props: { size: String, type: String, text: Boolean, loading: Boolean, disabled: Boolean },
      render(this: any) {
        const onClick = this.$attrs?.onClick
        return h('button', { class: 'el-button-stub', onClick, disabled: this.disabled || this.loading }, this.$slots?.default?.())
      },
    },
    'el-icon': passthrough('el-icon-stub'),
    'el-tag': passthrough('el-tag-stub'),
    'el-select': { props: { modelValue: [String, Number] }, emits: ['update:modelValue', 'change'], render(this: any) { return h('div', { class: 'el-select-stub' }, this.$slots?.default?.()) } },
    'el-option': { props: { label: String, value: [String, Number] }, render() { return h('option', { class: 'el-option-stub' }) } },
    'el-input': { props: { modelValue: String, placeholder: String, clearable: Boolean, size: [String, Number] }, emits: ['update:modelValue'], render() { return h('input', { class: 'el-input-stub' }) } },
    'el-dialog': {
      props: { modelValue: Boolean, title: String, width: String },
      emits: ['update:modelValue'],
      render(this: any) {
        if (!this.modelValue) return h('div', { class: 'el-dialog-closed' })
        return h('div', { class: 'el-dialog-stub' }, [
          h('div', { class: 'el-dialog-title' }, this.title),
          this.$slots?.default?.(),
          this.$slots?.footer?.(),
        ])
      },
    },
  }
}

async function mountPanel(rowFixture: any = FAILED_ENTRY) {
  const wrapper = mount(TaskHistoryPanel, { global: { stubs: makeStubs(rowFixture) } })
  await flushPromises()
  await wrapper.vm.$nextTick()
  return wrapper
}

function buttonsByText(wrapper: any, text: string) {
  return wrapper.findAll('.el-button-stub').filter((b: any) => b.text().trim().includes(text))
}

beforeEach(() => {
  vi.clearAllMocks()
  ;(globalThis as any).window.electronAPI = { task: taskApi }
  taskApi.queryLogs.mockResolvedValue({ success: true, data: [FAILED_ENTRY] })
  taskApi.getStats.mockResolvedValue({ success: true, data: STATS })
  taskApi.getLog.mockResolvedValue({ success: true, data: FAILED_ENTRY })
  taskApi.deleteLog.mockResolvedValue({ success: true, data: true })
  taskApi.exportLog.mockResolvedValue({ success: true, data: '{"id":"task-1"}' })
  taskApi.retry.mockResolvedValue({ success: true, data: { status: 'success' } })
  taskApi.cancelExecution.mockResolvedValue({ success: true, data: true })
  taskApi.cancel.mockResolvedValue({ success: true, data: true })
  ElMessageBoxMock.confirm.mockResolvedValue('confirm')
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('TaskHistoryPanel: 装配与不支持态', () => {
  it('挂载即刷新:queryLogs 与 getStats 各调用一次', async () => {
    await mountPanel()
    expect(taskApi.queryLogs).toHaveBeenCalledTimes(1)
    expect(taskApi.getStats).toHaveBeenCalledTimes(1)
  })

  it('task 命名空间缺失 → 呈「不支持」态,不渲染过滤栏/表格,不弹 toast', async () => {
    ;(globalThis as any).window.electronAPI = {}
    const wrapper = mount(TaskHistoryPanel, { global: { stubs: makeStubs(FAILED_ENTRY) } })
    await flushPromises()
    expect(wrapper.text()).toContain('当前环境不支持执行记录')
    expect(wrapper.find('.el-table-stub').exists()).toBe(false)
    expect(ElMessageMock.error).not.toHaveBeenCalled()
    expect(ElMessageMock.warning).not.toHaveBeenCalled()
  })
})

describe('TaskHistoryPanel: 统计头部与过滤栏', () => {
  it('统计徽章呈现 total/success/failed/cancelled 数字', async () => {
    const wrapper = await mountPanel()
    const text = wrapper.text()
    expect(text).toContain('总计')
    expect(text).toContain('3')
    expect(text).toContain('成功')
    expect(text).toContain('失败')
    expect(text).toContain('已取消')
  })

  it('过滤栏渲染状态选择/关键字输入/搜索按钮,头部有刷新按钮', async () => {
    const wrapper = await mountPanel()
    expect(wrapper.find('.el-select-stub').exists()).toBe(true)
    expect(wrapper.find('.el-input-stub').exists()).toBe(true)
    expect(wrapper.find('.task-history__refresh').exists()).toBe(true)
    expect(buttonsByText(wrapper, '搜索').length).toBe(1)
  })
})

describe('TaskHistoryPanel: 行渲染与操作可见性', () => {
  it('failed 记录 → 详情/重试/导出/删除 四按钮齐备', async () => {
    const wrapper = await mountPanel(FAILED_ENTRY)
    expect(buttonsByText(wrapper, '详情').length).toBe(1)
    expect(buttonsByText(wrapper, '重试').length).toBe(1)
    expect(buttonsByText(wrapper, '导出').length).toBe(1)
    expect(buttonsByText(wrapper, '删除').length).toBe(1)
  })

  it('success 记录 → 不呈现重试(重试仅 failed/cancelled)', async () => {
    const wrapper = await mountPanel(SUCCESS_ENTRY)
    expect(buttonsByText(wrapper, '详情').length).toBe(1)
    expect(buttonsByText(wrapper, '重试').length).toBe(0)
    expect(buttonsByText(wrapper, '导出').length).toBe(1)
    expect(buttonsByText(wrapper, '删除').length).toBe(1)
  })

  it('cancelled 记录 → 呈现重试', async () => {
    const wrapper = await mountPanel({ ...FAILED_ENTRY, id: 'task-3', status: 'cancelled' })
    expect(buttonsByText(wrapper, '重试').length).toBe(1)
  })

  it('状态标签与模式标签呈现(failed→失败,safe→纯对话)', async () => {
    const wrapper = await mountPanel(FAILED_ENTRY)
    const text = wrapper.text()
    expect(text).toContain('失败')
    expect(text).toContain('纯对话')
  })
})

describe('TaskHistoryPanel: 详情对话框', () => {
  it('点击详情 → getLog(id) 补查,对话框打开并呈现指令/步骤', async () => {
    const wrapper = await mountPanel(FAILED_ENTRY)
    const detailBtn = buttonsByText(wrapper, '详情')[0]
    await detailBtn.trigger('click')
    await flushPromises()
    expect(taskApi.getLog).toHaveBeenCalledWith('task-1')
    const dialog = wrapper.find('.el-dialog-stub')
    expect(dialog.exists()).toBe(true)
    expect(dialog.text()).toContain('执行详情')
    expect(dialog.text()).toContain('do cleanup')
    expect(dialog.text()).toContain('delete tmp')
  })

  it('详情对话框关闭后不渲染内容(modelValue 守卫)', async () => {
    const wrapper = await mountPanel(FAILED_ENTRY)
    expect(wrapper.find('.el-dialog-stub').exists()).toBe(false)
  })
})

describe('TaskHistoryPanel: 行动作触发 composable', () => {
  it('点击重试(failed)→ 确认门 + retry(id) 调用', async () => {
    const wrapper = await mountPanel(FAILED_ENTRY)
    const retryBtn = buttonsByText(wrapper, '重试')[0]
    await retryBtn.trigger('click')
    await flushPromises()
    expect(ElMessageBoxMock.confirm).toHaveBeenCalledTimes(1)
    expect(taskApi.retry).toHaveBeenCalledWith('task-1')
    expect(ElMessageMock.success).toHaveBeenCalled()
  })

  it('点击删除 → 确认门 + deleteLog(id) 调用', async () => {
    const wrapper = await mountPanel(FAILED_ENTRY)
    const deleteBtn = buttonsByText(wrapper, '删除')[0]
    await deleteBtn.trigger('click')
    await flushPromises()
    expect(ElMessageBoxMock.confirm).toHaveBeenCalledTimes(1)
    expect(taskApi.deleteLog).toHaveBeenCalledWith('task-1')
    expect(ElMessageMock.success).toHaveBeenCalled()
  })

  it('点击导出 → exportLog(id, json) 调用,导出对话框打开并呈现内容', async () => {
    const wrapper = await mountPanel(FAILED_ENTRY)
    const exportBtn = buttonsByText(wrapper, '导出')[0]
    await exportBtn.trigger('click')
    await flushPromises()
    expect(taskApi.exportLog).toHaveBeenCalledWith('task-1', 'json')
    const dialog = wrapper.find('.el-dialog-stub')
    expect(dialog.exists()).toBe(true)
    expect(dialog.text()).toContain('导出预览')
    expect(dialog.text()).toContain('{"id":"task-1"}')
  })
})

describe('TaskHistoryPanel: 导出格式切换与复制', () => {
  it('导出对话框内切换「文本」→ exportLog 以 txt 重取', async () => {
    const wrapper = await mountPanel(FAILED_ENTRY)
    await buttonsByText(wrapper, '导出')[0].trigger('click')
    await flushPromises()
    taskApi.exportLog.mockResolvedValue({ success: true, data: 'text log' })
    const txtBtn = buttonsByText(wrapper, '文本')[0]
    await txtBtn.trigger('click')
    await flushPromises()
    expect(taskApi.exportLog).toHaveBeenLastCalledWith('task-1', 'txt')
  })

  it('点击复制 → clipboard.writeText 收到导出内容', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(globalThis.navigator, 'clipboard', { value: { writeText }, configurable: true })
    const wrapper = await mountPanel(FAILED_ENTRY)
    await buttonsByText(wrapper, '导出')[0].trigger('click')
    await flushPromises()
    await buttonsByText(wrapper, '复制')[0].trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith('{"id":"task-1"}')
    expect(ElMessageMock.success).toHaveBeenCalled()
  })
})

describe('TaskHistoryPanel: 取消入口(inc-181)', () => {
  it('running 记录 → 呈现取消按钮,不呈现重试', async () => {
    const wrapper = await mountPanel(RUNNING_ENTRY)
    expect(buttonsByText(wrapper, '取消').length).toBe(1)
    expect(buttonsByText(wrapper, '重试').length).toBe(0)
    expect(buttonsByText(wrapper, '详情').length).toBe(1)
  })

  it('failed 记录 → 不呈现取消(取消仅 running)', async () => {
    const wrapper = await mountPanel(FAILED_ENTRY)
    expect(buttonsByText(wrapper, '取消').length).toBe(0)
  })

  it('点击取消 → 确认门 + cancelExecution(id) 调用', async () => {
    const wrapper = await mountPanel(RUNNING_ENTRY)
    const cancelBtn = buttonsByText(wrapper, '取消')[0]
    await cancelBtn.trigger('click')
    await flushPromises()
    expect(ElMessageBoxMock.confirm).toHaveBeenCalledTimes(1)
    expect(taskApi.cancelExecution).toHaveBeenCalledWith('task-3')
    expect(ElMessageMock.success).toHaveBeenCalled()
  })

  it('点击取消(残留运行态)→ 降级 task:log:cancel 标记', async () => {
    taskApi.cancelExecution.mockResolvedValue({ success: true, data: false })
    const wrapper = await mountPanel(RUNNING_ENTRY)
    await buttonsByText(wrapper, '取消')[0].trigger('click')
    await flushPromises()
    expect(taskApi.cancel).toHaveBeenCalledWith('task-3')
  })
})