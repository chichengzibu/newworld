/**
 * New World - McpToolsDialog 单测(inc-180 工具 + inc-182 提示词/资源 + inc-183 资源内容检阅 + inc-184 提示词渲染)
 *
 * 能力检视图:标题含 server 名/三页签齐备(工具/提示词/资源)/工具逐项与必填防御归一/
 * 提示词逐项与参数(必填带 *)/资源逐项(uri/mimeType/描述)/各页签空态/加载态/
 * 关闭 emit/关闭时不渲染内容。el-dialog 桩尊重 modelValue(可断言开合);el-tabs/el-tab-pane
 * 桩渲染全部页签与页签 label(页签切换属库行为,本测断言各页签内容呈现)。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { createI18n } from 'vue-i18n'
import zhMessages from '../../../src/locales/zh-CN'

const i18n = createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': zhMessages } })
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
  // el-input 桩需双向绑定以驱动参数表单(inc-184):@input 内联 $emit 与 v-model 配合,无属性透传双发。
  'el-input': {
    props: ['modelValue', 'placeholder', 'size'],
    emits: ['update:modelValue'],
    template: `<input class="el-input-stub" :value="modelValue" :placeholder="placeholder" @input="$emit('update:modelValue', $event.target.value)" />`,
  },
  'el-tabs': { props: ['modelValue'], template: '<div class="el-tabs-stub"><slot /></div>' },
  'el-tab-pane': {
    props: ['label', 'name'],
    template: '<div class="el-tab-pane-stub"><span class="tab-label">{{ label }}</span><slot /></div>',
  },
}

function mountDialog(props: Record<string, unknown>) {
  return mount(McpToolsDialog, { props, global: { stubs, plugins: [i18n] } })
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
  return { modelValue: true, serverName: 'alpha', tools: [], prompts: [], resources: [], loading: false, detail: null, promptDetail: null, ...overrides }
}

describe('McpToolsDialog(inc-180 工具 + inc-182 提示词/资源 + inc-183 资源内容检阅 + inc-184 提示词渲染)', () => {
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

  // —— inc-183 资源内容检阅(详情模式)——
  const DETAIL_TEXT = {
    serverName: 'alpha',
    uri: 'file:///docs/readme.md',
    title: 'README',
    loading: false,
    error: '',
    contents: [{ text: '# 项目说明', mimeType: 'text/markdown' }],
    truncated: false,
  }

  it('详情模式 → 标题与文本内容呈现,页签目录不渲染', () => {
    const w = mountDialog(baseProps({ tools: TOOLS, resources: RESOURCES, detail: DETAIL_TEXT }))
    expect(w.find('.mcp-tools__detail-title').text()).toBe('README')
    expect(w.find('.mcp-tools__content-text').text()).toBe('# 项目说明')
    expect(w.find('.mcp-tools__content-mime').text()).toBe('text/markdown')
    expect(w.find('.el-tabs-stub').exists()).toBe(false)
    expect(w.text()).not.toContain('create_issue')
  })

  it('详情模式二进制占位;截断标注呈现', () => {
    const w = mountDialog(baseProps({
      detail: { ...DETAIL_TEXT, contents: [{ blob: 'iVBORw0KGgo=', mimeType: 'image/png' }], truncated: true },
    }))
    expect(w.text()).toContain('二进制内容(image/png,未内联预览)')
    expect(w.text()).toContain('内容过长,已截断呈现')
  })

  it('详情模式加载态/错误态/空态', () => {
    const loading = mountDialog(baseProps({ detail: { ...DETAIL_TEXT, loading: true, contents: [] } }))
    expect(loading.text()).toContain('读取内容…')
    const error = mountDialog(baseProps({ detail: { ...DETAIL_TEXT, error: '资源内容读取失败:超时' } }))
    expect(error.text()).toContain('资源内容读取失败:超时')
    expect(error.find('.mcp-tools__state--error').exists()).toBe(true)
    const empty = mountDialog(baseProps({ detail: { ...DETAIL_TEXT, contents: [] } }))
    expect(empty.text()).toContain('该资源未返回可呈现内容')
  })

  it('详情模式返回按钮 → emit close-detail;关闭按钮仅在列表模式', async () => {
    const w = mountDialog(baseProps({ detail: DETAIL_TEXT }))
    const back = w.findAll('button').find((b) => b.text().trim() === '返回')
    expect(back?.exists()).toBe(true)
    expect(w.findAll('button').some((b) => b.text().trim() === '关闭')).toBe(false)
    await back!.trigger('click')
    expect(w.emitted('close-detail')).toHaveLength(1)
  })

  it('资源项「查看内容」按钮 → emit view-resource 携带该资源', async () => {
    const w = mountDialog(baseProps({ resources: RESOURCES }))
    const viewBtns = w.findAll('.mcp-tools__view')
    expect(viewBtns).toHaveLength(RESOURCES.length)
    await viewBtns[0]!.trigger('click')
    expect(w.emitted('view-resource')).toEqual([[RESOURCES[0]]])
  })

  // —— inc-184 提示词渲染(参数表单与消息结果)——
  const PROMPT_DETAIL = {
    serverName: 'alpha',
    name: 'review_code',
    description: '评审代码',
    arguments: [{ name: 'pr', required: true }, { name: 'style', required: false }],
    loading: false,
    error: '',
    generated: false,
    messages: [],
  }

  it('promptDetail 模式 → 标题/描述/参数表单/生成按钮/空态提示,页签目录不渲染', () => {
    const w = mountDialog(baseProps({ tools: TOOLS, promptDetail: PROMPT_DETAIL }))
    expect(w.find('.mcp-tools__detail-title').text()).toBe('review_code')
    expect(w.text()).toContain('评审代码')
    expect(w.findAll('.el-input-stub')).toHaveLength(2)
    expect(w.text()).toContain('点击「生成」渲染提示词消息')
    expect(w.find('.el-tabs-stub').exists()).toBe(false)
    expect(w.text()).not.toContain('create_issue')
  })

  it('参数表单逐项呈现,必填带 *', () => {
    const w = mountDialog(baseProps({ promptDetail: PROMPT_DETAIL }))
    const rows = w.findAll('.mcp-tools__form-row')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.find('.mcp-tools__required').exists()).toBe(true)
    expect(rows[1]!.find('.mcp-tools__required').exists()).toBe(false)
  })

  it('生成 → emit generate-prompt 携带表单值', async () => {
    const w = mountDialog(baseProps({ promptDetail: PROMPT_DETAIL }))
    const inputs = w.findAll('.el-input-stub')
    await inputs[0]!.setValue('42')
    await inputs[1]!.setValue('strict')
    const gen = w.findAll('button').find((b) => b.text().trim() === '生成')
    expect(gen?.exists()).toBe(true)
    await gen!.trigger('click')
    expect(w.emitted('generate-prompt')).toEqual([[{ pr: '42', style: 'strict' }]])
  })

  it('必填缺失 → 表单错误提示,不 emit', async () => {
    const w = mountDialog(baseProps({ promptDetail: PROMPT_DETAIL }))
    const gen = w.findAll('button').find((b) => b.text().trim() === '生成')
    await gen!.trigger('click')
    expect(w.emitted('generate-prompt')).toBeUndefined()
    expect(w.text()).toContain('请填写必填参数:pr')
  })

  it('promptDetail 加载态/错误态', () => {
    const loading = mountDialog(baseProps({ promptDetail: { ...PROMPT_DETAIL, loading: true } }))
    expect(loading.text()).toContain('渲染中…')
    const error = mountDialog(baseProps({ promptDetail: { ...PROMPT_DETAIL, error: '提示词渲染失败:超时' } }))
    expect(error.text()).toContain('提示词渲染失败:超时')
    expect(error.find('.mcp-tools__state--error').exists()).toBe(true)
  })

  it('生成消息呈现:角色/文本/图像占位/资源占位/截断标注', () => {
    const w = mountDialog(baseProps({
      promptDetail: {
        ...PROMPT_DETAIL,
        generated: true,
        messages: [
          { role: 'user', text: '请评审 PR #42', truncated: false },
          { role: 'assistant', text: '好的', truncated: false },
          { role: 'user', image: { mimeType: 'image/png' } },
          { role: 'user', resource: { uri: 'file:///a.txt', text: '内容' } },
          { role: 'assistant', resource: { uri: 'db://x' } },
          { role: 'user', text: 'x', truncated: true },
        ],
      },
    }))
    expect(w.text()).toContain('用户')
    expect(w.text()).toContain('助手')
    expect(w.text()).toContain('请评审 PR #42')
    expect(w.text()).toContain('好的')
    expect(w.text()).toContain('图像内容(image/png,未内联预览)')
    expect(w.text()).toContain('资源内容(file:///a.txt)')
    expect(w.text()).toContain('内容')
    expect(w.text()).toContain('资源内容(db://x)')
    expect(w.text()).toContain('内容过长,已截断呈现')
  })

  it('详情模式返回按钮 → emit close-prompt-detail,不触发 close-detail', async () => {
    const w = mountDialog(baseProps({ promptDetail: PROMPT_DETAIL }))
    const back = w.findAll('button').find((b) => b.text().trim() === '返回')
    expect(back?.exists()).toBe(true)
    await back!.trigger('click')
    expect(w.emitted('close-prompt-detail')).toHaveLength(1)
    expect(w.emitted('close-detail')).toBeUndefined()
  })

  it('提示词项「渲染」按钮 → emit render-prompt 携带该提示词', async () => {
    const w = mountDialog(baseProps({ prompts: PROMPTS }))
    const renderBtns = w.findAll('.mcp-tools__view')
    expect(renderBtns).toHaveLength(PROMPTS.length)
    await renderBtns[0]!.trigger('click')
    expect(w.emitted('render-prompt')).toEqual([[PROMPTS[0]]])
  })
})
