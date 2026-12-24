/**
 * Schedule.vue — 行操作列 scope.row 行为修复测试 (v3 Step A)
 *
 * 修复点: src/views/Schedule.vue:46-48
 *   修复前: @click="openEditDialog(row)" / viewHistory(row) / handleDelete(row)
 *           —— 模板作用域里 `row` 未定义 (el-table 单元格作用域变量是 scope.row),
 *              运行时 handler 收到 undefined → remove(undefined.id) 崩, 编辑/历史传空对象
 *   修复后: @click="openEditDialog(scope.row)" / viewHistory(scope.row) / handleDelete(scope.row)
 *           —— 正确取 scope.row
 *
 * 本测试 stub el-table + el-table-column, 用 fixture 作为 "当前行" 传入 scope,
 * 断言 3 个 handler 实际收到那条 fixture (行为级证据: remove(ROW.id),
 * 历史 → store 下钻标记 taskId=ROW.id【inc-429 起替代旧 schedule.history 对话框】,
 * edit → form 被填为 ROW.name 等)。反证: handler 绝不应收到 undefined (修复前 bug 的签名)。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { h } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { useScheduleNotificationsStore } from '../../../src/stores/scheduleNotifications'

// Mock element-plus 静态方法 (Schedule.vue 从子路径取用)
const { ElMessageMock, ElMessageBoxMock } = vi.hoisted(() => ({
  ElMessageMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
  ElMessageBoxMock: { confirm: vi.fn().mockResolvedValue('confirm') }, // 模拟用户点"确认"
}))
vi.mock('element-plus', () => ({ ElMessage: ElMessageMock, ElMessageBox: ElMessageBoxMock }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: ElMessageMock }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: ElMessageBoxMock }))

// electronAPI mock (schedule 命名空间; 其它命名空间空即可)
const { api } = vi.hoisted(() => {
  const api: any = {}
  api.schedule = {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    remove: vi.fn(),      // handleDelete → schedule.remove(id)
    history: vi.fn(),     // viewHistory → schedule.history(id)
    toggle: vi.fn(),
    execute: vi.fn(),
    cancel: vi.fn(),
  }
  ;(globalThis as any).window = (globalThis as any).window || {}
  ;(globalThis as any).window.electronAPI = api
  return { api }
})

import Schedule from '../../../src/views/Schedule.vue'

// 行 fixture
const ROW = {
  id: 'sched-001',
  name: '每周清理任务',
  description: 'desc',
  instruction: 'do cleanup',
  scheduleType: 'weekly' as const,
  cron: '0 0 * * 1',
  retryCount: 2,
  enabled: true,
  createdAt: '2026-01-01T00:00:00Z',
}

/**
 * Stub 策略:
 *   - el-table: 把 default slot(el-table-column 们) 包一层, 但 **不** 做行迭代
 *     (真实 el-table 会按 data 逐行渲染 el-table-column; 测试里我们只关心 "1 行" 的
 *     scope 传导语义, 不关心多行)
 *   - el-table-column: 在 render 里调用自己的 default slot, 作用域 = 测试注入的 fixture
 *     —— 等价于真实 el-table 给某一行渲染 el-table-column 单元格时传 scope={row}
 *   - 其他组件: 最小 stub, render 原样透传 default slot
 */
