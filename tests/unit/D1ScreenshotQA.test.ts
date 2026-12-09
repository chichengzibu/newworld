/**
 * D1ScreenshotQA handler 测试
 *
 * 【v4.11 变更说明】
 * 旧断言检查 answer 里回显用户问题（"描述这个图"）—— 那时 D1 只解析图像元数据，
 * 然后把问题原样写回去当"回答"。这其实是假的：用户以为得到了理解，其实什么都没看。
 *
 * 现在 D1 接了真实视觉通道（ScreenVision.understandFrame），契约变成：
 *   · 视觉可用   → answer 是真实画面描述
 *   · 视觉不可用 → answer **如实说明原因**，绝不编造画面
 * 所以断言改为验证「绝不伪造」这条底线，而不是验证回显。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const understandFrame = vi.fn()
const captureOnce = vi.fn()
const sendScreenshot = vi.fn()
const showWindow = vi.fn()
const focusWindow = vi.fn()

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-test') },
  BrowserWindow: {
    getFocusedWindow: vi.fn(() => ({
      webContents: { send: sendScreenshot },
      isDestroyed: () => false,
      show: showWindow,
      focus: focusWindow,
    })),
    getAllWindows: vi.fn(() => []),
  },
}))

vi.mock('../../electron/computeruse/ScreenVision', () => ({
  ScreenVision: {
    getInstance: () => ({ understandFrame, captureOnce }),
  },
}))

const {
  D1_SCREENSHOT_CAPTURED_CHANNEL,
  d1SkillDefinition,
  handleD1Shortcut,
} = await import('../../electron/skill/builtin/D1ScreenshotQA')

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
const TINY_JPEG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAr/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AL+AB//Z'

describe('D1ScreenshotQA handler', () => {
  beforeEach(() => {
    understandFrame.mockReset()
    captureOnce.mockReset()
    sendScreenshot.mockReset()
    showWindow.mockReset()
    focusWindow.mockReset()
  })

  it('有图 + 视觉可用 → 返回真实画面描述（不是回显问题）', async () => {
    understandFrame.mockResolvedValue({
      available: true,
      description: '一个浅色背景的设置页面，左侧有导航栏。',
      elements: [
        { type: 'button', bbox: { x: 10, y: 20, w: 5, h: 5 }, text: '保存' },
        { type: 'text', bbox: { x: 10, y: 40, w: 5, h: 5 }, text: '通用设置' },
      ],
      clickable: [],
    })
    const r = await d1SkillDefinition.handler!(
      { question: '这是什么页面', imageDataUrl: TINY_PNG },
      {} as never,
    )
    expect(r.ok).toBe(true)
    expect((r as { captured?: { format: string } }).captured?.format).toBe('PNG')
    expect((r as { visionAvailable?: boolean }).visionAvailable).toBe(true)
    const ans = (r as { answer: string }).answer
    // 必须是真实描述
    expect(ans).toContain('设置页面')
    expect(ans).toContain('保存')
    // 不能是旧的占位文案
    expect(ans).not.toContain('留 hook')
  })

  it('视觉不可用 → 如实说明原因，且不编造任何画面内容', async () => {
    understandFrame.mockResolvedValue({
      available: false,
      unavailableReason: '视觉模型未配置',
      description: '',
      elements: [],
      clickable: [],
    })
    const r = await d1SkillDefinition.handler!(
      { question: '这是什么', imageDataUrl: TINY_PNG },
      {} as never,
    )
    expect(r.ok).toBe(false)
    expect((r as { visionAvailable?: boolean }).visionAvailable).toBe(false)
    const ans = (r as { answer: string }).answer
    expect(ans).toContain('无法理解画面内容')
    expect(ans).toContain('视觉模型未配置')
    // 【底线】不可用时 description 必须为空 —— 不能把占位文案当画面描述
    expect(
      (r as { answer: string }).answer.includes('留 hook'),
      '不可用时不得出现占位文案混充回答',
    ).toBe(false)
  })

  it('视觉通道抛错 → 捕获并如实报告，不崩', async () => {
    understandFrame.mockRejectedValue(new Error('network down'))
    const r = await d1SkillDefinition.handler!(
      { question: 'x', imageDataUrl: TINY_PNG },
      {} as never,
    )
    expect(r.ok).toBe(false)
    expect((r as { visionAvailable?: boolean }).visionAvailable).toBe(false)
    expect((r as { answer: string }).answer).toContain('视觉理解出错')
  })

  it('无 imageDataUrl → 提示先截屏', async () => {
    const r = await d1SkillDefinition.handler!({ question: 'x' }, {} as never)
    expect(r.ok).toBe(false)
    expect((r as { answer: string }).answer).toContain('未提供图像数据')
    // 没有图就不该去调视觉
    expect(understandFrame).not.toHaveBeenCalled()
  })

  it('JPEG 格式识别', async () => {
    understandFrame.mockResolvedValue({
      available: true, description: 'x', elements: [], clickable: [],
    })
    const r = await d1SkillDefinition.handler!(
      { question: 'x', imageDataUrl: TINY_JPEG },
      {} as never,
    )
    expect((r as { captured?: { format: string } }).captured?.format).toBe('JPEG')
  })

  it('问题会作为 focusPrompt 传给视觉模型（不是丢弃）', async () => {
    understandFrame.mockResolvedValue({
      available: true, description: 'x', elements: [], clickable: [],
    })
    await d1SkillDefinition.handler!(
      { question: '这个按钮是干什么的', imageDataUrl: TINY_PNG },
      {} as never,
    )
    expect(understandFrame).toHaveBeenCalledTimes(1)
    expect(understandFrame.mock.calls[0][1]).toBe('这个按钮是干什么的')
  })

  it('自动路由选中的视觉模型与内联配置会继续传到视觉通道', async () => {
    understandFrame.mockResolvedValue({
      available: true, description: 'x', elements: [], clickable: [],
    })
    const visionConfig = {
      provider: 'openai' as const,
      apiKey: 'sk-vision',
      apiBaseUrl: 'https://api.example.com/v1',
      timeoutMs: 30_000,
    }

    await d1SkillDefinition.handler!(
      {
        question: '读一下这张图',
        imageDataUrl: TINY_PNG,
        modelId: 'vision-model',
        visionConfig,
      },
      {} as never,
    )

    expect(understandFrame.mock.calls[0][2]).toEqual({
      model: 'vision-model',
      config: visionConfig,
    })
  })

  it('全局快捷键发送完整截图到聊天，不发送截断预览', async () => {
    captureOnce.mockResolvedValue({
      ts: 123,
      dataUrl: TINY_PNG,
      width: 800,
      height: 600,
      byteSize: 68,
    })

    await handleD1Shortcut()

    expect(sendScreenshot).toHaveBeenCalledWith(
      D1_SCREENSHOT_CAPTURED_CHANNEL,
      expect.objectContaining({
        success: true,
        dataUrl: TINY_PNG,
        width: 800,
        height: 600,
        sizeBytes: 68,
      }),
    )
    const payload = sendScreenshot.mock.calls[0][1] as Record<string, unknown>
    expect(payload).not.toHaveProperty('dataUrlPreview')
    expect(showWindow).toHaveBeenCalledTimes(1)
    expect(focusWindow).toHaveBeenCalledTimes(1)
  })

  it('全局快捷键截屏失败时把可诊断错误送到渲染层', async () => {
    captureOnce.mockResolvedValue(null)

    await handleD1Shortcut()

    expect(sendScreenshot).toHaveBeenCalledWith(
      D1_SCREENSHOT_CAPTURED_CHANNEL,
      expect.objectContaining({
        success: false,
        error: expect.stringContaining('屏幕源'),
      }),
    )
    expect(showWindow).not.toHaveBeenCalled()
  })
})
