/**
 * 多模态消息序列化测试（v4.14）
 * 重点锁定：无图片时零改动（回归红线）+ 有图片时各家格式正确。
 */
import { describe, it, expect } from 'vitest'
import { toOpenAiMessages, toAnthropicParts, parseDataUrl, hasImages } from '../../electron/llm/multimodal'
import type { LlmMessage } from '../../electron/llm/types'

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='

describe('toOpenAiMessages', () => {
  it('无 images 时原样返回同一批对象（逐字段不变，零回归）', () => {
    const msgs: LlmMessage[] = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', type: 'function', function: { name: 'Bash', arguments: '{}' } }] },
      { role: 'tool', content: 'ok', toolCallId: 'c1' },
    ]
    const out = toOpenAiMessages(msgs)
    expect(out).toEqual(msgs)
    expect(out[0]).toBe(msgs[0]) // 同一引用 = 未克隆未改动
  })

  it('有 images 时转成 image_url parts，保留 text', () => {
    const msgs: LlmMessage[] = [{ role: 'user', content: '看图', images: [{ dataUrl: PNG }] }]
    const out = toOpenAiMessages(msgs) as any[]
    expect(out[0].content).toEqual([
      { type: 'text', text: '看图' },
      { type: 'image_url', image_url: { url: PNG, detail: 'auto' } },
    ])
    expect(out[0].role).toBe('user')
  })

  it('content 为空时只发图片 part（无空 text）', () => {
    const out = toOpenAiMessages([{ role: 'user', content: '', images: [{ dataUrl: PNG }] }]) as any[]
    expect(out[0].content).toHaveLength(1)
    expect(out[0].content[0].type).toBe('image_url')
  })
})

describe('toAnthropicParts', () => {
  it('无图片时 system 抽出、消息保持 string content', () => {
    const msgs: LlmMessage[] = [
      { role: 'system', content: 'S' },
      { role: 'user', content: 'U' },
    ]
    const out = toAnthropicParts(msgs)
    expect(out.system).toBe('S')
    expect(out.messages).toEqual([{ role: 'user', content: 'U' }])
  })

  it('有图片时转 image source block（base64 解码正确）', () => {
    const msgs: LlmMessage[] = [{ role: 'user', content: '看', images: [{ dataUrl: PNG }] }]
    const out = toAnthropicParts(msgs)
    const blocks = out.messages[0].content as any[]
    expect(blocks[0]).toEqual({ type: 'text', text: '看' })
    expect(blocks[1]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUg==' },
    })
  })

  it('非法 dataUrl 被跳过（不生成坏 block）', () => {
    const out = toAnthropicParts([{ role: 'user', content: 'x', images: [{ dataUrl: 'not-a-data-url' }] }])
    expect(out.messages[0].content).toEqual([{ type: 'text', text: 'x' }])
  })
})

describe('parseDataUrl / hasImages', () => {
  it('解析合法 dataUrl', () => {
    expect(parseDataUrl(PNG)).toEqual({ mime: 'image/png', base64: 'iVBORw0KGgoAAAANSUhEUg==' })
    expect(parseDataUrl('data:image/jpeg;base64,/9j/AAA=')?.mime).toBe('image/jpeg')
  })
  it('非法输入返回 null', () => {
    expect(parseDataUrl('')).toBeNull()
    expect(parseDataUrl('http://x/a.png')).toBeNull()
    expect(parseDataUrl('data:image/png,plaintext')).toBeNull()
  })
  it('hasImages 只看存在性', () => {
    expect(hasImages([{ role: 'user', content: 'x' }])).toBe(false)
    expect(hasImages([{ role: 'user', content: '', images: [{ dataUrl: PNG }] }])).toBe(true)
  })
})
