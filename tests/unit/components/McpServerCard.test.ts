/**
 * New World - McpServerCard 运行态呈现单测(inc-172,MCP 运行态不可见收口)
 *
 * 无 status → 不呈现任何运行态 UI(配置照常);ready → 运行中标签 + 工具数;
 * crashed + lastError → 崩溃标签 + 错误行截断呈现且 title 含全文;
 * 未知状态值 → 原样呈现不崩溃(防御);status null → 与缺失同口径。
 * 运行时控制(inc-174):按运行态呈启动/停止/忙碌按钮,未知态不呈入口,controlBusy 禁用。
 * el-icon 替身同 GitCredentialPanel 测试口径;el-button 替身带 Boolean 化 disabled/loading
 * (保留真实禁用语义,inc-174 控制按钮测试面)。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { McpServerRuntimeStatus } from '../../../src/composables/useMcpServers'

import { createI18n } from 'vue-i18n'
import McpServerCard from '../../../src/components/settings/McpServerCard.vue'
import zhMessages from '../../../src/locales/zh-CN'

const i18n = createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': zhMessages } })

const SERVER = { name: 'alpha', transport: 'stdio' as const, command: 'a.exe', enabled: true }

function statusOf(over: Partial<McpServerRuntimeStatus> = {}): McpServerRuntimeStatus {
  return {
    name: 'alpha',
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

const stubs = {
  'el-icon': { template: '<i><slot /></i>' },
  // el-card 替身:渲染默认插槽与 footer 插槽——单测环境无法解析真实 el-card,
  // footer 插槽内容会被整体丢弃,按钮不可测(inc-174)
  'el-card': { template: '<div class="el-card-stub"><slot /><slot name="footer" /></div>' },
  'el-button': {
    props: { disabled: { type: Boolean, default: false }, loading: { type: Boolean, default: false } },
    template: '<button :disabled="disabled || loading" @click="$emit(\'click\')"><slot /></button>',
  },
}

function mountCard(props: Record<string, unknown>) {
  return mount(McpServerCard, { props, global: { stubs, plugins: [i18n] } })
}

describe('McpServerCard - 运行态呈现(inc-172)', () => {
  it('无 status → 不呈现运行态标签与工具/错误行,配置照常渲染', () => {
    const wrapper = mountCard({ server: SERVER })
    expect(wrapper.text()).toContain('已启用')
    expect(wrapper.text()).not.toContain('运行中')
    expect(wrapper.text()).not.toContain('崩溃')
    expect(wrapper.text()).not.toContain('工具:')
    expect(wrapper.text()).not.toContain('最近错误:')
  })

  it('status ready → 运行中标签 + 工具数', () => {
    const wrapper = mountCard({ server: SERVER, status: statusOf() })
    expect(wrapper.text()).toContain('运行中')
    expect(wrapper.text()).toContain('工具:')
    expect(wrapper.text()).toContain('3')
    expect(wrapper.text()).not.toContain('最近错误:')
  })

  it('status crashed + lastError → 崩溃标签 + 错误行截断且 title 含全文', () => {
    const long = 'x'.repeat(120)
    const wrapper = mountCard({
      server: SERVER,
      status: statusOf({ state: 'crashed', lastError: long }),
    })
    expect(wrapper.text()).toContain('崩溃')
    const errSpan = wrapper.find('.meta-error')
    expect(errSpan.exists()).toBe(true)
    expect(errSpan.attributes('title')).toBe(long)
    expect(errSpan.text()).toBe(long.slice(0, 80) + '...')
  })

  it('未知状态值 → 原样呈现不崩溃(防御)', () => {
    const wrapper = mountCard({
      server: SERVER,
      status: statusOf({ state: 'weird-state' as unknown as McpServerRuntimeStatus['state'] }),
    })
    expect(wrapper.text()).toContain('weird-state')
  })

  it('status 为 null → 与无 status 同口径(不呈现运行态)', () => {
    const wrapper = mountCard({ server: SERVER, status: null })
    expect(wrapper.text()).not.toContain('运行中')
    expect(wrapper.text()).not.toContain('工具:')
  })
})

describe('McpServerCard - 运行时控制(inc-174)', () => {
  function findButton(wrapper: ReturnType<typeof mountCard>, label: string) {
    return wrapper.findAll('button').find((b) => b.text().trim() === label)
  }

  it('status ready → 呈「停止」不呈「启动」,点击 emit stop', async () => {
    const wrapper = mountCard({ server: SERVER, status: statusOf({ state: 'ready' }) })
    expect(findButton(wrapper, '停止')?.exists()).toBe(true)
    expect(findButton(wrapper, '启动')).toBeUndefined()
    await findButton(wrapper, '停止')!.trigger('click')
    expect(wrapper.emitted('stop')).toBeTruthy()
    expect(wrapper.emitted('start')).toBeFalsy()
  })

  it('status crashed → 呈「启动」不呈「停止」,点击 emit start', async () => {
    const wrapper = mountCard({ server: SERVER, status: statusOf({ state: 'crashed' }) })
    expect(findButton(wrapper, '启动')?.exists()).toBe(true)
    expect(findButton(wrapper, '停止')).toBeUndefined()
    await findButton(wrapper, '启动')!.trigger('click')
    expect(wrapper.emitted('start')).toBeTruthy()
  })

  it('status stopped → 呈「启动」', () => {
    const wrapper = mountCard({ server: SERVER, status: statusOf({ state: 'stopped' }) })
    expect(findButton(wrapper, '启动')?.exists()).toBe(true)
  })

  it('status starting/stopping → 呈禁用态忙碌按钮(启动中/停止中)', () => {
    const w1 = mountCard({ server: SERVER, status: statusOf({ state: 'starting' }) })
    const busy1 = findButton(w1, '启动中')
    expect(busy1?.exists()).toBe(true)
    expect(busy1?.attributes('disabled')).toBeDefined()
    const w2 = mountCard({ server: SERVER, status: statusOf({ state: 'stopping' }) })
    expect(findButton(w2, '停止中')?.exists()).toBe(true)
  })

  it('无 status / 未知状态值 → 不呈控制入口(如实,不臆造)', () => {
    const wNone = mountCard({ server: SERVER })
    expect(findButton(wNone, '启动')).toBeUndefined()
    expect(findButton(wNone, '停止')).toBeUndefined()
    const wWeird = mountCard({ server: SERVER, status: statusOf({ state: 'weird-state' as unknown as McpServerRuntimeStatus['state'] }) })
    expect(findButton(wWeird, '启动')).toBeUndefined()
    expect(findButton(wWeird, '停止')).toBeUndefined()
  })

  it('controlBusy → 启动/停止按钮禁用', () => {
    const wrapper = mountCard({ server: SERVER, status: statusOf({ state: 'ready' }), controlBusy: true })
    expect(findButton(wrapper, '停止')?.attributes('disabled')).toBeDefined()
  })
})

describe('McpServerCard - 工具检视图入口(inc-180)', () => {
  function findButton(wrapper: ReturnType<typeof mountCard>, label: string) {
    return wrapper.findAll('button').find((b) => b.text().trim() === label)
  }

  it('status 存在 → 呈「查看能力」,点击 emit inspect', async () => {
    const wrapper = mountCard({ server: SERVER, status: statusOf() })
    const btn = findButton(wrapper, '查看能力')
    expect(btn?.exists()).toBe(true)
    await btn!.trigger('click')
    expect(wrapper.emitted('inspect')).toBeTruthy()
  })

  it('无 status → 不呈「查看能力」(无运行态无从检阅,如实不臆造)', () => {
    const wrapper = mountCard({ server: SERVER })
    expect(findButton(wrapper, '查看能力')).toBeUndefined()
    expect(wrapper.emitted('inspect')).toBeFalsy()
  })
})

