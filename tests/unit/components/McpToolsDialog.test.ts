/**
 * New World - McpToolsDialog 单测(inc-180 工具 + inc-182 提示词/资源能力检视图)
 *
 * 能力检视图:标题含 server 名/三页签齐备(工具/提示词/资源)/工具逐项与必填防御归一/
 * 提示词逐项与参数(必填带 *)/资源逐项(uri/mimeType/描述)/各页签空态/加载态/
 * 关闭 emit/关闭时不渲染内容。el-dialog 桩尊重 modelValue(可断言开合);el-tabs/el-tab-pane
 * 桩渲染全部页签与页签 label(页签切换属库行为,本测断言各页签内容呈现)。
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
  'el-tabs': { props: ['modelValue'], template: '<div class="el-tabs-stub"><slot /></div>' },
  'el-tab-pane': {
    props: ['label', 'name'],
    template: '<div class="el-tab-pane-stub"><span class="tab-label">{{ label }}</span><slot /></div>',
  },
}

function mountDialog(props: Record<string, unknown>) {
  return mount(McpToolsDialog, { props, global: { stubs } })
}

const TOOLS = [
  { name: 'create_issue', description: '创建 issue', inputSchema: { type: 'object', required: ['title', 'repo'] } },
  { name: 'list_prs', description: '列出 PR' },
]
const PROMPTS = [
  { name: 'review_code', description: '评审代码', arguments: [{ name: 'pr', required: true }, { name: 'style', required: false }] },
  { name: 'summarize', arguments: [] },
]
const RESOURCES = [
  { uri: 'file:///docs/readme.md', name: 'README', description: '项目说明', mimeType: 'text/markdown' },
  { uri: 'db://users', name: '用户表' },
]

function baseProps(overrides: Record<string, unknown> = {}) {
  return { modelValue: true, serverName: 'alpha', tools: [], prompts: [], resources: [], loading: false, ...overrides }
}

describe('McpToolsDialog(inc-180 工具 + inc-182 提示词/资源能力检视图)', () => {
  it('打开 → 标题含 server 名,三页签齐备', () => {
    const w = mountDialog(baseProps({ tools: TOOLS, prompts: PROMPTS, resources: RESOURCES }))
    expect(w.text()).toContain('MCP 能力 — alpha')
    expect(w.findAll('.tab-label').map((l) => l.text())).toEqual(['工具', '提示词', '资源'])
  })

  it('工具逐项呈现;必填参数呈现,无 inputSchema 的工具不呈必填', () => {
    const w = mountDialog(baseProps({ tools: TOOLS }))
    expect(w.text()).toContain('create_issue')
    expect(w.text()).toContain('创建 issue')
    expect(w.text()).toContain('list_prs')
    expect(w.text()).toContain('必填:title、repo')
    expect(w.findAll('.mcp-tools__required')).toHaveLength(1)
  })

  it('提示词逐项呈现;参数呈现且必填带 *(inc-182)', () => {
    const w = mountDialog(baseProps({ prompts: PROMPTS }))
    expect(w.text()).toContain('review_code')
    expect(w.text()).toContain('评审代码')
    expect(w.text()).toContain('summarize')
    expect(w.text()).toContain('参数:pr*、style')
  })

  it('资源逐项呈现:名称/uri/mimeType/描述(inc-182)', () => {
    const w = mountDialog(baseProps({ resources: RESOURCES }))
    expect(w.text()).toContain('README')
    expect(w.text()).toContain('file:///docs/readme.md')
    expect(w.text()).toContain('text/markdown')
    expect(w.text()).toContain('项目说明')
    expect(w.text()).toContain('用户表')
    expect(w.text()).toContain('db://users')
  })

  it('各页签空态文案(inc-182)', () => {
    const w = mountDialog(baseProps())
    expect(w.text()).toContain('该服务器当前未运行或未提供工具')
    expect(w.text()).toContain('该服务器当前未运行或未提供提示词')
    expect(w.text()).toContain('该服务器当前未运行或未提供资源')
  })

  it('加载态 → 加载文案', () => {
    const w = mountDialog(baseProps({ loading: true }))
    expect(w.text()).toContain('加载能力目录…')
  })

  it('关闭按钮 → emit update:modelValue false', async () => {
    const w = mountDialog(baseProps({ tools: TOOLS }))
    const btn = w.findAll('button').find((b) => b.text().trim() === '关闭')
    expect(btn?.exists()).toBe(true)
    await btn!.trigger('click')
    expect(w.emitted('update:modelValue')).toEqual([[false]])
  })

  it('modelValue false → 不渲染内容(el-dialog 桩尊重 modelValue)', () => {
    const w = mountDialog(baseProps({ modelValue: false, tools: TOOLS }))
    expect(w.find('.el-dialog-stub').exists()).toBe(false)
  })
})
