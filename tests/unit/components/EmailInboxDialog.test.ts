/**
 * EmailInboxDialog 组件测试（inc-66 邮箱查看 / inc-68 附件下载）
 *
 * 守的是「渲染安全 + 诚实失败」两条底线：
 *   · html 正文经 EMAIL_SANITIZE_CONFIG 消毒后才进 v-html（script/img/style 不出现）；
 *   · 链接保留 href 且加 target=_blank（交系统浏览器）；
 *   · 无 html 时回退纯文本 pre；列表/读取失败如实展示错误，不伪造空态；
 *   · htmlTruncated 如实警示。
 * electronAPI 用桩注入；DOMPurify 走真实实例（jsdom，不联网）。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { message } = vi.hoisted(() => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: message }))

import i18n from '../../../src/locales'
import EmailInboxDialog from '../../../src/components/settings/EmailInboxDialog.vue'

const HTML_MESSAGE = {
  uid: '201',
  subject: '富文本邮件',
  from: 'a@example.com',
  to: 'u@example.com',
  date: '2026-12-09T01:00:00.000Z',
  text: '富文本邮件',
  convertedFromHtml: true,
  html: '<h2>标题</h2><p onclick="alert(1)">正文</p><img src="https://track.example/p.gif"><script>alert(2)</script><a href="https://example.com">链接</a><p style="background:url(https://track.example/q.gif)">样式</p>',
}

const TEXT_MESSAGE = {
  uid: '202',
  subject: '纯文本邮件',
  from: 'b@example.com',
  to: 'u@example.com',
  date: '2026-12-09T02:00:00.000Z',
  text: 'plain body <not-html>',
}

/** inc-68：带附件清单的邮件（二进制 + 文本附件各一） */
const ATTACH_MESSAGE = {
  uid: '203',
  subject: '带附件邮件',
  from: 'c@example.com',
  to: 'u@example.com',
  date: '2026-12-09T03:00:00.000Z',
  text: '见附件',
  attachments: [
    { filename: 'invoice.pdf', contentType: 'application/pdf', size: 20480 },
    { filename: 'note.txt', contentType: 'text/plain', size: 12, text: 'hello' },
  ],
}

function installApi(overrides: { list?: unknown; read?: Record<string, unknown> } = {}) {
  const api = {
    connectorEmail: {
      list: vi.fn().mockResolvedValue(overrides.list ?? {
        success: true,
        data: {
          mailbox: 'INBOX',
          messages: [
            { uid: '201', subject: '富文本邮件', from: 'a@example.com', date: '2026-12-09' },
            { uid: '202', subject: '纯文本邮件', from: 'b@example.com', date: '2026-12-09' },
            { uid: '203', subject: '带附件邮件', from: 'c@example.com', date: '2026-12-09' },
          ],
        },
      }),
      search: vi.fn().mockResolvedValue({
        success: true,
        data: { mailbox: 'INBOX', messages: [{ uid: '301', subject: 're: project', from: 'c@x', date: '2026-12-02' }] },
      }),
      read: vi.fn().mockImplementation(async (input: { uid: string }) => {
        const msg = input.uid === '201' ? HTML_MESSAGE : input.uid === '203' ? ATTACH_MESSAGE : TEXT_MESSAGE
        return { success: true, data: msg }
      }),
      // inc-68 附件下载桩（各用例按需覆盖返回）
      download: vi.fn().mockResolvedValue({
        success: true,
        data: { canceled: false, filePath: 'C:\\Users\\me\\Downloads\\invoice.pdf', filename: 'invoice.pdf', size: 20480 },
      }),
      ...(overrides.read ? {} : {}),
    },
  }
  ;(window as any).electronAPI = api
  return api
}

const dialogStub = {
  props: ['modelValue', 'title', 'width', 'top', 'closeOnClickModal'],
  emits: ['update:modelValue', 'open'],
  template: '<div v-if="modelValue" class="dialog-stub"><slot /></div>',
  mounted() {
    this.$emit('open')
  },
}

async function settle(times = 5): Promise<void> {
  for (let i = 0; i < times; i++) await flushPromises()
}

