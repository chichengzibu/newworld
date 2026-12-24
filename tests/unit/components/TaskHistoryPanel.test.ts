/**
 * New World - TaskHistoryPanel 组件单测 (inc-175 / inc-429 / inc-438)
 *
 * 面板装配与呈现的行为级证据:task 命名空间缺失呈「不支持」态 / 统计头部取自 getStats /
 * 过滤栏与自定义网格渲染 / 行操作可见性(inc-438 收敛:详情恒在,重试仅 failed/cancelled,
 * 取消仅 running,导出/删除不再行内)/ 展开步骤提示行(小方块进度 + 失败定位 + 查看步骤详情)/
 * 详情对话框(打开+补查+内容+footer 导出/删除)/ 导出对话框(打开+内容+格式切换重取)/
 * 复制(clipboard)/ 任务过滤自定义下拉与未读新失败赤陶点(localStorage 已读标记)/ 下钻消费。
 *
 * Stub 策略(inc-438):自定义网格表替换 el-table 后,el-table/el-table-column stub 退役;
 * 行/展开箭头/步骤提示行/操作按钮直接 DOM 查询断言(data-testid="task-history-row" + 类名选择器);
 * el-dialog 桩尊重 modelValue(关闭不渲染内容,使「对话框打开」可断言),并渲染 footer 插槽。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { h } from 'vue'
import { createPinia, setActivePinia } from 'pinia'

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
import { useScheduleNotificationsStore } from '../../../src/stores/scheduleNotifications'

const FAILED_ENTRY = {
  id: 'task-1', conversationId: 'system_schedule', instruction: 'do cleanup', mode: 'safe',
  status: 'failed', steps: [{ order: 1, operation: 'filesystem', description: 'delete tmp', params: {}, status: 'failed', error: 'perm denied' }],
  summary: '', error: 'step failed', duration: 1500, createdAt: 1700000000000, retryCount: 0,
}
const SUCCESS_ENTRY = { ...FAILED_ENTRY, id: 'task-2', status: 'success', error: undefined, summary: 'done' }
const RUNNING_ENTRY = { ...FAILED_ENTRY, id: 'task-3', status: 'running', error: undefined, summary: '' }
const PENDING_ENTRY = { ...FAILED_ENTRY, id: 'task-4', status: 'pending', error: undefined, summary: '', duration: undefined }
const STATS = { total: 3, success: 1, failed: 1, cancelled: 1, byMode: { safe: 2, craft: 1 } }

/** 【inc-438】带 schedule_ 前缀的失败记录:驱动任务列名称映射、未读新失败点与步骤提示行下钻。 */
const DRILL_ENTRY = {
  ...FAILED_ENTRY,
  id: 'schedule_task-a_1700000000000',
  error: 'web_fetch 超时(步骤 3/5)',
  steps: [
    { order: 1, operation: 'web_fetch', description: '抓取竞品 A', params: {}, status: 'success' },
    { order: 2, operation: 'web_fetch', description: '抓取竞品 B', params: {}, status: 'success' },
    { order: 3, operation: 'web_fetch', description: '抓取竞品 C', params: {}, status: 'failed', error: '连接超时' },
    { order: 4, operation: 'write_doc', description: '写入周报草稿', params: {}, status: 'pending' },
    { order: 5, operation: 'notify', description: '推送通知', params: {}, status: 'pending' },
  ],
}