function makeStubs(rowFixture: any): Record<string, any> {
  const passthrough = (cls: string) => ({
    render(this: any) {
      return h('div', { class: cls }, this.$slots?.default?.())
    },
  })
  return {
    'el-table': {
      props: { data: Array, stripe: Boolean, rowClassName: Function },
      render(this: any) {
        // 不逐行迭代, 只透传 default slot (el-table-column 们);
        // inc-437: row-class-name 按单行函数调用透传, 使「过期整行置灰」等行级契约类可被单测钉扎;
        // 真实 el-table 对不存在的行不会调用 row-class-name, stub 同纪律(fixture 为空则不调)
        const rowCls =
          typeof this.rowClassName === 'function' && rowFixture != null
            ? this.rowClassName({ row: rowFixture, rowIndex: 0, $index: 0 })
            : ''
        return h('div', { class: ['el-table-stub', rowCls] }, this.$slots?.default?.())
      },
    },
    'el-table-column': {
      props: {
        label: String, prop: String, width: [String, Number],
        minWidth: [String, Number], fixed: [Boolean, String],
      },
      render(this: any) {
        // 关键: 把 fixture 作为 scope.row 传给本单元格的 default slot (按钮们)
        const scope = { row: rowFixture, $index: 0, column: null }
        return h('div', { class: 'el-col-stub' }, this.$slots?.default?.(scope))
      },
    },
    'el-button': {
      props: { size: String, type: String, text: Boolean },
      render(this: any) {
        const onClick = this.$attrs?.onClick
        return h('button', { class: 'el-button-stub', onClick }, this.$slots?.default?.())
      },
    },
    'el-tag': passthrough('el-tag-stub'),
    'el-switch': {
      props: { modelValue: Boolean },
      render() { return h('input', { type: 'checkbox', class: 'el-switch-stub' }) },
    },
    'el-alert': passthrough('el-alert-stub'),
    'el-empty': passthrough('el-empty-stub'),
    'el-icon': passthrough('el-icon-stub'),
    'el-dialog': passthrough('el-dialog-stub'),
    'el-form': {
      // setup 返回绑定必上公开实例代理(options method 经 VTU stub 后未达模板 ref, 实测)
      setup() {
        return {
          validate(callback: (valid: boolean) => void) { callback(true) },
        }
      },
      render(this: any) { return h('div', { class: 'el-form-stub' }, this.$slots?.default?.()) },
    },
    'el-form-item': passthrough('el-form-item-stub'),
    'el-input': { render: () => h('input', { class: 'el-input-stub' }) },
    'el-select': passthrough('el-select-stub'),
    'el-option': { render: () => h('option', { class: 'el-option-stub' }) },
    'el-input-number': { render: () => h('input', { class: 'el-input-number-stub' }) },
    Plus: { render: () => h('i', { class: 'plus-stub' }) },
  }
}

/** inc-437: 挂载助手提升到模块级, 供「行操作契约」与「行状态渲染契约」两个 describe 共享。 */
async function mountWithRow(rowFixture: any) {
  // stub 里用 fixture 作为 scope.row (模拟真实 el-table 渲染某一行)
  const wrapper = mount(Schedule, { global: { stubs: makeStubs(rowFixture) } })
  await flushPromises()
  await wrapper.vm.$nextTick()
  return wrapper
}

