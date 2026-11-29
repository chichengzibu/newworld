/**
 * 多模态消息序列化（屏幕理解 / 浏览器截图 → 视觉模型）
 * ═══════════════════════════════════════════════════════════════
 * LlmMessage.content 保持 string（纯文本链路零改动），图片走独立可选字段 images。
 * 各 provider 适配器发请求前调 toOpenAiMessages / toAnthropicParts 转换：
 *   · 无 images → 原样返回，行为与改造前逐字节一致（回归风险为零）。
 *   · 有 images → 转成该 provider 的图片 content parts。
 *
 * 图片格式统一为 dataUrl：data:image/png;base64,xxxx
 *   OpenAI / Ollama / 智谱 / OpenAI-compatible → { type:'image_url', image_url:{ url:dataUrl } }
 *   Anthropic → { type:'image', source:{ type:'base64', media_type, data } }
 *
 * 【为什么不放 adapter 里各写一份】四个适配器（openai/compat/zhipu/anthropic）
 * 都要这段逻辑，复制四份必然漂移。集中一处，单测可穷举。
 */
import type { LlmMessage } from './types'

/** OpenAI / Ollama / 智谱 / 兼容端点:content → parts 数组 */
export function toOpenAiMessages(messages: LlmMessage[]): unknown[] {
  return messages.map((m) => {
    if (!m.images?.length) {
      // 无图片:保留原字段（含 toolCalls/reasoningContent/toolCallId），逐字节不变
      return m
    }
    const parts: Array<Record<string, unknown>> = []
    if (m.content) parts.push({ type: 'text', text: m.content })
    for (const img of m.images) {
      parts.push({ type: 'image_url', image_url: { url: img.dataUrl, detail: 'auto' } })
    }
    const out: Record<string, unknown> = { role: m.role, content: parts }
    if (m.toolCallId) out.tool_call_id = m.toolCallId
    if (m.toolCalls) out.tool_calls = m.toolCalls
    return out
  })
}

/** Anthropic:system 抽出来单列,图片消息转 image source block */
export function toAnthropicParts(messages: LlmMessage[]): {
  system?: string
  messages: Array<{ role: string; content: unknown }>
} {
  const systemMsg = messages.find((m) => m.role === 'system')
  const rest = messages.filter((m) => m.role !== 'system')
  const out = rest.map((m) => {
    if (!m.images?.length) return { role: m.role, content: m.content }
    const blocks: Array<Record<string, unknown>> = []
    if (m.content) blocks.push({ type: 'text', text: m.content })
    for (const img of m.images) {
      const parsed = parseDataUrl(img.dataUrl)
      if (!parsed) continue
      blocks.push({
        type: 'image',
        source: { type: 'base64', media_type: parsed.mime, data: parsed.base64 },
      })
    }
    return { role: m.role, content: blocks }
  })
  return { system: systemMsg?.content, messages: out }
}

/** data:image/png;base64,xxx → { mime, base64 };非法返回 null */
export function parseDataUrl(dataUrl: string): { mime: string; base64: string } | null {
  const m = /^data:([a-zA-Z0-9/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl.trim())
  if (!m) return null
  return { mime: m[1], base64: m[2].replace(/\s/g, '') }
}

/** 是否含图片（供 LlmClient 决定走视觉路径） */
export function hasImages(messages: LlmMessage[]): boolean {
  return messages.some((m) => (m.images?.length ?? 0) > 0)
}
