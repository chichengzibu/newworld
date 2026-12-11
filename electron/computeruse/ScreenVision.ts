import { LogManager } from '../core/LogManager'
import { LlmClient } from '../llm/LlmClient'
import { getVisionSettings } from '../llm/visionSettings'
import type { InlineLlmConfig, LlmProvider } from '../llm/types'

export interface ScreenFrame {
  ts: number
  dataUrl: string
  width: number
  height: number
  byteSize: number
}

export interface RecordingResult {
  frames: ScreenFrame[]
  durationMs: number
  startedAt: number
  endedAt: number
  fps: number
}

interface RecordingState {
  frames: ScreenFrame[]
  timer?: ReturnType<typeof setInterval>
  startedAt?: number
  fps: number
}

export interface VisionUnderstandingOverrides {
  provider?: LlmProvider
  model?: string
  config?: InlineLlmConfig
}

/**
 * ScreenVision: 全屏截帧器
 *
 * 【v4.12 修复】原先 `captureFrame()` 第一行是 `if (!this.recording) return null`，
 * 只有 startRecording() 之后才能截屏。但三个调用方
 * （ComputerUseHandler / IpcServer / A5ComputerUse skill）都是**不录制、直接要一帧**，
 * 于是全部拿到 null —— 整条 Computer Use 链路第一步就必然失败。
 *
 * 现在拆成两个语义清晰的方法：
 *   · captureOnce()   —— 单次截屏，不依赖录制状态（三个调用方真正需要的）
 *   · captureFrame()  —— 录制中的一帧（保留原语义，录制用）
 * 并让 captureFrame 在未录制时回落到 captureOnce，避免再出现"要一帧却拿不到"。
 */
export class ScreenVision {
  private static instance: ScreenVision
  private log = LogManager.getInstance()
  private recording: RecordingState | null = null
  private fps: number = 1
  private maxFrames: number = 60

  private constructor() {}

  public static getInstance(): ScreenVision {
    if (!ScreenVision.instance) ScreenVision.instance = new ScreenVision()
    return ScreenVision.instance
  }

  async startRecording(fps = 1): Promise<void> {
    if (this.recording) {
      this.log.warn('ScreenVision: 已在录制中,先 stop')
      await this.stopRecording()
    }
    this.fps = fps
    this.recording = { frames: [], startedAt: Date.now(), fps }
    const intervalMs = 1000 / fps
    this.recording.timer = setInterval(() => void this.captureFrame(), intervalMs)
    this.log.info(`ScreenVision: 开始录制 ${fps}fps`)
  }