describe('Schedule 行操作列 scope.row 修复 (行为级证据)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // inc-429: Schedule.vue 接入 scheduleNotifications store(顶部横幅/下钻标记),挂载需 pinia 上下文
    setActivePinia(createPinia())
    api.schedule.list.mockResolvedValue({ success: true, data: [ROW] })
    api.schedule.update.mockResolvedValue({ success: true })
    api.schedule.history.mockResolvedValue({ success: true, data: [] })
    api.schedule.remove.mockResolvedValue({ success: true })
    ElMessageBoxMock.confirm.mockResolvedValue('confirm')
  })

  it('action 列渲染出 3 个图标操作按钮 (编辑/历史/删除)', async () => {
    const wrapper = await mountWithRow(ROW)
    // inc-436: 操作列由 el-button 文本按钮收敛为 .sched-act 图标按钮(title/aria-label 契约),
    // 测试识别锚点改为 data-testid 容器, 不再靠「某列恰有 3 个 el-button」启发式。
    const actionCols = wrapper.findAll('[data-testid="schedule-row-actions"]')
    expect(actionCols.length).toBe(1)
    expect(actionCols[0].findAll('.sched-act').length).toBe(3)
  })

  it('点击"删除" → schedule.remove 收到 ROW.id (非 undefined)', async () => {
    const wrapper = await mountWithRow(ROW)
    // inc-436: 操作容器带 data-testid, 直接定位图标按钮
    const container = wrapper.find('[data-testid="schedule-row-actions"]')
    expect(container.exists()).toBe(true)
    const buttons = container.findAll('.sched-act')
    await buttons[2].trigger('click')   // 删除
    await flushPromises()
    // ElMessageBox.confirm 被调用 (handleDelete 第一步)
    expect(ElMessageBoxMock.confirm).toHaveBeenCalledTimes(1)
    // schedule.remove 被调用, 收到 ROW.id
    expect(api.schedule.remove).toHaveBeenCalledTimes(1)
    expect(api.schedule.remove).toHaveBeenCalledWith(ROW.id)
    // 反证: 绝不应收到 undefined (修复前 bug 的签名)
    const received = api.schedule.remove.mock.calls[0]?.[0]
    expect(received).not.toBe(undefined)
  })

  it('点击"历史" → store 下钻标记收到 ROW.id (inc-429: 替代旧 schedule.history 对话框)', async () => {
    const store = useScheduleNotificationsStore()
    const drillSpy = vi.spyOn(store, 'requestDrill')
    const wrapper = await mountWithRow(ROW)
    const container = wrapper.find('[data-testid="schedule-row-actions"]')
    expect(container.exists()).toBe(true)
    const buttons = container.findAll('.sched-act')
    await buttons[1].trigger('click')   // 历史
    await flushPromises()
    // inc-429: 旧独立历史对话框退役;「历史」经 store 下钻标记由同页 TaskHistoryPanel 消费。
    // 标记会被面板 watch 即刻消费清空,事后读 store 状态不可靠 → 钉调用契约。
    expect(drillSpy).toHaveBeenCalledWith({ taskId: ROW.id })
    expect(api.schedule.history).not.toHaveBeenCalled()
    drillSpy.mockRestore()
  })

  it('点击"编辑" → openEditDialog 用该 ROW 填充表单 (form.name === ROW.name)', async () => {
    const wrapper = await mountWithRow(ROW)
    const container = wrapper.find('[data-testid="schedule-row-actions"]')
    expect(container.exists()).toBe(true)
    const buttons = container.findAll('.sched-act')
    await buttons[0].trigger('click')   // 编辑
    await flushPromises()
    // openEditDialog 执行后: form 被赋值为 ROW, isEditing=true
    const vm = wrapper.vm as any
    expect(vm.isEditing).toBe(true)
    expect(vm.form.id).toBe(ROW.id)
    expect(vm.form.name).toBe(ROW.name)
    expect(vm.dialogVisible).toBe(true)
  })

  it('反证: 若 handler 收到 undefined (修复前 bug), remove 会崩 (id 为 undefined)', async () => {
    // 模拟 bug 场景: stub 传 undefined 作为 scope.row
    const wrapper = await mountWithRow(undefined)
    // inc-436: 操作容器自身带 v-if + data-testid, row 为 undefined 时整容器不渲染
    // (旧启发式在 undefined 场景恒真空通过, 此处改为非真空断言)。
    expect(wrapper.findAll('[data-testid="schedule-row-actions"]').length).toBe(0)
    expect(wrapper.findAll('.sched-act').length).toBe(0)
  })
})

/**
 * 【inc-437】任务行状态渲染契约(残余收口: 圆点/剩余条/置灰此前仅种子截图验证)。
 * 用单行 fixture 挂载, 钉死 taskDotClass / expiryView / taskRowClass 的渲染语义:
 * 红点=上次失败、绿点=上次成功、灰点=停用或过期、过期整行置灰、剩余 ≤30% 橙条。
 * 断言全走 class 契约, 不依赖 i18n 文案。
 */
