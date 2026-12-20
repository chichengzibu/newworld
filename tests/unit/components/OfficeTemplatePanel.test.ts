/**
 * Office 模板管理面板组件测试(用户 Office 模板目录的管理 UI)
 * 盯的是诚实呈现:内置/用户/无效三组如实渲染、点击卡片惰性加载主题预览、
 * 用户模板删除走确认门并用返回视图刷新、内置模板不可删,
 * 以及 API 缺失(降级环境)时不崩溃、如实显示不可用。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { message, messageBox } = vi.hoisted(() => ({
  message: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
  messageBox: { confirm: vi.fn() },
}))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: messageBox }))

import { createI18n } from 'vue-i18n'
import zhMessages from '../../../src/locales/zh-CN'
import OfficeTemplatePanel from '../../../src/components/settings/OfficeTemplatePanel.vue'

const i18n = createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': zhMessages } })

// el-button stub 必须 emit 带 stopPropagation 的假事件:
// 组件里删除按钮用了 @click.stop,Vue 的 withModifiers 会直接调用
// event.stopPropagation(),无参 emit 会崩。
const stubs = {
  'el-icon': { template: '<i><slot /></i>' },
  'el-button': {
    emits: ['click'],
    template: '<button @click.stop="$emit(\'click\', { stopPropagation() {} })"><slot /></button>',
  },
}

function makeEntry(id: string, label: string, extra: Record<string, unknown> = {}) {
  return { id, label, description: `${label} 的说明`, ...extra }
}

function makeView(overrides: Record<string, unknown> = {}) {
  return {
    builtin: [makeEntry('professional', '专业商务'), makeEntry('minimal', '简洁编辑')],
    user: [],
    errors: [],
    ...overrides,
  }
}

function makeTheme(id: string) {
  return {
    id,
    label: `模板 ${id}`,
    description: '预览说明',
    fontFamily: 'BrandSans',
    titleFontFamily: 'BrandSerif',
    primary: '1F3A5F',
    primaryDark: '14263D',
    accent: '0F766E',
    highlight: 'D97706',
    surface: 'F4F7FA',
    surfaceAlt: 'E9EFF5',
    text: '172033',
    muted: '64748B',
    border: 'CBD5E1',
  }
}

function installApi(overrides: Record<string, unknown> = {}) {
  const officeTemplate = {
    list: vi.fn().mockResolvedValue({ success: true, data: makeView() }),
    refresh: vi.fn().mockResolvedValue({ success: true, data: makeView() }),
    remove: vi.fn().mockResolvedValue({ success: true, data: makeView() }),
    preview: vi.fn(async (id: string) => ({ success: true, data: makeTheme(id) })),
    importMaster: vi.fn().mockResolvedValue({ success: true, data: { entry: null, view: makeView() } }),
    ...overrides,
  }
  const dialog = { openFile: vi.fn().mockResolvedValue({ canceled: true, filePaths: [] }) }
  ;(window as any).electronAPI = { officeTemplate, dialog }
  return officeTemplate
}

function mockDialogFile(picked: { canceled?: boolean; filePaths?: string[] } | undefined) {
  const openFile = vi.fn().mockResolvedValue(picked ?? { canceled: true, filePaths: [] })
  ;(window as any).electronAPI.dialog.openFile = openFile
  return openFile
}

async function mountPanel() {
  const wrapper = mount(OfficeTemplatePanel, { global: { stubs, plugins: [i18n] } })
  await flushPromises()
  await flushPromises()
  return wrapper
}

describe('OfficeTemplatePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(window as any).electronAPI = undefined
  })

  it('渲染内置/用户/无效三组与计数', async () => {
    installApi({
      list: vi.fn().mockResolvedValue({
        success: true,
        data: makeView({
          user: [makeEntry('brand', '品牌模板', { author: 'Alice' })],
          errors: [{ fileName: 'bad.json', error: 'id 与文件名不一致' }],
        }),
      }),
    })
    const wrapper = await mountPanel()
    const text = wrapper.text()
    expect(text).toContain('专业商务')
    expect(text).toContain('简洁编辑')
    expect(text).toContain('品牌模板')
    expect(text).toContain('Alice')
    expect(text).toContain('bad.json')
    expect(text).toContain('id 与文件名不一致')
    expect(text).toContain('内置 2 个')
    expect(text).toContain('用户 1 个')
    expect(text).toContain('无效 1 个')
  })

  it('加载后默认选中第一个模板并预览主题令牌', async () => {
    const api = installApi()
    const wrapper = await mountPanel()
    expect(api.preview).toHaveBeenCalledWith('professional')
    const text = wrapper.text()
    expect(text).toContain('主题预览')
    expect(text).toContain('BrandSans')
    expect(text).toContain('BrandSerif')
    expect(text).toContain('#1F3A5F')
    expect(text).toContain('主色')
    // 默认选中的卡片带选中态
    const selected = wrapper.findAll('.office-template-card--selected')
    expect(selected).toHaveLength(1)
    expect(selected[0].text()).toContain('专业商务')
  })

  it('点击用户模板卡片走 preview 通道', async () => {
    installApi({
      list: vi.fn().mockResolvedValue({
        success: true,
        data: makeView({ user: [makeEntry('brand', '品牌模板')] }),
      }),
    })
    const wrapper = await mountPanel()
    const card = wrapper.findAll('.office-template-card').find((c: any) => c.text().includes('品牌模板'))
    expect(card).toBeTruthy()
    await card!.trigger('click')
    await flushPromises()
    expect((window as any).electronAPI.officeTemplate.preview).toHaveBeenCalledWith('brand')
    expect(wrapper.text()).toContain('主题预览 · brand')
  })

  it('删除用户模板:确认后走 remove 并用返回视图刷新', async () => {
    const api = installApi({
      list: vi.fn().mockResolvedValue({
        success: true,
        data: makeView({ user: [makeEntry('brand', '品牌模板')] }),
      }),
      remove: vi.fn().mockResolvedValue({ success: true, data: makeView({ user: [] }) }),
    })
    messageBox.confirm.mockResolvedValue('confirm')
    const wrapper = await mountPanel()
    const removeBtn = wrapper.find('.office-template-card__action button')
    expect(removeBtn.text()).toContain('删除')
    await removeBtn.trigger('click')
    await flushPromises()
    expect(messageBox.confirm).toHaveBeenCalledTimes(1)
    expect(api.remove).toHaveBeenCalledWith('brand')
    expect(message.success).toHaveBeenCalledWith('已删除模板 品牌模板')
    // remove 返回最新视图 → 用户区落到空态
    expect(wrapper.text()).toContain('还没有用户模板')
  })

  it('删除用户模板:用户取消时不调用 remove', async () => {
    const api = installApi({
      list: vi.fn().mockResolvedValue({
        success: true,
        data: makeView({ user: [makeEntry('brand', '品牌模板')] }),
      }),
    })
    messageBox.confirm.mockRejectedValue(new Error('cancel'))
    const wrapper = await mountPanel()
    await wrapper.find('.office-template-card__action button').trigger('click')
    await flushPromises()
    expect(api.remove).not.toHaveBeenCalled()
    expect(message.error).not.toHaveBeenCalled()
  })

  it('内置模板没有删除按钮', async () => {
    installApi()
    const wrapper = await mountPanel()
    // 只有用户区可能有删除按钮;内置区不应出现
    const builtinSection = wrapper.findAll('.office-template-section')[0]
    expect(builtinSection.find('.office-template-card__action').exists()).toBe(false)
    expect(wrapper.findAll('.office-template-card__action')).toHaveLength(0)
  })

  it('重新扫描走 refresh 通道并提示', async () => {
    const api = installApi()
    const wrapper = await mountPanel()
    const btn = wrapper.findAll('button').find((b: any) => b.text().includes('重新扫描目录'))
    expect(btn).toBeTruthy()
    await btn!.trigger('click')
    await flushPromises()
    expect(api.refresh).toHaveBeenCalledTimes(1)
    expect(message.success).toHaveBeenCalledWith('已重新扫描模板目录')
  })

  it('预览失败时如实显示错误', async () => {
    installApi({
      preview: vi.fn(async () => ({ success: false, error: '模板不存在: professional' })),
    })
    const wrapper = await mountPanel()
    expect(wrapper.text()).toContain('模板不存在: professional')
  })

  it('模板 API 缺失时不崩溃并如实显示不可用', async () => {
    ;(window as any).electronAPI = {}
    const wrapper = await mountPanel()
    expect(wrapper.text()).toContain('模板 API 不可用')
  })

  it('列表失败时显示加载失败并可经重新扫描恢复', async () => {
    const api = installApi({
      list: vi.fn().mockResolvedValue({ success: false, error: 'ipc boom' }),
      refresh: vi.fn().mockResolvedValue({ success: true, data: makeView() }),
    })
    const wrapper = await mountPanel()
    expect(wrapper.text()).toContain('加载失败')
    const btn = wrapper.findAll('button').find((b: any) => b.text().includes('重新扫描目录'))
    await btn!.trigger('click')
    await flushPromises()
    expect(api.refresh).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('专业商务')
  })

  it('导入母版:选中文件后走 import-master 通道并刷新目录', async () => {
    const api = installApi()
    const openFile = mockDialogFile({ canceled: false, filePaths: ['C:/tpl/brand.potx'] })
    const entry = {
      id: 'brand',
      label: '品牌模板',
      description: '母版导入(PowerPoint):brand.potx',
      importedFrom: 'brand.potx',
      importedFormat: 'presentation',
    }
    api.importMaster.mockResolvedValue({
      success: true,
      data: { entry, view: makeView({ user: [entry] }) },
    })
    const wrapper = await mountPanel()
    const btn = wrapper.findAll('button').find((b: any) => b.text().includes('导入母版'))
    expect(btn).toBeTruthy()
    await btn!.trigger('click')
    await flushPromises()
    expect(openFile).toHaveBeenCalledTimes(1)
    expect(api.importMaster).toHaveBeenCalledWith('C:/tpl/brand.potx')
    expect(message.success).toHaveBeenCalledWith('已导入母版模板 品牌模板')
    expect(wrapper.text()).toContain('PowerPoint 母版')
    // 新条目自动选中并预览
    expect(api.preview).toHaveBeenCalledWith('brand')
  })

  it('导入母版:用户取消文件选择时不调用 import-master', async () => {
    const api = installApi()
    mockDialogFile({ canceled: true, filePaths: [] })
    const wrapper = await mountPanel()
    const btn = wrapper.findAll('button').find((b: any) => b.text().includes('导入母版'))
    await btn!.trigger('click')
    await flushPromises()
    expect(api.importMaster).not.toHaveBeenCalled()
    expect(message.error).not.toHaveBeenCalled()
  })

  it('导入母版:失败时如实报错', async () => {
    const api = installApi()
    mockDialogFile({ canceled: false, filePaths: ['C:/tpl/bad.potx'] })
    api.importMaster.mockResolvedValue({ success: false, error: '不是有效的 OOXML 容器' })
    const wrapper = await mountPanel()
    const btn = wrapper.findAll('button').find((b: any) => b.text().includes('导入母版'))
    await btn!.trigger('click')
    await flushPromises()
    expect(message.error).toHaveBeenCalledWith('不是有效的 OOXML 容器')
  })

  it('母版导入条目显示格式徽章', async () => {
    installApi({
      list: vi.fn().mockResolvedValue({
        success: true,
        data: makeView({
          user: [makeEntry('brand', '品牌模板', {
            importedFrom: 'brand.potx',
            importedFormat: 'presentation',
          })],
        }),
      }),
    })
    const wrapper = await mountPanel()
    expect(wrapper.text()).toContain('PowerPoint 母版')
    expect(wrapper.find('.office-template-card__master').exists()).toBe(true)
  })

  it('删除母版导入条目:确认框提到母版原件', async () => {
    const api = installApi({
      list: vi.fn().mockResolvedValue({
        success: true,
        data: makeView({
          user: [makeEntry('brand', '品牌模板', {
            importedFrom: 'brand.potx',
            importedFormat: 'presentation',
          })],
        }),
      }),
      remove: vi.fn().mockResolvedValue({ success: true, data: makeView() }),
    })
    messageBox.confirm.mockResolvedValue('confirm')
    const wrapper = await mountPanel()
    await wrapper.find('.office-template-card__action button').trigger('click')
    await flushPromises()
    expect(messageBox.confirm).toHaveBeenCalledTimes(1)
    expect(String(messageBox.confirm.mock.calls[0][0])).toContain('母版原件')
    expect(api.remove).toHaveBeenCalledWith('brand')
  })
})