  /**
   * 单次截屏 —— 不依赖录制状态。
   * 这是 ComputerUseHandler / IpcServer / A5 skill 真正需要的能力。
   */
  async captureOnce(opts: { width?: number; height?: number } = {}): Promise<ScreenFrame | null> {
    const width = opts.width ?? 1280
    const height = opts.height ?? 720
    try {
      const { desktopCapturer } = await import('electron')
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width, height },
      })
      if (sources.length === 0) {
        this.log.warn('ScreenVision.captureOnce: 没有可用的屏幕源')
        return null
      }
      const img = sources[0].thumbnail
      const dataUrl = img.toDataURL()
      const size = img.getSize()
      return {
        ts: Date.now(),
        dataUrl,
        width: size.width,
        height: size.height,
        byteSize: Math.floor((dataUrl.length * 3) / 4),
      }
    } catch (e) {
      this.log.error('ScreenVision.captureOnce: 截屏失败', e)
      return null
    }
  }

  /**
   * 录制中的一帧。未录制时回落到 captureOnce —— 调用方要一帧就该给它一帧，
   * 「没在录制」不是「不能截屏」。
   */
  async captureFrame(): Promise<ScreenFrame | null> {
    if (!this.recording) {
      return this.captureOnce()
    }
    if (this.recording.frames.length >= this.maxFrames) {
      this.log.warn('ScreenVision: 达上限,自动停止')
      await this.stopRecording()
      return null
    }
    const frame = await this.captureOnce()
    if (frame) this.recording.frames.push(frame)
    return frame
  }

  async stopRecording(): Promise<RecordingResult | null> {
    if (!this.recording) return null
    if (this.recording.timer) clearInterval(this.recording.timer)
    const frames = this.recording.frames
    const startedAt = this.recording.startedAt ?? Date.now()
    const endedAt = Date.now()
    const durationMs = endedAt - startedAt
    const result: RecordingResult = {
      frames,
      durationMs,
      startedAt,
      endedAt,
      fps: this.recording.fps,
    }
    this.recording = null
    this.log.info(`ScreenVision: 录制结束,${frames.length} 帧,${durationMs}ms`)
    return result
  }

  isRecording(): boolean {
    return this.recording !== null
  }

  // ============ W8 扩展:additive,不改既有方法 ============

  async captureAndAnalyze(opts: AnalyzeOptions = {}): Promise<{ frame: ScreenFrame; ocr?: OcrResult; understanding?: VisionUnderstanding; durationMs: number }> {
    const startMs = Date.now()
    const frame = await this.captureOnce()
    if (!frame) {
      throw new Error('ScreenVision: 截屏失败（无可用的屏幕源或系统拒绝屏幕录制权限）')
    }
    const result: { frame: ScreenFrame; ocr?: OcrResult; understanding?: VisionUnderstanding; durationMs: number } = {
      frame,
      durationMs: Date.now() - startMs,
    }
    if (opts.ocr !== false) {
      result.ocr = await this.ocrFrame(frame)
    }
    if (opts.understand !== false) {
      result.understanding = await this.understandFrame(frame, opts.prompt)
    }
    return result
  }

  /**
   * 屏幕理解 —— 真调视觉模型（v4.14）。
   *
   * LlmMessage 已加可选 images 字段 + 四个适配器已支持图片 content parts，
   * 这里把截屏 dataUrl 交给视觉模型，解析结构化 UI 描述。
   * 失败一律降级 available:false + 明确原因，绝不把占位文案当真实屏幕内容
   * 拼进 ComputerUseHandler 的 prompt（那会让模型基于"待接入"去瞎猜决策）。
   */
  async understandFrame(
    frame: ScreenFrame,
    focusPrompt?: string,
    overrides: VisionUnderstandingOverrides = {},
  ): Promise<VisionUnderstanding> {
    const empty = (reason: string): VisionUnderstanding => ({
      available: false, unavailableReason: reason, description: '', elements: [], clickable: [],
    })
    try {
      const settings = getVisionSettings()
      const system = [
        '你是屏幕理解助手。仔细描述这张截图：当前是什么应用/网页，正在显示什么内容，',
        '有哪些可交互元素（按钮/输入框/链接/图标）及其大致位置。',
        '严格输出 JSON（不要 markdown 代码块）：',
        '{"description":"整体描述","elements":[{"type":"button|input|text|image|icon|unknown",',
        '"bbox":{"x":0,"y":0,"w":0,"h":0},"text":"可见文字"}],',
        '"clickable":[{"x":0,"y":0,"label":"按钮文字"}]}',
        '坐标用 0-1000 的相对值（左→右、上→下）。只描述画面里真实存在的东西，看不到就说没看到。',
      ].join('')
      const prompt = focusPrompt
        ? `请重点回答：${focusPrompt}\n并给出完整 JSON 结构。`
        : '描述屏幕并输出 JSON。'
      const res = await LlmClient.getInstance().visionComplete(prompt, [{ dataUrl: frame.dataUrl }], {
        provider: overrides.provider ?? ((settings.provider || undefined) as LlmProvider | undefined),
        model: (overrides.model ?? settings.model) || undefined,
        config: overrides.config,
        system,
        maxTokens: 1200,
        temperature: 0.2,
      })
      if (!res.ok) return empty(`视觉模型调用失败：${res.error ?? '未知错误'}`)
      const parsed = parseVisionJson(res.content)
      if (!parsed) return empty(`视觉模型输出无法解析为屏幕结构（原始输出：${res.content.slice(0, 120)}）`)
      return {
        available: true,
        description: parsed.description || res.content.slice(0, 500),
        elements: Array.isArray(parsed.elements) ? parsed.elements : [],
        clickable: Array.isArray(parsed.clickable) ? parsed.clickable : [],
      }
    } catch (e) {
      return empty(`屏幕理解异常：${(e as Error).message}`)
    }
  }

  /**
   * OCR —— 走视觉模型读字（v4.14）。
   *
   * 之前是 available:false 占位（不想引 tesseract.js +30MB）。现在视觉模型already
   * 在 understandFrame 里可用，OCR 复用同一通道、让它顺带逐字转录画面文字即可，
   * 零新增依赖、安装包不涨。仍是启发式（模型可能漏字），confidence 标注为估计值。
   */
  async ocrFrame(frame: ScreenFrame): Promise<OcrResult> {
    const empty = (reason: string): OcrResult => ({
      available: false, unavailableReason: reason, text: '', confidence: 0, blocks: [],
    })
    try {
      const settings = getVisionSettings()
      const res = await LlmClient.getInstance().visionComplete(
        '逐字转录这张截图里的所有可见文字，保持原有行序与布局。只输出文字本身，不要解释。',
        [{ dataUrl: frame.dataUrl }],
        {
          provider: (settings.provider || undefined) as LlmProvider | undefined,
          model: settings.model || undefined,
          system: '你是 OCR 引擎。忠实转录图片中的文字，不臆测、不翻译、不总结。',
          maxTokens: 1000,
          temperature: 0,
        },
      )
      if (!res.ok) return empty(`视觉模型 OCR 失败：${res.error ?? '未知错误'}`)
      const text = res.content.trim()
      if (!text) return empty('视觉模型未识别出任何文字')
      return { available: true, text, confidence: 0.8, blocks: [] }
    } catch (e) {
      return empty(`OCR 异常：${(e as Error).message}`)
    }
  }
}

