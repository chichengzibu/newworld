/**
 * New World - useChatAttachments 单测(自 Chat.vue 抽出)
 *
 * 多模态输入处理簇的直接单测:拖拽/粘贴入口、格式与大小校验、
 * 图片 base64 读取、附件增删、截图接入(消费单次/旧截图替换/空捕获降级/尺寸估算)。
 * ElMessage 与 screenshotStore 全替身;FileReader 本地桩(确定性结果)。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const ui = vi.hoisted(() => ({
  warnings: [] as string[],
}))

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: {
    warning: (m: string) => { ui.warnings.push(String(m)) },
  },
}))

const screenshotStore = vi.hoisted(() => ({
  pending: null as unknown,
  consume: vi.fn(),
}))

vi.mock('@/stores/screenshot', () => ({
  useScreenshotStore: () => screenshotStore,
}))

import { useChatAttachments } from '../../src/composables/useChatAttachments'

const DATA_URL = 'data:image/png;base64,QUJD'

class FileReaderStub {
  result = ''
  onload: ((e: { target: { result: string } }) => void) | null = null
  readAsDataURL(_file: File): void {
    queueMicrotask(() => {
      this.result = DATA_URL
      this.onload?.({ target: { result: this.result } })
    })
  }
}

function makeFile(name: string, type: string, sizeOverride?: number): File {
  const file = new File(['x'], name, { type })
  if (sizeOverride !== undefined) {
    Object.defineProperty(file, 'size', { value: sizeOverride })
  }
  return file
}

function setup() {
  return useChatAttachments()
}

beforeEach(() => {
  ui.warnings = []
  screenshotStore.pending = null
  screenshotStore.consume.mockReset()
  vi.stubGlobal('FileReader', FileReaderStub)
})

describe('useChatAttachments: 拖拽/粘贴入口', () => {
  it('handleDragOver 设置 dropEffect=copy', () => {
    const m = setup()
    const event = { dataTransfer: { dropEffect: '' } } as unknown as DragEvent
    m.handleDragOver(event)
    expect(event.dataTransfer!.dropEffect).toBe('copy')
  })

  it('handleDrop 处理全部拖入文件', async () => {
    const m = setup()
    const event = {
      dataTransfer: { files: [makeFile('a.png', 'image/png'), makeFile('b.md', 'text/markdown')] },
    } as unknown as DragEvent
    await m.handleDrop(event)
    expect(m.attachedFiles.value.map((f) => f.name)).toEqual(['a.png', 'b.md'])
    expect(m.attachedFiles.value[0].type).toBe('image')
    expect(m.attachedFiles.value[1].type).toBe('document')
  })

  it('handlePaste 只处理图片项', async () => {
    const m = setup()
    const img = makeFile('clip.png', 'image/png')
    const event = {
      clipboardData: {
        items: [
          { type: 'text/plain', getAsFile: () => null },
          { type: 'image/png', getAsFile: () => img },
        ],
      },
    } as unknown as ClipboardEvent
    await m.handlePaste(event)
    expect(m.attachedFiles.value).toHaveLength(1)
    expect(m.attachedFiles.value[0].name).toBe('clip.png')
  })
})

describe('useChatAttachments: 校验与读取', () => {
  it('不支持的格式警告并跳过', async () => {
    const m = setup()
    await m.processFiles([makeFile('evil.exe', 'application/octet-stream')])
    expect(m.attachedFiles.value).toHaveLength(0)
    expect(ui.warnings).toEqual(['不支持的文件格式: .exe'])
  })

  it('超过 100MB 告警并跳过', async () => {
    const m = setup()
    await m.processFiles([makeFile('big.txt', 'text/plain', 101 * 1024 * 1024)])
    expect(m.attachedFiles.value).toHaveLength(0)
    expect(ui.warnings).toEqual(['文件大小超过限制 (100MB)'])
  })

  it('图片附件带 base64 与 url,文档附件不带', async () => {
    const m = setup()
    await m.processFiles([makeFile('a.png', 'image/png'), makeFile('b.txt', 'text/plain')])
    const [img, doc] = m.attachedFiles.value
    expect(img.base64).toBe('QUJD')
    expect(img.url).toBe(DATA_URL)
    expect(doc.base64).toBeUndefined()
    expect(doc.url).toBeUndefined()
    expect(doc.mimeType).toBe('text/plain')
  })
})

describe('useChatAttachments: 附件增删', () => {
  it('removeAttachedFile 按索引移除', async () => {
    const m = setup()
    await m.processFiles([makeFile('a.txt', 'text/plain'), makeFile('b.txt', 'text/plain')])
    m.removeAttachedFile(0)
    expect(m.attachedFiles.value.map((f) => f.name)).toEqual(['b.txt'])
  })

  it('clearAllAttachedFiles 清空全部', async () => {
    const m = setup()
    await m.processFiles([makeFile('a.txt', 'text/plain')])
    m.clearAllAttachedFiles()
    expect(m.attachedFiles.value).toHaveLength(0)
  })
})

describe('useChatAttachments: 截图接入', () => {
  it('consume 空或失败直接返回,不加附件', () => {
    const m = setup()
    screenshotStore.consume.mockReturnValue(null)
    m.applyPendingScreenshot()
    expect(m.attachedFiles.value).toHaveLength(0)

    screenshotStore.consume.mockReturnValue({ success: false })
    m.applyPendingScreenshot()
    expect(m.attachedFiles.value).toHaveLength(0)
  })

  it('成功捕获时添加截图附件(源/名称/id/尺寸)', () => {
    const m = setup()
    screenshotStore.consume.mockReturnValue({
      success: true,
      dataUrl: DATA_URL,
      ts: 1733644800000,
      sizeBytes: 1234,
    })
    m.applyPendingScreenshot()
    expect(m.attachedFiles.value).toHaveLength(1)
    const shot = m.attachedFiles.value[0]
    expect(shot.source).toBe('screenshot')
    expect(shot.type).toBe('image')
    expect(shot.mimeType).toBe('image/png')
    expect(shot.id).toBe('screenshot_1733644800000')
    expect(shot.name).toContain('屏幕截图')
    expect(shot.size).toBe(1234)
    expect(shot.base64).toBe('QUJD')
  })

  it('新截图替换旧截图,保留非截图附件', async () => {
    const m = setup()
    screenshotStore.consume.mockReturnValue({
      success: true, dataUrl: DATA_URL, ts: 1, sizeBytes: 10,
    })
    m.applyPendingScreenshot()
    await m.processFiles([makeFile('doc.txt', 'text/plain')])
    screenshotStore.consume.mockReturnValue({
      success: true, dataUrl: DATA_URL, ts: 2, sizeBytes: 20,
    })
    m.applyPendingScreenshot()
    const shots = m.attachedFiles.value.filter((f) => f.source === 'screenshot')
    expect(shots).toHaveLength(1)
    expect(shots[0].id).toBe('screenshot_2')
    expect(m.attachedFiles.value.some((f) => f.name === 'doc.txt')).toBe(true)
  })

  it('sizeBytes 缺失时按 base64 长度估算尺寸', () => {
    const m = setup()
    screenshotStore.consume.mockReturnValue({
      success: true, dataUrl: DATA_URL, ts: 5,
    })
    m.applyPendingScreenshot()
    // base64 'QUJD' 长度 4 -> Math.floor(4 * 3 / 4) = 3
    expect(m.attachedFiles.value[0].size).toBe(3)
  })
})
