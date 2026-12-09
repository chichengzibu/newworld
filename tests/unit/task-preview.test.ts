/**
 * New World - useTaskPreview 单测(自 Chat.vue 抽出)
 *
 * 任务预览确认对话框簇此前只有全视图级覆盖, 本文件补 composable 直接单测:
 * 初始状态 / listenForPreviewEvents 注册与 unsubscribe 透传 / 无 onPreview 静默 /
 * 事件触发打开对话框并回填可编辑首步(任一步含 contentFull 才回填, 首步优先 contentFull,
 * 首步缺失时兜底其 contentPreview; 全程无 contentFull 则保持空)/ hasEditableContent 判定 /
 * 确认兑现 Promise(携带或不携带编辑内容)与取消兑现 / 关闭对话框 /
 * 无 pending resolve 时仅关闭不抛。window.electronAPI.task.onPreview 用替身捕获回调,
 * 经回调返回的 Promise 验证确认/取消决策回传主进程的契约。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

import { useTaskPreview } from '../../src/composables/useTaskPreview'

let capturedCallback: ((data: any) => Promise<any>) | null = null
let onPreviewFn: ReturnType<typeof vi.fn>
let currentUnsubscribe: ReturnType<typeof vi.fn>

function installApi(hasOnPreview: boolean) {
  capturedCallback = null
  currentUnsubscribe = vi.fn(() => 'unsubscribed')
  onPreviewFn = vi.fn((cb: any) => {
    if (hasOnPreview) capturedCallback = cb
    return currentUnsubscribe
  })
  ;(globalThis as any).window = (globalThis as any).window || {}
  ;(globalThis as any).window.electronAPI = hasOnPreview
    ? { task: { onPreview: onPreviewFn } }
    : { task: {} }
}

function fire(data: any): Promise<any> {
  if (!capturedCallback) throw new Error('preview callback not captured')
  return capturedCallback(data)
}

beforeEach(() => {
  installApi(true)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useTaskPreview: 初始状态', () => {
  it('对话框关闭, 数据为空, 无可编辑内容', () => {
    const m = useTaskPreview()
    expect(m.showPreviewDialog.value).toBe(false)
    expect(m.previewData.value).toBeNull()
    expect(m.editedContent.value).toBe('')
    expect(m.hasEditableContent.value).toBe(false)
  })
})

describe('useTaskPreview: listenForPreviewEvents', () => {
  it('注册 onPreview 并原样透传 unsubscribe 函数', () => {
    const m = useTaskPreview()
    const result = m.listenForPreviewEvents()
    expect(onPreviewFn).toHaveBeenCalledTimes(1)
    expect(result).toBe(currentUnsubscribe)
    expect(result()).toBe('unsubscribed')
  })

  it('无 task.onPreview 时静默不注册不抛', () => {
    installApi(false)
    const m = useTaskPreview()
    expect(() => m.listenForPreviewEvents()).not.toThrow()
    expect(m.showPreviewDialog.value).toBe(false)
  })

  it('事件触发打开对话框并回填数据', () => {
    const m = useTaskPreview()
    m.listenForPreviewEvents()
    void fire({ originalInstruction: 'do thing', steps: [{ id: 's1', contentPreview: 'preview' }] })
    expect(m.showPreviewDialog.value).toBe(true)
    expect(m.previewData.value.originalInstruction).toBe('do thing')
    expect(m.previewData.value.steps).toHaveLength(1)
  })

  it('任一步含 contentFull 才回填: 首步优先 contentFull, 首步缺失兜底其 contentPreview', () => {
    const m = useTaskPreview()
    m.listenForPreviewEvents()
    void fire({ steps: [{ contentFull: 'full-text', contentPreview: 'prev' }, { contentFull: 'other' }] })
    expect(m.editedContent.value).toBe('full-text')

    installApi(true)
    const m2 = useTaskPreview()
    m2.listenForPreviewEvents()
    void fire({ steps: [{ contentPreview: 'only-preview' }, { contentFull: 'x' }] })
    expect(m2.editedContent.value).toBe('only-preview')
  })

  it('全程无 contentFull 时 editedContent 保持空', () => {
    const m = useTaskPreview()
    m.listenForPreviewEvents()
    void fire({ steps: [{ id: 's1', contentPreview: 'prev' }] })
    expect(m.editedContent.value).toBe('')
    expect(m.hasEditableContent.value).toBe(false)
  })
})

describe('useTaskPreview: hasEditableContent', () => {
  it('steps 含 contentFull 为真, 不含或无 steps 为假', () => {
    const m = useTaskPreview()
    m.previewData.value = { steps: [{ contentFull: 'x' }] }
    expect(m.hasEditableContent.value).toBe(true)
    m.previewData.value = { steps: [{ id: 's1' }] }
    expect(m.hasEditableContent.value).toBe(false)
    m.previewData.value = null
    expect(m.hasEditableContent.value).toBe(false)
  })
})

describe('useTaskPreview: 确认与取消兑现', () => {
  it('确认时有可编辑内容则携带编辑内容并关闭对话框', async () => {
    const m = useTaskPreview()
    m.listenForPreviewEvents()
    const pending = fire({ steps: [{ contentFull: 'edited-text' }] })
    expect(m.showPreviewDialog.value).toBe(true)
    await m.handlePreviewConfirm()
    expect(m.showPreviewDialog.value).toBe(false)
    await expect(pending).resolves.toEqual({ confirmed: true, editedContent: 'edited-text' })
  })

  it('确认时无可编辑内容则 editedContent 为 undefined', async () => {
    const m = useTaskPreview()
    m.listenForPreviewEvents()
    const pending = fire({ steps: [{ id: 's1' }] })
    await m.handlePreviewConfirm()
    await expect(pending).resolves.toEqual({ confirmed: true, editedContent: undefined })
  })

  it('取消时兑现 confirmed:false 并关闭对话框', async () => {
    const m = useTaskPreview()
    m.listenForPreviewEvents()
    const pending = fire({ steps: [{ contentFull: 'x' }] })
    m.handlePreviewCancel()
    expect(m.showPreviewDialog.value).toBe(false)
    await expect(pending).resolves.toEqual({ confirmed: false })
  })

  it('无 pending resolve 时确认/取消仅关闭对话框不抛', async () => {
    const m = useTaskPreview()
    m.listenForPreviewEvents()
    m.showPreviewDialog.value = true
    await m.handlePreviewConfirm()
    expect(m.showPreviewDialog.value).toBe(false)
    m.showPreviewDialog.value = true
    m.handlePreviewCancel()
    expect(m.showPreviewDialog.value).toBe(false)
  })
})