function mountDialog() {
  return mount(EmailInboxDialog, {
    props: { modelValue: true },
    global: {
      plugins: [i18n],
      stubs: {
        'el-dialog': dialogStub,
        'el-skeleton': true,
        'el-icon': { template: '<i><slot /></i>' },
        'el-alert': { props: ['title', 'type'], template: '<div class="alert-stub" :data-type="type">{{ title }}</div>' },
        'el-button': { props: ['loading'], template: '<button v-on="$attrs"><slot /></button>' },
        'el-input': {
          props: ['modelValue', 'placeholder'],
          emits: ['update:modelValue'],
          template: '<input class="input-stub" :value="modelValue" @input="onInput" />',
          methods: { onInput(e) { this.$emit('update:modelValue', e.target.value) } },
        },
        'el-checkbox': {
          props: ['modelValue'],
          emits: ['update:modelValue'],
          template: '<label class="checkbox-stub"><input type="checkbox" :checked="modelValue" @change="onChange" /><slot /></label>',
          methods: { onChange(e) { this.$emit('update:modelValue', e.target.checked) } },
        },
      },
    },
  })
}

describe('EmailInboxDialog（inc-66）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('打开即加载收件箱列表并渲染条目', async () => {
    const api = installApi()
    const wrapper = mountDialog()
    await flushPromises()
    expect(api.connectorEmail.list).toHaveBeenCalledWith({ limit: 20 })
    expect(wrapper.find('[data-testid="email-inbox-list"]').text()).toContain('富文本邮件')
    expect(wrapper.find('[data-testid="email-inbox-list"]').text()).toContain('纯文本邮件')
  })

  it('点击条目读取正文：html 经消毒渲染，script/img/style 不出现，链接保留且加 target', async () => {
    const api = installApi()
    const wrapper = mountDialog()
    await flushPromises()
    await wrapper.find('[data-testid="email-inbox-item-201"]').trigger('click')
    await settle()
    expect(api.connectorEmail.read).toHaveBeenCalledWith({ uid: '201' })
    const htmlPane = wrapper.find('[data-testid="email-inbox-html"]')
    expect(htmlPane.exists()).toBe(true)
    const out = htmlPane.html()
    expect(out).toContain('标题')
    expect(out).not.toContain('alert(2)')
    expect(out).not.toContain('<script')
    expect(out).not.toContain('track.example')
    expect(out).not.toContain('<img')
    expect(out).not.toContain('style=')
    expect(out).not.toContain('onclick')
    expect(out).toContain('href="https://example.com"')
    expect(out).toContain('target="_blank"')
  })

  it('无 html 的邮件回退纯文本展示（尖括号作为文本）', async () => {
    installApi()
    const wrapper = mountDialog()
    await flushPromises()
    await wrapper.find('[data-testid="email-inbox-item-202"]').trigger('click')
    await settle()
    const textPane = wrapper.find('[data-testid="email-inbox-text"]')
    expect(textPane.exists()).toBe(true)
    expect(textPane.text()).toContain('plain body <not-html>')
    expect(wrapper.find('[data-testid="email-inbox-html"]').exists()).toBe(false)
  })

  it('列表失败：如实展示错误，不伪造空列表', async () => {
    installApi({ list: { success: false, error: '邮件未接入：无法执行 list_inbox。' } })
    const wrapper = mountDialog()
    await flushPromises()
    expect(wrapper.find('[data-testid="email-inbox-list-error"]').text()).toContain('邮件未接入')
  })

  it('空收件箱：展示空态文案', async () => {
    installApi({ list: { success: true, data: { mailbox: 'INBOX', messages: [] } } })
    const wrapper = mountDialog()
    await flushPromises()
    expect(wrapper.find('[data-testid="email-inbox-empty"]').exists()).toBe(true)
  })

  it('读取失败：详情区如实展示错误', async () => {
    installApi()
    const api = (window as any).electronAPI
    api.connectorEmail.read.mockResolvedValue({ success: false, error: '读取邮件失败：UID 不存在' })
    const wrapper = mountDialog()
    await flushPromises()
    await wrapper.find('[data-testid="email-inbox-item-201"]').trigger('click')
    await settle()
    expect(wrapper.find('[data-testid="email-inbox-detail-error"]').text()).toContain('UID 不存在')
  })

  it('搜索：无条件提交只带 limit，结果替换列表并出现「回收件箱」', async () => {
    const api = installApi()
    const wrapper = mountDialog()
    await flushPromises()
    await wrapper.find('[data-testid="email-inbox-search-submit"]').trigger('click')
    await settle()
    expect(api.connectorEmail.search).toHaveBeenCalledWith({ limit: 20 })
    expect(wrapper.find('[data-testid="email-inbox-list"]').text()).toContain('re: project')
    expect(wrapper.find('[data-testid="email-inbox-back"]').exists()).toBe(true)
  })

  it('搜索：发件人条件经 trim 后透传', async () => {
    const api = installApi()
    const wrapper = mountDialog()
    await flushPromises()
    await wrapper.find('.input-stub').setValue('  c@x  ')
    await wrapper.find('[data-testid="email-inbox-search-submit"]').trigger('click')
    await settle()
    expect(api.connectorEmail.search).toHaveBeenCalledWith({ from: 'c@x', limit: 20 })
  })

  it('搜索失败：如实展示错误', async () => {
    installApi()
    const api = (window as any).electronAPI
    api.connectorEmail.search.mockResolvedValue({ success: false, error: 'search_messages 需要至少一个条件（from / subject / unseen / since）' })
    const wrapper = mountDialog()
    await flushPromises()
    await wrapper.find('[data-testid="email-inbox-search-submit"]').trigger('click')
    await settle()
    expect(wrapper.find('[data-testid="email-inbox-list-error"]').text()).toContain('至少一个条件')
  })

  it('回收件箱：清空条件并重新加载列表', async () => {
    const api = installApi()
    const wrapper = mountDialog()
    await flushPromises()
    await wrapper.find('[data-testid="email-inbox-search-submit"]').trigger('click')
    await settle()
    api.connectorEmail.list.mockClear()
    await wrapper.find('[data-testid="email-inbox-back"]').trigger('click')
    await settle()
    expect(api.connectorEmail.list).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="email-inbox-back"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="email-inbox-list"]').text()).toContain('富文本邮件')
  })

  // ===== inc-68 附件下载 =====

  it('附件行显示下载按钮：点击后透传 uid+index，成功反馈文件名与路径', async () => {
    const api = installApi()
    const wrapper = mountDialog()
    await flushPromises()
    await wrapper.find('[data-testid="email-inbox-item-203"]').trigger('click')
    await settle()
    const btn = wrapper.find('[data-testid="email-inbox-att-download-0"]')
    expect(btn.exists()).toBe(true)
    await btn.trigger('click')
    await settle()
    expect(api.connectorEmail.download).toHaveBeenCalledWith({ uid: '203', index: 0 })
    expect(message.success).toHaveBeenCalledTimes(1)
    expect(message.success.mock.calls[0][0]).toContain('invoice.pdf')
    expect(message.error).not.toHaveBeenCalled()
  })

  it('下载取消：静默无反馈，不报错', async () => {
    const api = installApi()
    api.connectorEmail.download.mockResolvedValue({ success: true, data: { canceled: true, filePath: null } })
    const wrapper = mountDialog()
    await flushPromises()
    await wrapper.find('[data-testid="email-inbox-item-203"]').trigger('click')
    await settle()
    await wrapper.find('[data-testid="email-inbox-att-download-0"]').trigger('click')
    await settle()
    expect(api.connectorEmail.download).toHaveBeenCalledTimes(1)
    expect(message.success).not.toHaveBeenCalled()
    expect(message.error).not.toHaveBeenCalled()
  })

  it('下载失败：如实回显错误（如拒绝覆盖既有文件）', async () => {
    const api = installApi()
    api.connectorEmail.download.mockResolvedValue({ success: false, error: '目标文件已存在（不覆盖既有文件），请换个文件名。' })
    const wrapper = mountDialog()
    await flushPromises()
    await wrapper.find('[data-testid="email-inbox-item-203"]').trigger('click')
    await settle()
    await wrapper.find('[data-testid="email-inbox-att-download-1"]').trigger('click')
    await settle()
    expect(api.connectorEmail.download).toHaveBeenCalledWith({ uid: '203', index: 1 })
    expect(message.error).toHaveBeenCalledWith('目标文件已存在（不覆盖既有文件），请换个文件名。')
  })

  it('下载进行中不重复发起（loading 守卫）', async () => {
    const api = installApi()
    let resolveDownload: (v: unknown) => void = () => {}
    api.connectorEmail.download.mockReturnValue(new Promise((resolve) => { resolveDownload = resolve }))
    const wrapper = mountDialog()
    await flushPromises()
    await wrapper.find('[data-testid="email-inbox-item-203"]').trigger('click')
    await settle()
    const btn = wrapper.find('[data-testid="email-inbox-att-download-0"]')
    await btn.trigger('click')
    await settle()
    await btn.trigger('click')
    await settle()
    expect(api.connectorEmail.download).toHaveBeenCalledTimes(1)
    resolveDownload({ success: true, data: { canceled: true, filePath: null } })
    await settle()
  })

  it('htmlTruncated：如实警示截断', async () => {
    installApi()
    const api = (window as any).electronAPI
    api.connectorEmail.read.mockResolvedValue({
      success: true,
      data: { ...HTML_MESSAGE, htmlTruncated: true },
    })
    const wrapper = mountDialog()
    await flushPromises()
    await wrapper.find('[data-testid="email-inbox-item-201"]').trigger('click')
    await settle()
    expect(wrapper.findAll('.alert-stub').map((n) => n.text()).join('|')).toContain('已截断')
  })
})