describe('Schedule 任务行状态渲染契约 (inc-437)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setActivePinia(createPinia())
    api.schedule.list.mockResolvedValue({ success: true, data: [ROW] })
    api.schedule.update.mockResolvedValue({ success: true })
    api.schedule.history.mockResolvedValue({ success: true, data: [] })
    api.schedule.remove.mockResolvedValue({ success: true })
  })

  it('失败行: 红点 + 上次失败徽章', async () => {
    const wrapper = await mountWithRow({ ...ROW, lastStatus: 'failed' })
    expect(wrapper.find('.task-dot--bad').exists()).toBe(true)
    expect(wrapper.find('.task-cell__tag--bad').exists()).toBe(true)
  })

  it('成功行: 绿点且无徽章', async () => {
    const wrapper = await mountWithRow({ ...ROW, lastStatus: 'success' })
    expect(wrapper.find('.task-dot--ok').exists()).toBe(true)
    expect(wrapper.find('.task-cell__tag').exists()).toBe(false)
  })

  it('停用过行: 灰点(停用语义优先于结果语义)', async () => {
    const wrapper = await mountWithRow({ ...ROW, enabled: false, lastStatus: 'success' })
    expect(wrapper.find('.task-dot--off').exists()).toBe(true)
    expect(wrapper.find('.task-dot--ok').exists()).toBe(false)
  })

  it('过期行: 整行置灰 + 已过期徽章 + 灰点', async () => {
    const now = Date.now()
    const wrapper = await mountWithRow({
      ...ROW,
      enabled: true,
      createdAt: now - 86400000,
      expires: { kind: 'date', at: now - 1000 },
    })
    expect(wrapper.find('.schedule-row-expired').exists()).toBe(true)
    expect(wrapper.find('.task-cell__tag--mut').exists()).toBe(true)
    expect(wrapper.find('.task-dot--off').exists()).toBe(true)
  })

  it('runs 型剩余比例: ≤30% 橙条, 正常剩余不橙', async () => {
    const low = await mountWithRow({ ...ROW, expires: { kind: 'runs', maxRuns: 10 }, runCount: 8 })
    expect(low.find('.expiry-cell__fill--low').exists()).toBe(true)
    const normal = await mountWithRow({ ...ROW, expires: { kind: 'runs', maxRuns: 10 }, runCount: 2 })
    expect(normal.find('.expiry-cell__fill--low').exists()).toBe(false)
    expect(normal.find('.expiry-cell__fill--normal').exists()).toBe(true)
  })
})

/**
 * 【inc-438】对话框效果图契约:「通知」节(失败推送开关 + 预览块)、radio-seg 分段按钮、
 * notifyOnFailure 提交载荷与编辑回填(缺省/旧数据 = true 向后兼容)。
 */
describe('Schedule 对话框通知节与 seg 契约 (inc-438)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setActivePinia(createPinia())
    api.schedule.list.mockResolvedValue({ success: true, data: [ROW] })
    // 组件提交走 schedule.add; 旧 hoisted 桩只有 create 键, 此处补齐(不影响既有 describe)
    if (!api.schedule.add) api.schedule.add = vi.fn()
    api.schedule.add.mockResolvedValue({ success: true })
    api.schedule.update.mockResolvedValue({ success: true })
    ElMessageBoxMock.confirm.mockResolvedValue('confirm')
  })

  it('对话框含「通知」节:失败推送开关 + 预览块在场', async () => {
    const wrapper = await mountWithRow(ROW)
    expect(wrapper.find('[data-testid="notify-preview"]').exists()).toBe(true)
    expect(wrapper.find('.el-switch-stub').exists()).toBe(true)
    // 预览标题随表单任务名联动(空名落示例任务兜底, 不臆造具体失败数据为真实值)
    expect(wrapper.find('.notify-prev__title').text().length).toBeGreaterThan(0)
  })

  it('openEditDialog 回填:notifyOnFailure=false 保持 false, 缺省补 true', async () => {
    const wrapper = await mountWithRow(ROW)
    const vm = wrapper.vm as any
    vm.openEditDialog({ ...ROW, notifyOnFailure: false })
    expect(vm.form.notifyOnFailure).toBe(false)
    vm.openEditDialog({ ...ROW })
    expect(vm.form.notifyOnFailure).toBe(true)
  })

  it('调度类型 seg-ctrl 点击切换 form.scheduleType', async () => {
    const wrapper = await mountWithRow(ROW)
    const vm = wrapper.vm as any
    const btns = wrapper.findAll('.seg-ctrl__btn')
    expect(btns.length).toBeGreaterThanOrEqual(8)
    await btns[4].trigger('click') // 第一组第 5 个 = cron
    expect(vm.form.scheduleType).toBe('cron')
  })

  it('提交载荷携带 notifyOnFailure(编辑路径走 update)', async () => {
    const wrapper = await mountWithRow(ROW)
    const vm = wrapper.vm as any
    vm.openEditDialog(ROW)
    await vm.handleSubmit()
    await flushPromises()
    expect(api.schedule.update).toHaveBeenCalledWith(
      expect.objectContaining({ notifyOnFailure: true })
    )
  })
})