/** 从模型输出里抠出 JSON（容忍 ```json 包裹 / 前后解释文字） */
function parseVisionJson(raw: string): {
  description?: string
  elements?: VisionUnderstanding['elements']
  clickable?: VisionUnderstanding['clickable']
} | null {
  let s = raw.trim()
  if (s.startsWith('```')) s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '')
  const m = s.match(/\{[\s\S]*\}/)
  if (!m) return null
  try {
    return JSON.parse(m[0]) as ReturnType<typeof parseVisionJson>
  } catch {
    return null
  }
}

export interface OcrResult {
  /** 该能力当前是否可用；false 时 text/blocks 一定为空，**不代表屏幕上无文字** */
  available: boolean
  /** available=false 时的原因说明 */
  unavailableReason?: string
  text: string
  confidence: number
  blocks: Array<{ text: string; bbox: { x: number; y: number; w: number; h: number }; confidence: number }>
}

export interface VisionUnderstanding {
  /** 该能力当前是否可用；false 时 description/elements 一定为空 */
  available: boolean
  /** available=false 时的原因说明 */
  unavailableReason?: string
  description: string
  elements: Array<{ type: 'button' | 'input' | 'text' | 'image' | 'icon' | 'unknown'; bbox: { x: number; y: number; w: number; h: number }; text?: string }>
  /** 推断的"可点击区域" */
  clickable: Array<{ x: number; y: number; label?: string }>
}

export interface AnalyzeOptions {
  ocr?: boolean
  understand?: boolean
  model?: 'ollama-llava' | 'openai-gpt4v'
  /** 视觉理解的关注点（如「读出弹窗按钮文字」） */
  prompt?: string
}
