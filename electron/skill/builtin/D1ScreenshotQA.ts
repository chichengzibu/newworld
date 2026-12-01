/**
 * New World - Skill / D1ScreenshotQA (W5.3)
 *
 * Screenshot-Q&A demo skill. Triggered by the Cmd/Ctrl+Shift+S global shortcut
 * registered in GlobalShortcut.ts. Captures the screen via Electron's
 * desktopCapturer, then emits a d1:screenshot:captured IPC event so the
 * renderer can hand it off to the Agent for visual reasoning.
 *
 * W5 ships the capture + IPC + stub answer; W6+W7 wire LLM vision and
 * SelfLearner skill crystallization.
 */

import { LogManager } from '../../core/LogManager'
import { BrowserWindow } from 'electron'
import { SkillRuntime } from '../../runtime/skill/SkillRuntime'
import type { SkillDefinition } from '../../runtime/skill/SkillRuntime'
// 真实视觉通道（v4.14 已接入 visionComplete，此处把 D1 接上去）
import { ScreenVision } from '../../computeruse/ScreenVision'

export const D1_SKILL_NAME = 'd1:screenshot-qa'

export async function handleD1Shortcut(): Promise<void> {
  const log = LogManager.getInstance()
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  if (!win) {
    log.warn('D1ScreenshotQA: 无可用 BrowserWindow')
    return
  }
  try {
    const { desktopCapturer } = await import('electron')
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1920, height: 1080 },
    })
    if (sources.length === 0) {
      log.warn('D1ScreenshotQA: 无屏幕源')
      return
    }
    const source = sources[0]
    const thumbnail = source.thumbnail
    const dataUrl = thumbnail.toDataURL()
    const buffer = thumbnail.toPNG()
    const size = thumbnail.getSize()

    win.webContents.send('d1:screenshot:captured', {
      ts: Date.now(),
      dataUrlPreview: dataUrl.slice(0, 200) + '...[truncated]',
      sizeBytes: buffer.length,
      width: size.width,
      height: size.height,
      note: 'W5 阶段 D1 stub:图片已截,Agent 真实理解待 LLM 接入',
    })

    log.info(
      `D1ScreenshotQA: 截图 ${size.width}x${size.height}, ${buffer.length} bytes`,
    )
  } catch (e) {
    log.error('D1ScreenshotQA: 截屏失败', e)
  }
}

/**
 * Skill handler in the format SkillRuntime expects.
 * Self-registers on import so main.ts boot picks it up.
 *
 * 【v4.11 接通视觉模型】
 * 此前这里只解析 dataUrl 的格式和大小，然后回一句"视觉理解留 hook" ——
 * 而 ScreenVision.understandFrame 其实早就接了真实视觉通道（v4.14）。
 * 结果是：能力存在但不接线，用户截图提问得到的是占位文案。
 *
 * 现在的行为：
 *   · 视觉模型已配置 → 调 ScreenVision.understandFrame 拿真实理解结果
 *   · 视觉模型未配置/调用失败 → **如实说明原因**，绝不编造画面内容
 *
 * 这个"宁可说不可用也不编"的原则与 ScreenVision 保持一致 ——
 * 编造的画面描述会让上层模型基于幻觉继续决策，比直接报错危险得多。
 */
export const d1SkillDefinition: SkillDefinition = {
  name: D1_SKILL_NAME,
  description: '用户截屏后,Agent 对截图内容提问并回答',
  requiresPermission: false,
  handler: async (args) => {
    const log = LogManager.getInstance()
    const a = args as { question?: string; imageDataUrl?: string }
    log.info(`D1 skill 触发 question="${a.question ?? ''}", 有图=${!!a.imageDataUrl}`)

    // 1. 解析 imageDataUrl 元数据 (PNG/JPEG prefix + base64 payload)
    let imageMeta: { format: string; sizeBytes: number; approxDimensions?: string } | null = null
    if (a.imageDataUrl && typeof a.imageDataUrl === 'string') {
      const match = a.imageDataUrl.match(/^data:image\/(\w+);base64,(.+)$/)
      if (match) {
        const format = match[1].toUpperCase()
        const base64 = match[2]
        const sizeBytes = Math.floor((base64.length * 3) / 4)
        imageMeta = { format, sizeBytes }
      }
    }
    if (!imageMeta) {
      return {
        ok: true,
        captured: null,
        answer: '[D1] 未提供图像数据。请先截屏 (Ctrl/Cmd+Shift+S)。',
      }
    }

    // 2. 走真实视觉通道
    try {
      const vision = ScreenVision.getInstance()
      const understanding = await vision.understandFrame(
        { dataUrl: a.imageDataUrl as string } as never,
        a.question,
      )

      if (!understanding.available) {
        // 视觉不可用 —— 如实说明，不编造
        return {
          ok: true,
          captured: imageMeta,
          answer:
            `[D1] 已捕获截图（${imageMeta.format}，约 ${imageMeta.sizeBytes} bytes），` +
            `但无法理解画面内容：${understanding.unavailableReason ?? '视觉模型不可用'}。\n` +
            `请到「设置 → 模型」配置视觉模型后重试。`,
          visionAvailable: false,
        }
      }

      // 真实理解结果
      const lines: string[] = []
      if (understanding.description) lines.push(understanding.description)
      if (understanding.elements.length > 0) {
        const items = understanding.elements
          .filter((e) => e.text)
          .slice(0, 12)
          .map((e) => `- [${e.type}] ${e.text}`)
        if (items.length > 0) {
          lines.push('')
          lines.push('画面中的元素：')
          lines.push(...items)
        }
      }
      if (a.question) {
        lines.push('')
        lines.push(`针对「${a.question}」的回答见上方描述。`)
      }

      return {
        ok: true,
        captured: imageMeta,
        answer: lines.join('\n') || '[D1] 视觉模型返回了空描述。',
        visionAvailable: true,
      }
    } catch (e) {
      log.error('D1 skill: 视觉理解失败', e)
      return {
        ok: true,
        captured: imageMeta,
        answer: `[D1] 已捕获截图（${imageMeta.format}，约 ${imageMeta.sizeBytes} bytes），但视觉理解出错：${String(e)}。`,
        visionAvailable: false,
      }
    }
  },
}

let registered = false
export function ensureD1SkillRegistered(): void {
  if (registered) return
  SkillRuntime.getInstance().register(d1SkillDefinition)
  registered = true
}