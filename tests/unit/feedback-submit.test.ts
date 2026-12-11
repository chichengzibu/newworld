/**
 * New World - useFeedbackSubmit 单测(inc-170,反馈提交剧场收口)
 *
 * FeedbackModal「提交」此前为纯剧场(只弹成功提示,反馈无去向)。本簇把提交落地为
 * 剪贴板交接,单测钉住:
 *  buildFeedbackText(纯函数): 类型/描述/联系方式/环境信息各段、联系方式空 → 未提供、
 *    描述去空白、无报告不含崩溃段、有报告附计数与摘要、堆栈超 500 字符截断、
 *    超 5 条只附最近 5 条但总数如实。
 *  copyTextToClipboard: clipboard.writeText 成功 / 拒绝 → false 不抛错 / 缺失降级
 *    execCommand。
 *  submitFeedback: 成功 copied:true 返回整理文本 / 失败 copied:false 不谎报。
 * 剪贴板用 Object.defineProperty 注入 navigator.clipboard + spy document.execCommand
 * (jsdom 默认无 clipboard 实现)。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { buildFeedbackText, copyTextToClipboard, useFeedbackSubmit } from '../../src/composables/useFeedbackSubmit'
import type { CrashReportItem } from '../../src/composables/useCrashReports'

function makeReport(dataOverrides: Partial<CrashReportItem['data']> = {}, id = 'r1'): CrashReportItem {
  return {
    id,
    data: {
      timestamp: '2026-12-10T12:00:00.000Z',
      type: 'uncaughtException',
      error: { name: 'Error', message: 'boom', stack: 'Error: boom\n    at foo' },
      appVersion: '4.9.0',
      platform: 'win32',
      arch: 'x64',
      nodeVersion: '22.0.0',
      uptimeMs: 60000,
      ...dataOverrides,
    },
  }
}

const baseOptions = {
  typeLabel: 'Bug 反馈',
  version: '4.9.0',
  platform: 'Win32',
  reports: [] as CrashReportItem[],
}

function setClipboard(value: unknown): void {
  Object.defineProperty(window.navigator, 'clipboard', { configurable: true, value })
}

const originalClipboard = Object.getOwnPropertyDescriptor(window.navigator, 'clipboard')
const originalExecCommand = Object.getOwnPropertyDescriptor(document, 'execCommand')
function restoreClipboard(): void {
  if (originalClipboard) Object.defineProperty(window.navigator, 'clipboard', originalClipboard)
  else delete (window.navigator as { clipboard?: unknown }).clipboard
  if (originalExecCommand) Object.defineProperty(document, 'execCommand', originalExecCommand)
  else delete (document as { execCommand?: unknown }).execCommand
  vi.restoreAllMocks()
}

describe('buildFeedbackText', () => {
  it('整理类型/描述/联系方式/环境信息各段', () => {
    const text = buildFeedbackText({ type: 'bug', description: '按钮点击无反应', contact: 'a@b.c' }, baseOptions)
    expect(text).toContain('【反馈类型】Bug 反馈')
    expect(text).toContain('按钮点击无反应')
    expect(text).toContain('a@b.c')
    expect(text).toContain('【环境信息】')
    expect(text).toContain('版本 4.9.0')
    expect(text).toContain('平台 Win32')
  })

  it('联系方式为空白 → 未提供', () => {
    const text = buildFeedbackText({ type: 'bug', description: 'x', contact: '   ' }, baseOptions)
    expect(text).toContain('未提供')
  })

  it('描述去首尾空白', () => {
    const text = buildFeedbackText({ type: 'bug', description: '  有问题  ', contact: '' }, baseOptions)
    expect(text).toContain('\n有问题\n')
  })

  it('无崩溃报告 → 不含崩溃报告段', () => {
    const text = buildFeedbackText({ type: 'bug', description: 'x', contact: '' }, baseOptions)
    expect(text).not.toContain('【最近崩溃报告】')
  })

  it('有崩溃报告 → 附加段含总数与每条摘要', () => {
    const reports = [makeReport({}, 'r1'), makeReport({ error: { name: 'Error', message: 'second' } }, 'r2')]
    const text = buildFeedbackText({ type: 'bug', description: 'x', contact: '' }, { ...baseOptions, reports })
    expect(text).toContain('【最近崩溃报告】')
    expect(text).toContain('共 2 条')
    expect(text).toContain('boom')
    expect(text).toContain('second')
  })

  it('堆栈超 500 字符 → 截断标记且不整段带出', () => {
    const reports = [makeReport({ error: { name: 'Error', message: 'm', stack: 'x'.repeat(600) } })]
    const text = buildFeedbackText({ type: 'bug', description: 'x', contact: '' }, { ...baseOptions, reports })
    expect(text).toContain('…(截断)')
    expect(text).not.toContain('x'.repeat(600))
  })

  it('超过 5 条 → 只附最近 5 条但总数如实', () => {
    const reports = Array.from({ length: 8 }, (_, i) => makeReport({ error: { name: 'E', message: 'm' + i } }, 'r' + i))
    const text = buildFeedbackText({ type: 'bug', description: 'x', contact: '' }, { ...baseOptions, reports })
    expect(text).toContain('附最近 5 条')
    expect(text).toContain('共 8 条')
    expect(text).toContain('m4')
    expect(text).not.toContain('m5')
  })
})

describe('copyTextToClipboard', () => {
  afterEach(restoreClipboard)

  it('clipboard.writeText 成功 → true 且写入文本', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    setClipboard({ writeText })
    await expect(copyTextToClipboard('hello')).resolves.toBe(true)
    expect(writeText).toHaveBeenCalledWith('hello')
  })

  it('clipboard 缺失 → execCommand 降级成功', async () => {
    setClipboard(undefined)
    const execCommand = vi.fn().mockReturnValue(true)
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand })
    await expect(copyTextToClipboard('hello')).resolves.toBe(true)
    expect(execCommand).toHaveBeenCalledWith('copy')
  })

  it('clipboard.writeText 拒绝 → false 不抛错', async () => {
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error('denied')) })
    await expect(copyTextToClipboard('hello')).resolves.toBe(false)
  })
})

describe('useFeedbackSubmit.submitFeedback', () => {
  afterEach(restoreClipboard)

  it('成功 → copied true 且返回整理文本', async () => {
    setClipboard({ writeText: vi.fn().mockResolvedValue(undefined) })
    const { submitFeedback } = useFeedbackSubmit()
    const result = await submitFeedback({ type: 'bug', description: 'x', contact: '' }, baseOptions)
    expect(result.copied).toBe(true)
    expect(result.text).toContain('【反馈类型】Bug 反馈')
  })

  it('复制失败 → copied false 但不谎报成功', async () => {
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error('denied')) })
    const { submitFeedback } = useFeedbackSubmit()
    const result = await submitFeedback({ type: 'bug', description: 'x', contact: '' }, baseOptions)
    expect(result.copied).toBe(false)
    expect(result.text).toContain('【反馈类型】Bug 反馈')
  })
})