function makeStubs() {
  const passthrough = (cls: string) => ({
    render(this: any) { return h('div', { class: cls }, this.$slots?.default?.()) },
  })
  return {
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

async function mountPanel(entries: any[] = [FAILED_ENTRY]) {
  taskApi.queryLogs.mockResolvedValue({ success: true, data: entries })
  const wrapper = mount(TaskHistoryPanel, { global: { stubs: makeStubs() } })
  await flushPromises()
  await wrapper.vm.$nextTick()
  return wrapper
}

/** 精确文本匹配(避免「查看步骤详情」被「详情」包含误伤)。 */
function buttonsByText(wrapper: any, text: string) {
  return wrapper.findAll('.el-button-stub').filter((b: any) => b.text().trim() === text)
}

function rows(wrapper: any) {
  return wrapper.findAll('[data-testid="task-history-row"]')
}

function dialogs(wrapper: any) {
  return wrapper.findAll('.el-dialog-stub')
}

/** 按内容定位对话框(详情/导出两对话框同开时用);不存在直接 fail。 */
function requireDialogByText(wrapper: any, text: string) {
  const found = dialogs(wrapper).find((d: any) => d.text().includes(text))
  expect(found, `dialog containing "${text}" not rendered`).toBeTruthy()
  return found!
}

/** 点开任务过滤自定义下拉,返回菜单(调用方断言存在性与内容)。 */
async function openTaskMenu(wrapper: any) {
  await wrapper.find('[data-testid="task-history-task-filter"]').trigger('click')
  await wrapper.vm.$nextTick()
  return wrapper.find('.task-history__tf-menu')
}

/** 注入 electronAPI:schedule 命名空间可选(缺省 = 任务过滤不呈)。 */
function mockSchedule(tasks: Array<{ id: string; name: string }> | null): void {
  const api: any = { task: taskApi }
  if (tasks) api.schedule = { list: vi.fn().mockResolvedValue({ success: true, data: tasks }) }
  ;(globalThis as any).window.electronAPI = api
}

beforeEach(() => {
  vi.clearAllMocks()
  // inc-429: 面板接入 scheduleNotifications store(下钻标记),挂载需 pinia 上下文
  setActivePinia(createPinia())
  ;(globalThis as any).window.electronAPI = { task: taskApi }
  // 【inc-438】未读点依赖 localStorage 已读标记:每用例清空,保证互不串扰。
  ;(globalThis as any).window.localStorage.clear()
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

  it('task 命名空间缺失 → 呈「不支持」态,不渲染过滤栏/网格,不弹 toast', async () => {
    ;(globalThis as any).window.electronAPI = {}
    const wrapper = mount(TaskHistoryPanel, { global: { stubs: makeStubs() } })
    await flushPromises()
    expect(wrapper.text()).toContain('当前环境不支持执行记录')
    expect(wrapper.find('.task-history__grid').exists()).toBe(false)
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

  it('自定义网格渲染表头行与数据行(不再依赖 el-table)', async () => {
    const wrapper = await mountPanel([FAILED_ENTRY, SUCCESS_ENTRY])
    expect(wrapper.find('.el-table-stub').exists()).toBe(false)
    expect(rows(wrapper).length).toBe(2)
    expect(wrapper.find('.task-history__row--head').text()).toContain('时间')
    expect(wrapper.find('.task-history__row--head').text()).toContain('任务 / 指令')
  })

  it('空列表 → 呈空态文案', async () => {
    const wrapper = await mountPanel([])
    expect(wrapper.text()).toContain('暂无执行记录')
  })
})

describe('TaskHistoryPanel: 网格行与操作收敛 (inc-438)', () => {
  it('failed 记录 → 行尾仅 详情+重试,导出/删除不再行内', async () => {
    const wrapper = await mountPanel([FAILED_ENTRY])
    expect(rows(wrapper).length).toBe(1)
    expect(buttonsByText(wrapper, '详情').length).toBe(1)
    expect(buttonsByText(wrapper, '重试').length).toBe(1)
    expect(buttonsByText(wrapper, '取消').length).toBe(0)
    expect(buttonsByText(wrapper, '导出').length).toBe(0)
    expect(buttonsByText(wrapper, '删除').length).toBe(0)
  })

  it('success 记录 → 仅详情(无重试/取消)', async () => {
    const wrapper = await mountPanel([SUCCESS_ENTRY])
    expect(buttonsByText(wrapper, '详情').length).toBe(1)
    expect(buttonsByText(wrapper, '重试').length).toBe(0)
    expect(buttonsByText(wrapper, '取消').length).toBe(0)
  })

  it('pending 记录 → 仅详情', async () => {
    const wrapper = await mountPanel([PENDING_ENTRY])
    expect(buttonsByText(wrapper, '详情').length).toBe(1)
    expect(buttonsByText(wrapper, '重试').length).toBe(0)
    expect(buttonsByText(wrapper, '取消').length).toBe(0)
  })

  it('cancelled 记录 → 详情+重试(无取消)', async () => {
    const wrapper = await mountPanel([{ ...FAILED_ENTRY, id: 'task-3', status: 'cancelled' }])
    expect(buttonsByText(wrapper, '详情').length).toBe(1)
    expect(buttonsByText(wrapper, '重试').length).toBe(1)
    expect(buttonsByText(wrapper, '取消').length).toBe(0)
  })

  it('running 记录 → 详情+取消,不呈现重试(取消仅 running)', async () => {
    const wrapper = await mountPanel([RUNNING_ENTRY])
    expect(buttonsByText(wrapper, '详情').length).toBe(1)
    expect(buttonsByText(wrapper, '取消').length).toBe(1)
    expect(buttonsByText(wrapper, '重试').length).toBe(0)
  })

  it('failed 记录 → 不呈现取消(取消仅 running)', async () => {
    const wrapper = await mountPanel([FAILED_ENTRY])
    expect(buttonsByText(wrapper, '取消').length).toBe(0)
  })

  it('状态标签与模式标签呈现(failed→失败,safe→纯对话)', async () => {
    const wrapper = await mountPanel([FAILED_ENTRY])
    const text = wrapper.text()
    expect(text).toContain('失败')
    expect(text).toContain('纯对话')
  })

  it('错误列红字省略呈现,无错误呈占位', async () => {
    const wrapper = await mountPanel([FAILED_ENTRY, SUCCESS_ENTRY])
    const all = rows(wrapper)
    expect(all[0].find('.task-history__error').text()).toBe('step failed')
    expect(all[1].find('.task-history__error').exists()).toBe(false)
  })
})

describe('TaskHistoryPanel: 展开与步骤提示行 (inc-438)', () => {
  it('有 steps 的行呈展开箭头;点击行展开步骤提示行,再点折叠', async () => {
    const wrapper = await mountPanel([DRILL_ENTRY])
    expect(wrapper.find('.task-history__chevron').exists()).toBe(true)
    expect(wrapper.find('.task-history__drill').exists()).toBe(false)
    await rows(wrapper)[0].trigger('click')
    const drill = wrapper.find('.task-history__drill')
    expect(drill.exists()).toBe(true)
    expect(drill.findAll('.task-history__step-block').length).toBe(5)
    await rows(wrapper)[0].trigger('click')
    expect(wrapper.find('.task-history__drill').exists()).toBe(false)
  })

  it('步骤提示行文案:N 个执行步骤 + 失败步定位 + 剩余未执行', async () => {
    const wrapper = await mountPanel([DRILL_ENTRY])
    await rows(wrapper)[0].trigger('click')
    const text = wrapper.find('.task-history__drill').text()
    expect(text).toContain('5 个执行步骤')
    expect(text).toContain('步骤 3')
    expect(text).toContain('连接超时')
    expect(text).toContain('4/5')
  })

  it('步骤全成功 → 提示行呈「全部成功」', async () => {
    const allOk = {
      ...DRILL_ENTRY,
      id: 'schedule_task-b_1700000003000',
      error: undefined,
      steps: DRILL_ENTRY.steps.map((step: any) => ({ ...step, status: 'success', error: undefined })),
    }
    const wrapper = await mountPanel([allOk])
    await rows(wrapper)[0].trigger('click')
    expect(wrapper.find('.task-history__drill').text()).toContain('全部成功')
  })

  it('点击「查看步骤详情」→ 打开详情对话框(getLog 补查该行 id)', async () => {
    const wrapper = await mountPanel([DRILL_ENTRY])
    await rows(wrapper)[0].trigger('click')
    await buttonsByText(wrapper, '查看步骤详情')[0].trigger('click')
    await flushPromises()
    expect(taskApi.getLog).toHaveBeenCalledWith('schedule_task-a_1700000000000')
    expect(requireDialogByText(wrapper, '执行详情').exists()).toBe(true)
  })

  it('无 steps 的行不呈箭头,点击不展开提示行', async () => {
    const wrapper = await mountPanel([{ ...FAILED_ENTRY, id: 'task-5', steps: [] }])
    expect(wrapper.find('.task-history__chevron').exists()).toBe(false)
    await rows(wrapper)[0].trigger('click')
    expect(wrapper.find('.task-history__drill').exists()).toBe(false)
  })

  it('点击行内操作按钮不触发展开切换(.stop 阻断冒泡)', async () => {
    const wrapper = await mountPanel([DRILL_ENTRY])
    await buttonsByText(wrapper, '详情')[0].trigger('click')
    await flushPromises()
    expect(requireDialogByText(wrapper, '执行详情').exists()).toBe(true)
    expect(wrapper.find('.task-history__drill').exists()).toBe(false)
  })
})

describe('TaskHistoryPanel: 详情对话框', () => {
  it('点击详情 → getLog(id) 补查,对话框打开并呈现指令/步骤', async () => {
    const wrapper = await mountPanel([FAILED_ENTRY])
    await buttonsByText(wrapper, '详情')[0].trigger('click')
    await flushPromises()
    expect(taskApi.getLog).toHaveBeenCalledWith('task-1')
    const dialog = wrapper.find('.el-dialog-stub')
    expect(dialog.exists()).toBe(true)
    expect(dialog.text()).toContain('执行详情')
    expect(dialog.text()).toContain('do cleanup')
    expect(dialog.text()).toContain('delete tmp')
  })

  it('详情对话框关闭后不渲染内容(modelValue 守卫)', async () => {
    const wrapper = await mountPanel([FAILED_ENTRY])
    expect(wrapper.find('.el-dialog-stub').exists()).toBe(false)
  })

  it('详情对话框 footer 收敛 导出+删除+关闭(inc-438)', async () => {
    const wrapper = await mountPanel([FAILED_ENTRY])
    await buttonsByText(wrapper, '详情')[0].trigger('click')
    await flushPromises()
    const btnTexts = wrapper
      .find('.el-dialog-stub')
      .findAll('.el-button-stub')
      .map((b: any) => b.text().trim())
    expect(btnTexts).toContain('导出')
    expect(btnTexts).toContain('删除')
    expect(btnTexts).toContain('关闭')
  })
})

describe('TaskHistoryPanel: 行动作触发 composable', () => {
  /** 打开详情对话框并返回它(导出/删除已移入其 footer)。 */
  async function openDetailDialog(wrapper: any) {
    await buttonsByText(wrapper, '详情')[0].trigger('click')
    await flushPromises()
    return wrapper.find('.el-dialog-stub')
  }

  function dialogButton(dialog: any, text: string) {
    const found = dialog.findAll('.el-button-stub').find((b: any) => b.text().trim() === text)
    expect(found, `dialog button "${text}" not found`).toBeTruthy()
    return found!
  }

  it('点击重试(failed)→ 确认门 + retry(id) 调用', async () => {
    const wrapper = await mountPanel([FAILED_ENTRY])
    await buttonsByText(wrapper, '重试')[0].trigger('click')
    await flushPromises()
    expect(ElMessageBoxMock.confirm).toHaveBeenCalledTimes(1)
    expect(taskApi.retry).toHaveBeenCalledWith('task-1')
    expect(ElMessageMock.success).toHaveBeenCalled()
  })

  it('详情 footer 点击删除 → 确认门 + deleteLog(id) 调用', async () => {
    const wrapper = await mountPanel([FAILED_ENTRY])
    const dialog = await openDetailDialog(wrapper)
    await dialogButton(dialog, '删除').trigger('click')
    await flushPromises()
    expect(ElMessageBoxMock.confirm).toHaveBeenCalledTimes(1)
    expect(taskApi.deleteLog).toHaveBeenCalledWith('task-1')
    expect(ElMessageMock.success).toHaveBeenCalled()
  })

  it('详情 footer 点击导出 → exportLog(id, json),导出对话框打开并呈现内容', async () => {
    const wrapper = await mountPanel([FAILED_ENTRY])
    const dialog = await openDetailDialog(wrapper)
    await dialogButton(dialog, '导出').trigger('click')
    await flushPromises()
    expect(taskApi.exportLog).toHaveBeenCalledWith('task-1', 'json')
    const exportDialog = requireDialogByText(wrapper, '导出预览')
    expect(exportDialog.text()).toContain('{"id":"task-1"}')
  })
})

describe('TaskHistoryPanel: 导出格式切换与复制', () => {
  it('导出对话框内切换「文本」→ exportLog 以 txt 重取', async () => {
    const wrapper = await mountPanel([FAILED_ENTRY])
    await buttonsByText(wrapper, '详情')[0].trigger('click')
    await flushPromises()
    const detailDialog = wrapper.find('.el-dialog-stub')
    await detailDialog.findAll('.el-button-stub').find((b: any) => b.text().trim() === '导出')!.trigger('click')
    await flushPromises()
    taskApi.exportLog.mockResolvedValue({ success: true, data: 'text log' })
    await buttonsByText(wrapper, '文本')[0].trigger('click')
    await flushPromises()
    expect(taskApi.exportLog).toHaveBeenLastCalledWith('task-1', 'txt')
  })

  it('点击复制 → clipboard.writeText 收到导出内容', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(globalThis.navigator, 'clipboard', { value: { writeText }, configurable: true })
    const wrapper = await mountPanel([FAILED_ENTRY])
    await buttonsByText(wrapper, '详情')[0].trigger('click')
    await flushPromises()
    const detailDialog = wrapper.find('.el-dialog-stub')
    await detailDialog.findAll('.el-button-stub').find((b: any) => b.text().trim() === '导出')!.trigger('click')
    await flushPromises()
    await buttonsByText(wrapper, '复制')[0].trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith('{"id":"task-1"}')
    expect(ElMessageMock.success).toHaveBeenCalled()
  })
})

describe('TaskHistoryPanel: 取消入口(inc-181)', () => {
  it('点击取消 → 确认门 + cancelExecution(id) 调用', async () => {
    const wrapper = await mountPanel([RUNNING_ENTRY])
    await buttonsByText(wrapper, '取消')[0].trigger('click')
    await flushPromises()
    expect(ElMessageBoxMock.confirm).toHaveBeenCalledTimes(1)
    expect(taskApi.cancelExecution).toHaveBeenCalledWith('task-3')
    expect(ElMessageMock.success).toHaveBeenCalled()
  })

  it('点击取消(残留运行态)→ 降级 task:log:cancel 标记', async () => {
    taskApi.cancelExecution.mockResolvedValue({ success: true, data: false })
    const wrapper = await mountPanel([RUNNING_ENTRY])
    await buttonsByText(wrapper, '取消')[0].trigger('click')
    await flushPromises()
    expect(taskApi.cancel).toHaveBeenCalledWith('task-3')
  })
})

describe('TaskHistoryPanel: 任务过滤与下钻 (inc-429 / inc-438)', () => {
  const SCHEDULE_ENTRY_A1 = { ...FAILED_ENTRY, id: 'schedule_task-a_1700000000000' }
  const SCHEDULE_ENTRY_A2 = { ...FAILED_ENTRY, id: 'schedule_task-a_1700000001000' }
  const SCHEDULE_ENTRY_B1 = { ...FAILED_ENTRY, id: 'schedule_task-b_1700000002000' }
  const CHAT_ENTRY = { ...FAILED_ENTRY, id: 'chat_xyz_1' }

  it('调度命名空间在 → 触发器呈「全部任务」,点击展开菜单含全部+各任务', async () => {
    mockSchedule([{ id: 'task-a', name: '日报' }, { id: 'task-b', name: '备份' }])
    const wrapper = await mountPanel([{ ...SUCCESS_ENTRY, id: 'schedule_task-a_1700000000000' }])
    const trigger = wrapper.find('[data-testid="task-history-task-filter"]')
    expect(trigger.exists()).toBe(true)
    expect(trigger.text()).toContain('全部任务')
    expect(wrapper.find('.task-history__tf-menu').exists()).toBe(false)
    const menu = await openTaskMenu(wrapper)
    expect(menu.exists()).toBe(true)
    const opts = wrapper.findAll('.task-history__tf-opt')
    expect(opts.length).toBe(3)
    expect(opts[0].text()).toContain('全部任务')
    expect(opts[1].text()).toContain('日报')
    expect(opts[2].text()).toContain('备份')
    // 无未读失败 → 触发器与选项均不呈赤陶点
    expect(wrapper.find('.task-history__tf-trigger .task-history__tf-dot').exists()).toBe(false)
    expect(wrapper.findAll('.task-history__tf-menu .task-history__tf-opt .task-history__tf-dot').length).toBe(0)
  })

  it('调度命名空间缺失 → 任务过滤不呈,网格照常', async () => {
    mockSchedule(null)
    const wrapper = await mountPanel([FAILED_ENTRY])
    expect(wrapper.find('[data-testid="task-history-task-filter"]').exists()).toBe(false)
    expect(rows(wrapper).length).toBe(1)
  })

  it('schedule 日志任务列映射任务名,指令作副行;手动日志直呈指令', async () => {
    mockSchedule([{ id: 'task-a', name: '日报' }])
    const wrapper = await mountPanel([DRILL_ENTRY, FAILED_ENTRY])
    const all = rows(wrapper)
    expect(all[0].find('.task-history__task-name').text()).toBe('日报')
    expect(all[0].find('.task-history__task-sub').text()).toBe('do cleanup')
    expect(all[1].find('.task-history__task-name').text()).toBe('do cleanup')
    expect(all[1].find('.task-history__task-sub').exists()).toBe(false)
  })

  it('taskId 下钻(挂载前登记)→ 挂载即消费,列表按 id 前缀过滤,标记清空', async () => {
    mockSchedule([{ id: 'task-a', name: '日报' }])
    const store = useScheduleNotificationsStore()
    store.requestDrill({ taskId: 'task-a' })
    const wrapper = await mountPanel([SCHEDULE_ENTRY_A1, SCHEDULE_ENTRY_A2, SCHEDULE_ENTRY_B1, CHAT_ENTRY])
    expect(rows(wrapper).length).toBe(2)
    expect(store.drillRequest).toBeNull()
    // taskId 下钻不动状态过滤:queryLogs 收到空查询(任务过滤为客户端行为)
    expect(taskApi.queryLogs).toHaveBeenCalledWith({})
  })

  it('status 下钻 → queryLogs 收到状态查询参数(后端过滤)', async () => {
    mockSchedule(null)
    const store = useScheduleNotificationsStore()
    store.requestDrill({ status: 'failed' })
    await mountPanel([FAILED_ENTRY])
    expect(taskApi.queryLogs).toHaveBeenCalledWith({ status: 'failed' })
    expect(store.drillRequest).toBeNull()
  })

  it('面板在位时下钻 → watch 消费并重查,行数随过滤更新', async () => {
    mockSchedule([{ id: 'task-a', name: '日报' }])
    const wrapper = await mountPanel([SCHEDULE_ENTRY_A1, SCHEDULE_ENTRY_B1])
    expect(rows(wrapper).length).toBe(2)
    const store = useScheduleNotificationsStore()
    store.requestDrill({ taskId: 'task-a' })
    await flushPromises()
    expect(rows(wrapper).length).toBe(1)
    expect(store.drillRequest).toBeNull()
  })
})

describe('TaskHistoryPanel: 未读新失败赤陶点 (inc-438)', () => {
  const UNREAD_ENTRY = { ...FAILED_ENTRY, id: 'schedule_task-a_1700000000000' }

  it('有未读失败的任务 → 触发器左侧点 + 选项右侧点(title 有新失败)+ 图例行', async () => {
    mockSchedule([{ id: 'task-a', name: '日报' }, { id: 'task-b', name: '备份' }])
    const wrapper = await mountPanel([
      UNREAD_ENTRY,
      { ...SUCCESS_ENTRY, id: 'schedule_task-b_1700000001000' },
    ])
    // 触发器:任一未读 → 左侧赤陶点
    expect(wrapper.find('.task-history__tf-trigger .task-history__tf-dot').exists()).toBe(true)
    const menu = await openTaskMenu(wrapper)
    expect(menu.exists()).toBe(true)
    const opts = wrapper.findAll('.task-history__tf-opt')
    expect(opts[0].find('.task-history__tf-dot').exists()).toBe(false) // 全部任务
    expect(opts[1].find('.task-history__tf-dot').exists()).toBe(true) // task-a 有未读失败
    expect(opts[1].find('.task-history__tf-dot').attributes('title')).toBe('有新失败')
    expect(opts[2].find('.task-history__tf-dot').exists()).toBe(false) // task-b 仅成功记录
    // 菜单底部图例行
    expect(wrapper.find('.task-history__tf-foot').text()).toContain('赤陶点')
  })

  it('已读标记不早于失败日志 createdAt → 不计未读,不呈点', async () => {
    ;(globalThis as any).window.localStorage.setItem(
      'nw-history-read-marks',
      JSON.stringify({ 'task-a': 9999999999999 }),
    )
    mockSchedule([{ id: 'task-a', name: '日报' }])
    const wrapper = await mountPanel([UNREAD_ENTRY])
    expect(wrapper.find('.task-history__tf-trigger .task-history__tf-dot').exists()).toBe(false)
    await openTaskMenu(wrapper)
    expect(wrapper.findAll('.task-history__tf-opt')[1].find('.task-history__tf-dot').exists()).toBe(false)
  })

  it('选中未读任务 → 已读标记写入 localStorage,点消失,触发器呈任务名', async () => {
    mockSchedule([{ id: 'task-a', name: '日报' }])
    const wrapper = await mountPanel([UNREAD_ENTRY])
    expect(wrapper.find('.task-history__tf-trigger .task-history__tf-dot').exists()).toBe(true)
    await openTaskMenu(wrapper)
    await wrapper.findAll('.task-history__tf-opt')[1].trigger('click')
    await flushPromises()
    const marks = JSON.parse((globalThis as any).window.localStorage.getItem('nw-history-read-marks') ?? '{}')
    expect(typeof marks['task-a']).toBe('number')
    expect(marks['task-a']).toBeGreaterThan(1700000000000)
    // 点消失:触发器 + 重开菜单的选项
    expect(wrapper.find('.task-history__tf-trigger .task-history__tf-dot').exists()).toBe(false)
    const menu = await openTaskMenu(wrapper)
    expect(menu.exists()).toBe(true)
    expect(wrapper.findAll('.task-history__tf-opt')[1].find('.task-history__tf-dot').exists()).toBe(false)
    // 触发器呈选中任务名,列表按前缀过滤(该任务 1 条)
    expect(wrapper.find('[data-testid="task-history-task-filter"]').text()).toContain('日报')
    expect(rows(wrapper).length).toBe(1)
  })

  it('选中「全部任务」→ 不写已读标记', async () => {
    mockSchedule([{ id: 'task-a', name: '日报' }])
    const wrapper = await mountPanel([UNREAD_ENTRY])
    await openTaskMenu(wrapper)
    await wrapper.findAll('.task-history__tf-opt')[0].trigger('click')
    await flushPromises()
    expect((globalThis as any).window.localStorage.getItem('nw-history-read-marks')).toBeNull()
    // 未读态保持:触发器点仍在
    expect(wrapper.find('.task-history__tf-trigger .task-history__tf-dot').exists()).toBe(true)
  })
})
