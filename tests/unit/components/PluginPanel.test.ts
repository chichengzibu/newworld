/**
 * 插件管理面板组件测试(插件 SDK v1 的管理 UI)
 * 盯的是诚实呈现:列表渲染与四态标签(未启用/已启用/清单错误/已停用)、
 * 启用停用走真实 IPC 调用并提示结果、清单错误插件不允许被启用,
 * 以及 API 缺失(旧 stub 环境)时不崩溃、如实显示不可用。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { message } = vi.hoisted(() => ({
  message: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: message }))

import { createI18n } from 'vue-i18n'
import PluginPanel from '../../../src/components/settings/PluginPanel.vue'
import zhMessages from '../../../src/locales/zh-CN'

const i18n = createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': zhMessages } })

const stubs = {
  'el-icon': { template: '<i><slot /></i>' },
  'el-button': { template: '<button @click="$emit(\'click\')"><slot /></button>' },
}

function makePlugin(id: string, state: string, extra: Record<string, unknown> = {}) {
  return {
    manifest: {
      id,
      name: `plugin-${id}`,
      version: '1.0.0',
      description: `plugin ${id}`,
      main: 'index.mjs',
      permissions: [],
    },
    dir: `D:/plugins/${id}`,
    enabled: state === 'active',
    state,
    tools: [],
    ...extra,
  }
}

function installApi(overrides: Record<string, unknown> = {}) {
  const plugin = {
    list: vi.fn().mockResolvedValue({ success: true, data: [] }),
    get: vi.fn().mockResolvedValue({ success: true, data: null }),
    enable: vi.fn().mockResolvedValue({ success: true, data: null }),
    disable: vi.fn().mockResolvedValue({ success: true, data: null }),
    refresh: vi.fn().mockResolvedValue({ success: true, data: { plugins: [], sync: null } }),
    install: vi.fn().mockResolvedValue({ success: true, data: { pluginId: 'x', dir: 'D:/plugins/x', plugins: [] } }),
    ...overrides,
  }
  ;(window as any).electronAPI = { plugin }
  return plugin
}

/** 挂一个 dialog.openFile mock（返回 { canceled, filePaths }） */
function mockOpenFile(impl: (...args: any[]) => any) {
  ;(window as any).electronAPI.dialog = { openFile: vi.fn(impl) }
  return (window as any).electronAPI.dialog.openFile as ReturnType<typeof vi.fn>
}

function findInstallButton(wrapper: any) {
  return wrapper.findAll('button').find((b: any) => b.text().includes('导入插件'))
}

async function mountPanel() {
  const wrapper = mount(PluginPanel, { global: { stubs, plugins: [i18n] } })
  await flushPromises()
  await flushPromises()
  return wrapper
}

/** 找到指定插件的卡片(plugin-<id> 文本定位) */
function cardOf(wrapper: any, pluginId: string) {
  const card = wrapper.findAll('.plugin-card').find((c: any) => c.text().includes(`plugin-${pluginId}`))
  expect(card, `plugin-${pluginId} 卡片应存在`).toBeTruthy()
  return card!
}

