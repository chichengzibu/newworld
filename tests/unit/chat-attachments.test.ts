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

// inc-165:office 提取由主进程承载(file:extract-office,真实 fixture 见 office-content.test.ts);
// 本文件只钉 composable 接线语义:扩展名分发/尺寸预检/IPC 结果映射/失败警告/共用上限截断。
const officeExtract = vi.hoisted(() => ({
  extractOffice: vi.fn(),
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

function makeFile(name: string, type: string, sizeOverride?: number, content = 'x'): File {
  const file = new File([content], name, { type })
  if (sizeOverride !== undefined) {
    Object.defineProperty(file, 'size', { value: sizeOverride })
  }
  // jsdom 25 未实现 Blob.text();Chromium 实现。此处按构造内容确定性补实现
  //(inc-164 文本接线测试依赖;真实 File 对象在 Chromium 自带该方法)。
  Object.defineProperty(file, 'text', { value: async () => content, configurable: true })
  return file
}

function setup() {
  return useChatAttachments()
}

beforeEach(() => {
  ui.warnings = []
  screenshotStore.pending = null
  screenshotStore.consume.mockReset()
  officeExtract.extractOffice.mockReset()
  officeExtract.extractOffice.mockResolvedValue({ success: true, data: { text: 'office extracted text' } })
  // inc-165:office 提取走 IPC——electronAPI.file.extractOffice 页内替身(与 d.ts 投影同形)
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { file: { extractOffice: officeExtract.extractOffice } },
  })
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

  it('图片附件带 base64 与 url,文档附件带 content 接线(inc-164)', async () => {
    const m = setup()
    await m.processFiles([makeFile('a.png', 'image/png'), makeFile('b.txt', 'text/plain')])
    const [img, doc] = m.attachedFiles.value
    expect(img.base64).toBe('QUJD')
    expect(img.url).toBe(DATA_URL)
    expect(doc.base64).toBeUndefined()
    expect(doc.url).toBeUndefined()
    expect(doc.content).toBe('x')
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


describe('useChatAttachments: 文档附件内容接线(inc-164)', () => {
  it('文本附件经 File.text() 接线 content', async () => {
    const m = setup()
    await m.processFiles([makeFile('doc.md', 'text/markdown', undefined, '# hello')])
    expect(m.attachedFiles.value).toHaveLength(1)
    expect(m.attachedFiles.value[0].type).toBe('document')
    expect(m.attachedFiles.value[0].content).toBe('# hello')
    expect(ui.warnings).toEqual([])
  })

  it('文本附件超 50,000 字符上限截断并带标记', async () => {
    const m = setup()
    const big = 'x'.repeat(50001)
    await m.processFiles([makeFile('big.txt', 'text/plain', undefined, big)])
    const [doc] = m.attachedFiles.value
    const marker = '\n\n【内容已截断:原文 50001 字符,注入上限 50000 字符】'
    expect(doc.content).toBe('x'.repeat(50000) + marker)
    expect(doc.content).toContain('内容已截断')
    expect(doc.content).toContain('原文 50001 字符')
  })

  it('文本附件读取失败显式警告且不进列表', async () => {
    const m = setup()
    const bad = makeFile('bad.txt', 'text/plain')
    Object.defineProperty(bad, 'text', { value: async () => { throw new Error('read error') } })
    await m.processFiles([bad])
    expect(m.attachedFiles.value).toHaveLength(0)
    expect(ui.warnings).toEqual(['读取「bad.txt」失败,请重试'])
  })

  it('pdf/.xls/.doc/.ico 显式拒绝不进列表(inc-165:.xlsx/.docx 已移入内容提取接线)', async () => {
    const m = setup()
    await m.processFiles([
      makeFile('report.pdf', 'application/pdf'),
      makeFile('legacy.doc', 'application/msword'),
      makeFile('legacy.xls', 'application/vnd.ms-excel'),
      makeFile('icon.ico', 'image/x-icon'),
    ])
    expect(m.attachedFiles.value).toHaveLength(0)
    expect(ui.warnings).toHaveLength(4)
    expect(ui.warnings[0]).toContain('「report.pdf」')
    expect(ui.warnings[0]).toContain('暂不支持内容解析')
    expect(ui.warnings[0]).toContain('附件不会进入模型上下文')
    expect(ui.warnings[3]).toContain('「icon.ico」')
  })

  it('图片附件仍走 base64 且不受文本接线影响', async () => {
    const m = setup()
    await m.processFiles([makeFile('a.png', 'image/png')])
    const [img] = m.attachedFiles.value
    expect(img.type).toBe('image')
    expect(img.base64).toBe('QUJD')
    expect(img.url).toBe(DATA_URL)
    expect(img.content).toBeUndefined()
  })
})

describe('useChatAttachments: office 附件内容提取接线(inc-165)', () => {
  it('.xlsx/.docx 附件经 base64 IPC 提取进列表并收到扩展名与字节', async () => {
    const m = setup()
    await m.processFiles([
      makeFile('sheet.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
      makeFile('doc.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
    ])
    expect(m.attachedFiles.value.map((f) => f.name)).toEqual(['sheet.xlsx', 'doc.docx'])
    expect(m.attachedFiles.value.every((f) => f.type === 'document' && f.content === 'office extracted text')).toBe(true)
    expect(officeExtract.extractOffice).toHaveBeenCalledTimes(2)
    // FileReaderStub 的 DATA_URL 尾段即 base64 wire(确定性)
    expect(officeExtract.extractOffice.mock.calls[0][0]).toEqual({ ext: '.xlsx', base64: 'QUJD' })
    expect(officeExtract.extractOffice.mock.calls[1][0]).toEqual({ ext: '.docx', base64: 'QUJD' })
    expect(ui.warnings).toEqual([])
  })

  it('office 附件超 20MB 显式警告不进列表且不触发 IPC', async () => {
    const m = setup()
    await m.processFiles([
      makeFile('huge.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 21 * 1024 * 1024),
    ])
    expect(m.attachedFiles.value).toHaveLength(0)
    expect(ui.warnings).toHaveLength(1)
    expect(ui.warnings[0]).toContain('「huge.xlsx」')
    expect(ui.warnings[0]).toContain('超过内容解析大小上限')
    expect(officeExtract.extractOffice).not.toHaveBeenCalled()
  })

  it('主进程返回失败信封显式警告不进列表', async () => {
    officeExtract.extractOffice.mockResolvedValue({ success: false, error: 'docx 无可提取文本' })
    const m = setup()
    await m.processFiles([
      makeFile('broken.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
    ])
    expect(m.attachedFiles.value).toHaveLength(0)
    expect(ui.warnings).toEqual(['「broken.docx」解析失败(docx 无可提取文本),请重试'])
  })

  it('IPC 调用异常显式警告不进列表', async () => {
    officeExtract.extractOffice.mockRejectedValue(new Error('ipc down'))
    const m = setup()
    await m.processFiles([
      makeFile('broken.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
    ])
    expect(m.attachedFiles.value).toHaveLength(0)
    expect(ui.warnings).toEqual(['「broken.docx」解析失败(文件可能损坏或格式不兼容),请重试'])
  })

  it('electronAPI 缺失时显式提示不可用,不静默不进列表', async () => {
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: {} })
    const m = setup()
    await m.processFiles([
      makeFile('broken.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
    ])
    expect(m.attachedFiles.value).toHaveLength(0)
    expect(ui.warnings).toEqual(['「broken.docx」内容提取不可用(IPC 接口缺失),请重启应用后重试'])
  })

  it('office 提取内容与文本共用 50,000 字符上限截断', async () => {
    officeExtract.extractOffice.mockResolvedValue({ success: true, data: { text: 'x'.repeat(50001) } })
    const m = setup()
    await m.processFiles([makeFile('big.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')])
    const [doc] = m.attachedFiles.value
    const marker = '\n\n【内容已截断:原文 50001 字符,注入上限 50000 字符】'
    expect(doc.content).toBe('x'.repeat(50000) + marker)
  })
})
