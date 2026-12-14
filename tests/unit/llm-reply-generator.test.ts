/**
 * IM 真连通 · LlmReplyGenerator 单测
 *
 * 验证生产回复生成器确实调用 LlmClient（不是 stub / echo），
 * 且能把「设置 → 模型管理」里已启用的 provider 解析成 inline config。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { chatSpy, getEnabledProviders, getLastProvider, getLastModel, getActive } = vi.hoisted(() => ({
  chatSpy: vi.fn(),
  getEnabledProviders: vi.fn(() => [] as any[]),
  getLastProvider: vi.fn(() => null as string | null),
  getLastModel: vi.fn(() => null as string | null),
  getActive: vi.fn(() => undefined as any),
}))

vi.mock('../../electron/llm/LlmClient', () => ({
  LlmClient: { getInstance: () => ({ chat: chatSpy }) },
}))
vi.mock('../../electron/llm/LlmConfigStore', () => ({
  LlmConfigStore: { getInstance: () => ({ getActive }) },
}))
vi.mock('../../electron/chat/ChatConfig', () => ({
  ChatConfig: { getInstance: () => ({ getLastProvider, getLastModel }) },
}))
vi.mock('../../electron/models/ModelManager', () => ({
  ModelManager: {
    getInstance: () => ({ getEnabledProviders, getProvider: () => undefined }),
  },
}))

import { createLlmReplyGenerator, NoModelConfiguredError } from '../../electron/channel/LlmReplyGenerator'
import type { ReplyContext } from '../../electron/channel/InboundBridge'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import * as os from 'node:os'
import * as nodePath from 'node:path'

const ctx: ReplyContext = {
  channelId: 'im-telegram',
  channelKind: 'im-telegram',
  to: 'chat-1',
  from: 'user-1',
  cleanContent: '帮我总结今天的工作',
}

beforeEach(() => {
  vi.clearAllMocks()
  getEnabledProviders.mockReturnValue([])
  getLastProvider.mockReturnValue(null)
  getLastModel.mockReturnValue(null)
  getActive.mockReturnValue(undefined)
  chatSpy.mockResolvedValue({ ok: true, provider: 'openai-compatible', model: 'qwen3.5:9b', content: '  已完成总结  ', durationMs: 12 })
})

describe('LG-1: provider 解析', () => {
  it('无任何可用模型 → 抛 NoModelConfiguredError（不编造回复）', async () => {
    await expect(createLlmReplyGenerator()(ctx)).rejects.toBeInstanceOf(NoModelConfiguredError)
    expect(chatSpy).not.toHaveBeenCalled()
  })

  it('用户在模型管理里配了 enabled provider（聊天没手选）→ 仍能真调 LLM', async () => {
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: '本地 Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', apiKey: '',
      models: [{ id: 'qwen3.5:9b', name: 'qwen3.5:9b', provider: 'p1', capabilities: ['chat'] }],
    }])

    const reply = await createLlmReplyGenerator()(ctx)

    expect(reply).toBe('已完成总结')
    expect(chatSpy).toHaveBeenCalledOnce()
    const req = chatSpy.mock.calls[0][0]
    expect(req.model).toBe('qwen3.5:9b')
    expect(req.config).toMatchObject({
      provider: 'openai-compatible',
      apiBaseUrl: 'http://localhost:11434/v1',
    })
    expect(req.messages[0].role).toBe('system')
    expect(req.messages[1]).toMatchObject({ role: 'user', content: '帮我总结今天的工作' })
  })

  it('ChatConfig 上次选中 provider 优先于自动挑选', async () => {
    getLastProvider.mockReturnValue('p1')
    getLastModel.mockReturnValue('custom-model')
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: 'Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', models: [],
    }])
    // getProvider 在 mock 里恒 undefined → 回退到 LlmConfigStore.getActive
    getActive.mockReturnValue({ provider: 'openai-compatible', apiKey: 'k', enabled: true, defaultModel: 'fallback-model', updatedAt: 0 })

    await createLlmReplyGenerator()(ctx)
    expect(chatSpy.mock.calls[0][0].model).toBe('custom-model')
  })
})

describe('LG-2: 失败处理', () => {
  beforeEach(() => {
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: 'Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', models: [], defaultModel: 'qwen3.5:9b',
    }])
  })

  it('LLM 返回 ok:false → 抛带原因的错误', async () => {
    chatSpy.mockResolvedValue({ ok: false, provider: 'openai-compatible', model: 'm', content: '', durationMs: 1, error: 'connection refused' })
    await expect(createLlmReplyGenerator()(ctx)).rejects.toThrow(/connection refused/)
  })

  it('LLM 返回空内容 → 抛错，不回空消息', async () => {
    chatSpy.mockResolvedValue({ ok: true, provider: 'openai-compatible', model: 'm', content: '', durationMs: 1 })
    await expect(createLlmReplyGenerator()(ctx)).rejects.toThrow(/未返回任何内容/)
  })
})

describe('LG-3: 时间信封(inc-230)', () => {
  beforeEach(() => {
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: 'Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', models: [], defaultModel: 'qwen3.5:9b',
    }])
  })

  it('ctx.envelope 存在 → 用户消息以 信封 + 空格 + 正文 开头, 系统提示声明信封语义', async () => {
    const envelope = '[Telegram user-1 周六 2026-12-12 06:20:31 UTC+8]'
    await createLlmReplyGenerator()({ ...ctx, envelope })
    const req = chatSpy.mock.calls[0][0]
    expect(req.messages[1]).toMatchObject({ role: 'user', content: envelope + ' 帮我总结今天的工作' })
    expect(req.messages[0].content).toContain('时间信封')
  })

  it('ctx.envelope 缺位 → 用户消息保持原样(向后兼容)', async () => {
    await createLlmReplyGenerator()(ctx)
    const req = chatSpy.mock.calls[0][0]
    expect(req.messages[1]).toMatchObject({ role: 'user', content: '帮我总结今天的工作' })
  })
})

describe('LG-4: 群聊待处理历史上下文(inc-278)', () => {
  beforeEach(() => {
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: 'Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', models: [], defaultModel: 'qwen3.5:9b',
    }])
  })

  it('ctx.historyContext 存在 → 用户消息即 historyContext(当前消息已含于上下文)', async () => {
    const historyContext = '[Chat messages since your last reply - for context]' + String.fromCharCode(10) + 'user-1: first entry' + String.fromCharCode(10) + String.fromCharCode(10) + '[Current message - respond to this]' + String.fromCharCode(10) + '帮我总结今天的工作'
    await createLlmReplyGenerator()({ ...ctx, historyContext })
    const req = chatSpy.mock.calls[0][0]
    expect(req.messages[1]).toMatchObject({ role: 'user', content: historyContext })
    expect(req.messages[0].content).toContain('Chat messages since your last reply')
  })

  it('historyContext 优先于 envelope(当前消息已含于上下文, 不双重拼接)', async () => {
    const envelope = '[Telegram user-1 周六 2026-12-12 06:20:31 UTC+8]'
    const historyContext = '[Chat messages since your last reply - for context]' + String.fromCharCode(10) + 'user-1: first entry' + String.fromCharCode(10) + String.fromCharCode(10) + '[Current message - respond to this]' + String.fromCharCode(10) + envelope + ' 帮我总结今天的工作'
    await createLlmReplyGenerator()({ ...ctx, envelope, historyContext })
    const req = chatSpy.mock.calls[0][0]
    expect(req.messages[1]).toMatchObject({ role: 'user', content: historyContext })
  })
})

describe('LG-5: 回复指令标签提示(inc-286)', () => {
  beforeEach(() => {
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: 'Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', models: [], defaultModel: 'qwen3.5:9b',
    }])
  })

  it('系统提示声明指令标签语义(投递元数据/投递前剥离/通道治理)', async () => {
    await createLlmReplyGenerator()(ctx)
    const sys = chatSpy.mock.calls[0][0].messages[0].content
    expect(sys).toContain('[[reply_to_current]]')
    expect(sys).toContain('[[reply_to:')
    expect(sys).toContain('投递前自动剥离')
    expect(sys).toContain('replyToMode off')
  })
})

describe('LG-6: 入站媒体理解面(inc-324)', () => {
  beforeEach(() => {
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: 'Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', models: [], defaultModel: 'qwen3.5:9b',
    }])
  })

  it('media 事实 → 用户内容并入事实行; root 缺位 → 不附图片', async () => {
    await createLlmReplyGenerator()({ ...ctx, media: [{ kind: 'image', fileName: 'a.png' }] })
    const req = chatSpy.mock.calls[0][0]
    expect(req.messages[1]).toMatchObject({
      role: 'user',
      content: '帮我总结今天的工作 [入站媒体] 图片 a.png(待下载)',
    })
    expect(req.messages[1].images).toBeUndefined()
  })

  it('纯媒体消息(cleanContent 空) → 用户内容即事实行', async () => {
    await createLlmReplyGenerator()({ ...ctx, cleanContent: '', media: [{ kind: 'audio', key: 'aud_1' }] })
    const req = chatSpy.mock.calls[0][0]
    expect(req.messages[1]).toMatchObject({
      role: 'user',
      content: '[入站媒体] 语音 aud_1(待下载)',
    })
  })

  it('caption + 真实图片(root 就位) → images dataUrl 送达(视觉路径)', async () => {
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc324-'))
    try {
      const file = nodePath.join(root, 'a.png')
      await writeFile(file, Buffer.from('fake-png'))
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '看这张图',
        media: [{ kind: 'image', fileName: 'a.png', path: file }],
      })
      const req = chatSpy.mock.calls[0][0]
      expect(req.messages[1].content).toBe('看这张图 [入站媒体] 图片 a.png(已下载)')
      expect(req.messages[1].images).toHaveLength(1)
      expect(req.messages[1].images[0].dataUrl.startsWith('data:image/png;base64,')).toBe(true)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('系统提示声明媒体事实行与图片语义', async () => {
    await createLlmReplyGenerator()(ctx)
    const sys = chatSpy.mock.calls[0][0].messages[0].content
    expect(sys).toContain('[入站媒体]')
    expect(sys).toContain('不编造图片内容')
  })
})