describe('PluginPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(window as any).electronAPI = undefined
  })

  it('渲染插件列表与四态标签', async () => {
    installApi({
      list: vi.fn().mockResolvedValue({
        success: true,
        data: [
          makePlugin('demo', 'active'),
          makePlugin('off', 'disabled'),
          makePlugin('broken', 'error', { error: 'manifest missing main' }),
          makePlugin('old', 'deactivated'),
        ],
      }),
    })
    const wrapper = await mountPanel()
    const text = wrapper.text()
    expect(text).toContain('plugin-demo')
    expect(text).toContain('已启用')
    expect(text).toContain('未启用')
    expect(text).toContain('清单错误')
    expect(text).toContain('已停用')
    expect(text).toContain('manifest missing main')
    // 计数如实:总数 / 已启用 / 清单错误
    expect(text).toContain('共 4 个')
    expect(text).toContain('已启用 1 个')
  })

  it('启用未启用的插件并提示结果', async () => {
    const plugin = installApi({
      list: vi.fn().mockResolvedValue({ success: true, data: [makePlugin('off', 'disabled')] }),
    })
    const wrapper = await mountPanel()
    const btn = cardOf(wrapper, 'off').find('.plugin-card__action button')
    expect(btn.text().trim()).toBe('启用')
    await btn.trigger('click')
    await flushPromises()
    expect(plugin.enable).toHaveBeenCalledWith('off')
    expect(message.success).toHaveBeenCalledWith('已启用插件 plugin-off')
    // 启用成功后自动重新拉取列表
    expect(plugin.list).toHaveBeenCalledTimes(2)
  })

  it('停用已启用的插件并提示结果', async () => {
    const plugin = installApi({
      list: vi.fn().mockResolvedValue({ success: true, data: [makePlugin('demo', 'active')] }),
    })
    const wrapper = await mountPanel()
    const btn = cardOf(wrapper, 'demo').find('.plugin-card__action button')
    expect(btn.text().trim()).toBe('停用')
    await btn.trigger('click')
    await flushPromises()
    expect(plugin.disable).toHaveBeenCalledWith('demo')
    expect(message.success).toHaveBeenCalledWith('已停用插件 plugin-demo')
  })

  it('清单错误的插件不允许启用', async () => {
    const plugin = installApi({
      list: vi.fn().mockResolvedValue({
        success: true,
        data: [makePlugin('broken', 'error', { error: 'bad manifest' })],
      }),
    })
    const wrapper = await mountPanel()
    const btn = cardOf(wrapper, 'broken').find('.plugin-card__action button')
    expect(btn.text().trim()).toBe('无法启用')
    expect((btn.element as HTMLButtonElement).disabled).toBe(true)
    await btn.trigger('click')
    await flushPromises()
    expect(plugin.enable).not.toHaveBeenCalled()
  })

  it('没有插件时显示空状态', async () => {
    installApi()
    const wrapper = await mountPanel()
    expect(wrapper.text()).toContain('还没有插件')
  })

  it('列表失败时显示加载失败并可经重新扫描恢复', async () => {
    const plugin = installApi({
      list: vi.fn().mockResolvedValue({ success: false, error: 'ipc boom' }),
    })
    const wrapper = await mountPanel()
    expect(wrapper.text()).toContain('加载失败')
    const btn = wrapper.findAll('button').find((b: any) => b.text().includes('重新扫描目录'))
    expect(btn).toBeTruthy()
    await btn!.trigger('click')
    await flushPromises()
    expect(plugin.refresh).toHaveBeenCalledTimes(1)
    // refresh 成功且返回空列表 → 失败态清除,落到空状态
    expect(wrapper.text()).not.toContain('加载失败')
    expect(wrapper.text()).toContain('还没有插件')
  })

  it('插件 API 缺失时不崩溃并如实显示不可用', async () => {
    ;(window as any).electronAPI = {}
    const wrapper = await mountPanel()
    expect(wrapper.text()).toContain('插件 API 不可用')

    ;(window as any).electronAPI = undefined
    const wrapper2 = await mountPanel()
    expect(wrapper2.text()).toContain('插件 API 不可用')
  })

  it('导入插件：选中 zip 后走 install 通道并用返回结果刷新列表', async () => {
    const plugin = installApi({
      install: vi.fn().mockResolvedValue({
        success: true,
        data: { pluginId: 'imported', dir: 'D:/plugins/imported', plugins: [makePlugin('imported', 'disabled')] },
      }),
    })
    const openFile = mockOpenFile(async () => ({ canceled: false, filePaths: ['D:/tmp/imported.zip'] }))
    const wrapper = await mountPanel()
    const btn = findInstallButton(wrapper)
    expect(btn).toBeTruthy()
    await btn!.trigger('click')
    await flushPromises()
    expect(openFile).toHaveBeenCalledTimes(1)
    const opts = openFile.mock.calls[0][0]
    expect(opts.properties).toEqual(['openFile'])
    expect(opts.filters[0].extensions).toEqual(['zip'])
    expect(plugin.install).toHaveBeenCalledWith('D:/tmp/imported.zip')
    expect(message.success).toHaveBeenCalledWith('已导入插件 imported')
    // install 返回最新列表，直接替换、无需再拉 list
    expect(plugin.list).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('plugin-imported')
  })

  it('导入插件：用户取消选择时不调用 install', async () => {
    const plugin = installApi()
    const openFile = mockOpenFile(async () => ({ canceled: true, filePaths: [] }))
    const wrapper = await mountPanel()
    await findInstallButton(wrapper)!.trigger('click')
    await flushPromises()
    expect(openFile).toHaveBeenCalledTimes(1)
    expect(plugin.install).not.toHaveBeenCalled()
    expect(message.success).not.toHaveBeenCalled()
    expect(message.error).not.toHaveBeenCalled()
  })

  it('导入插件：install 失败时如实提示错误', async () => {
    const plugin = installApi({
      install: vi.fn().mockResolvedValue({ success: false, error: '插件包中未找到 plugin.json 清单' }),
    })
    mockOpenFile(async () => ({ canceled: false, filePaths: ['D:/tmp/bad.zip'] }))
    const wrapper = await mountPanel()
    await findInstallButton(wrapper)!.trigger('click')
    await flushPromises()
    expect(plugin.install).toHaveBeenCalledWith('D:/tmp/bad.zip')
    expect(message.error).toHaveBeenCalledWith('插件包中未找到 plugin.json 清单')
  })

  it('导入插件：dialog 不可用时如实报错且不崩溃', async () => {
    const plugin = installApi()
    // 不挂 dialog.openFile
    const wrapper = await mountPanel()
    await findInstallButton(wrapper)!.trigger('click')
    await flushPromises()
    expect(plugin.install).not.toHaveBeenCalled()
    expect(message.error).toHaveBeenCalledWith('当前环境不支持文件选择，无法导入插件')
  })

  it('导入插件：plugin API 缺失（降级环境）时如实报错', async () => {
    ;(window as any).electronAPI = {}
    const wrapper = mount(PluginPanel, { global: { stubs, plugins: [i18n] } })
    await flushPromises()
    expect(wrapper.text()).toContain('插件 API 不可用')
    await findInstallButton(wrapper)!.trigger('click')
    await flushPromises()
    expect(message.error).toHaveBeenCalledWith('插件 API 不可用（当前为降级环境）')
  })

  it('重新扫描走 refresh 通道并用返回结果替换列表', async () => {
    const plugin = installApi({
      refresh: vi.fn().mockResolvedValue({
        success: true,
        data: { plugins: [makePlugin('fresh', 'disabled')], sync: { added: ['fresh'], skipped: [] } },
      }),
    })
    const wrapper = await mountPanel()
    const btn = wrapper.findAll('button').find((b: any) => b.text().includes('重新扫描目录'))
    expect(btn).toBeTruthy()
    await btn!.trigger('click')
    await flushPromises()
    expect(plugin.refresh).toHaveBeenCalledTimes(1)
    expect(message.success).toHaveBeenCalledWith('已重新扫描插件目录')
    // refresh 直接携带最新列表,无需再拉一次 list
    expect(plugin.list).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('plugin-fresh')
  })
})
