/**
 * New World - McpServerCard 运行态呈现单测(inc-172,MCP 运行态不可见收口)
 *
 * 无 status → 不呈现任何运行态 UI(配置照常);ready → 运行中标签 + 工具数;
 * crashed + lastError → 崩溃标签 + 错误行截断呈现且 title 含全文;
 * 未知状态值 → 原样呈现不崩溃(防御);status null → 与缺失同口径。
 * el-icon 替身同 GitCredentialPanel 测试口径。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { McpServerRuntimeStatus } from '../../../src/composables/useMcpServers'

import McpServerCard from '../../../src/components/settings/McpServerCard.vue'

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
}

function mountCard(props: Record<string, unknown>) {
  return mount(McpServerCard, { props, global: { stubs } })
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
