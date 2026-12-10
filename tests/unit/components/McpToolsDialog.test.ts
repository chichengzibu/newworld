/**
 * New World - McpToolsDialog 单测(inc-180:mcp:list-tools 检视图)
 *
 * 工具检视图:标题含 server 名/工具逐项呈现/必填参数防御归一(缺失不呈)/
 * 空态与加载态/关闭 emit/关闭时不渲染内容。el-dialog 桩尊重 modelValue(可断言开合)。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import McpToolsDialog from '../../../src/components/settings/McpToolsDialog.vue'

const stubs = {
  'el-dialog': {
    props: ['modelValue', 'title'],
    template:
      '<div v-if="modelValue" class="el-dialog-stub"><span class="dlg-title">{{ title }}</span><slot /><slot name="footer" /></div>',
  },
  // 桩不带内联 $emit:真实 el-button 单击只发一次 click;若桩再内联 $emit('click'),
  // 与 @click 属性透传的原生监听叠加会双发(首版即此致 update:modelValue 双 emit)。
  'el-button': { template: '<button><slot /></button>' },
}

function mountDialog(props: Record<string, unknown>) {
  return mount(McpToolsDialog, { props, global: { stubs } })
}

const TOOLS = [
  { name: 'create_issue', description: '创建 issue', inputSchema: { type: 'object', required: ['title', 'repo'] } },
  { name: 'list_prs', description: '列出 PR' },
]

describe('McpToolsDialog(inc-180 工具检视图)', () => {
  it('打开 → 标题含 server 名,工具逐项呈现', () => {
    const w = mountDialog({ modelValue: true, serverName: 'alpha', tools: TOOLS, loading: false })
    expect(w.text()).toContain('MCP 工具 — alpha')
    expect(w.text()).toContain('create_issue')
    expect(w.text()).toContain('创建 issue')
    expect(w.text()).toContain('list_prs')
    expect(w.text()).toContain('列出 PR')
  })

  it('必填参数呈现;无 inputSchema 的工具不呈必填', () => {
    const w = mountDialog({ modelValue: true, serverName: 'alpha', tools: TOOLS, loading: false })
    expect(w.text()).toContain('必填:title、repo')
    const requiredSpans = w.findAll('.mcp-tools__required')
    expect(requiredSpans).toHaveLength(1)
  })

  it('空工具 → 空态文案', () => {
    const w = mountDialog({ modelValue: true, serverName: 'alpha', tools: [], loading: false })
    expect(w.text()).toContain('该服务器当前未运行或未提供工具')
  })

  it('加载态 → 加载文案', () => {
    const w = mountDialog({ modelValue: true, serverName: 'alpha', tools: [], loading: true })
    expect(w.text()).toContain('加载工具列表…')
  })

  it('关闭按钮 → emit update:modelValue false', async () => {
    const w = mountDialog({ modelValue: true, serverName: 'alpha', tools: TOOLS, loading: false })
    const btn = w.findAll('button').find((b) => b.text().trim() === '关闭')
    expect(btn?.exists()).toBe(true)
    await btn!.trigger('click')
    expect(w.emitted('update:modelValue')).toEqual([[false]])
  })

  it('modelValue false → 不渲染内容(el-dialog 桩尊重 modelValue)', () => {
    const w = mountDialog({ modelValue: false, serverName: 'alpha', tools: TOOLS, loading: false })
    expect(w.find('.el-dialog-stub').exists()).toBe(false)
  })
})