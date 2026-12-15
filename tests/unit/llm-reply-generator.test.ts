/**
 * IM 真连通 · LlmReplyGenerator 单测
 *
 * 验证生产回复生成器确实调用 LlmClient（不是 stub / echo），
 * 且能把「设置 → 模型管理」里已启用的 provider 解析成 inline config。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { chatSpy, visionSpy, transcribeSpy, cliSpy, getEnabledProviders, getLastProvider, getLastModel, getActive, getVisionSettingsSpy, hasVisionConfigSpy, getAudioSettingsSpy, hasAudioConfigSpy, hasAudioCliConfigSpy, getAudioCliEntrySpy, getAudioCliWavRequiredSpy, getSubtitleTranslateTargetSpy } = vi.hoisted(() => ({
  chatSpy: vi.fn(),
  visionSpy: vi.fn(),
  transcribeSpy: vi.fn(),
  cliSpy: vi.fn(),
  getEnabledProviders: vi.fn(() => [] as any[]),
  getLastProvider: vi.fn(() => null as string | null),
  getLastModel: vi.fn(() => null as string | null),
  getActive: vi.fn(() => undefined as any),
  getVisionSettingsSpy: vi.fn(() => ({ provider: '', model: '' })),
  hasVisionConfigSpy: vi.fn(() => false),
  getAudioSettingsSpy: vi.fn(() => ({ provider: '', model: '' })),
  hasAudioConfigSpy: vi.fn(() => false),
  hasAudioCliConfigSpy: vi.fn(() => false),
  getAudioCliEntrySpy: vi.fn(() => null as { command: string; args: string[] } | null),
  getAudioCliWavRequiredSpy: vi.fn(() => false),
  getSubtitleTranslateTargetSpy: vi.fn(() => ''),
}))

vi.mock('../../electron/llm/LlmClient', () => ({
  LlmClient: { getInstance: () => ({ chat: chatSpy, visionComplete: visionSpy, transcribeAudio: transcribeSpy }) },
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

vi.mock('../../electron/llm/visionSettings', () => ({
  getVisionSettings: getVisionSettingsSpy,
  hasVisionConfig: hasVisionConfigSpy,
}))
vi.mock('../../electron/llm/audioSettings', async (importOriginal) => {
  // [inc-396] resolveVadParams 保留真实纯函数(预设档解析进接线测试), 仅 spy 两个读取函数
  const actual = await importOriginal<typeof import('../../electron/llm/audioSettings')>()
  return { ...actual, getAudioSettings: getAudioSettingsSpy, hasAudioConfig: hasAudioConfigSpy }
})
vi.mock('../../electron/llm/audioCliSettings', () => ({
  getAudioCliEntry: getAudioCliEntrySpy,
  hasAudioCliConfig: hasAudioCliConfigSpy,
  getAudioCliWavRequired: getAudioCliWavRequiredSpy,
}))
vi.mock('../../electron/llm/subtitleTranslateSettings', async (importOriginal) => {
  // [inc-400] 仅 spy 读取函数; 常量导出保留真实值(SubtitleTranslation 模块依赖)
  const actual = await importOriginal<typeof import('../../electron/llm/subtitleTranslateSettings')>()
  return { ...actual, getSubtitleTranslateTarget: getSubtitleTranslateTargetSpy }
})
vi.mock('../../electron/llm/AudioCliTranscription', () => ({
  transcribeWithCli: cliSpy,
  AUDIO_CLI_TIMEOUT_MS: 60000,
  AUDIO_TRANSCRIPTION_MAX_DURATION_SECONDS: 1200,
}))

import { createLlmReplyGenerator, NoModelConfiguredError } from '../../electron/channel/LlmReplyGenerator'
import type { ReplyContext } from '../../electron/channel/InboundBridge'
import type { InboundMediaInfo } from '../../electron/contracts/types'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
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
  hasVisionConfigSpy.mockReturnValue(false)
  getVisionSettingsSpy.mockReturnValue({ provider: '', model: '' })
  visionSpy.mockResolvedValue({ ok: true, content: '视觉描述占位', durationMs: 5 })
  hasAudioConfigSpy.mockReturnValue(false)
  getAudioSettingsSpy.mockReturnValue({ provider: '', model: '' })
  transcribeSpy.mockResolvedValue({ ok: true, content: '转写占位', durationMs: 5 })
  hasAudioCliConfigSpy.mockReturnValue(false)
  getAudioCliEntrySpy.mockReturnValue(null)
  cliSpy.mockResolvedValue({ ok: true, content: 'CLI 转写占位', durationMs: 5 })
  getAudioCliWavRequiredSpy.mockReturnValue(false)
  getSubtitleTranslateTargetSpy.mockReturnValue('')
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

describe('LG-7: 理解卸载面(inc-342)', () => {
  beforeEach(() => {
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: 'Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', models: [], defaultModel: 'qwen3.5:9b',
    }])
  })

  const writeThreeImages = async (root: string) => {
    for (const name of ['a.png', 'b.png', 'c.png']) {
      await writeFile(nodePath.join(root, name), Buffer.from('fake-png-' + name))
    }
  }

  const threeImageMedia = (root: string): InboundMediaInfo[] => [
    { kind: 'image', fileName: 'a.png', path: nodePath.join(root, 'a.png') },
    { kind: 'image', fileName: 'b.png', path: nodePath.join(root, 'b.png') },
    { kind: 'image', fileName: 'c.png', path: nodePath.join(root, 'c.png') },
  ]

  it('超内联上限图片 → 视觉卸载描述并入理解行; 内联原图直达主模型', async () => {
    hasVisionConfigSpy.mockReturnValue(true)
    visionSpy.mockResolvedValue({ ok: true, content: '桌上的红苹果', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc342-'))
    try {
      await writeThreeImages(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '看这三张图',
        media: threeImageMedia(root),
      })
      const req = chatSpy.mock.calls[0][0]
      expect(req.messages[1].content).toContain('[入站媒体]')
      expect(req.messages[1].content).toContain('[入站媒体理解] 图片 c.png: 桌上的红苹果')
      expect(req.messages[1].images).toHaveLength(2)
      expect(visionSpy).toHaveBeenCalledTimes(1)
      expect(visionSpy.mock.calls[0][1]).toHaveLength(1)
      expect(visionSpy.mock.calls[0][1][0].dataUrl.startsWith('data:image/png;base64,')).toBe(true)
      expect(visionSpy.mock.calls[0][2].maxTokens).toBe(512)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('视觉模型未显式配置 → 不卸载不生成理解行(文本模型不幻觉)', async () => {
    hasVisionConfigSpy.mockReturnValue(false)
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc342-'))
    try {
      await writeThreeImages(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '看这三张图',
        media: threeImageMedia(root),
      })
      const req = chatSpy.mock.calls[0][0]
      expect(visionSpy).not.toHaveBeenCalled()
      expect(req.messages[1].content).not.toContain('[入站媒体理解]')
      expect(req.messages[1].content).toContain('[入站媒体]')
      expect(req.messages[1].images).toHaveLength(2)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('卸载描述失败 → 诚实跳过, 主回复不受影响', async () => {
    hasVisionConfigSpy.mockReturnValue(true)
    visionSpy.mockResolvedValue({ ok: false, provider: 'openai-compatible', model: 'vision-m', content: '', durationMs: 1, error: 'vision endpoint down' })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc342-'))
    try {
      await writeThreeImages(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '看这三张图',
        media: threeImageMedia(root),
      })
      const req = chatSpy.mock.calls[0][0]
      expect(chatSpy).toHaveBeenCalledOnce()
      expect(req.messages[1].content).not.toContain('[入站媒体理解]')
      expect(req.messages[1].content).toContain('看这三张图')
      expect(req.messages[1].content).toContain('图片 c.png(已下载)')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('系统提示声明卸载理解行语义(非原图直读, 不得冒充)', async () => {
    await createLlmReplyGenerator()(ctx)
    const sys = chatSpy.mock.calls[0][0].messages[0].content
    expect(sys).toContain('[入站媒体理解]')
    expect(sys).toContain('不得冒充对原图的直接观察')
  })
})

describe('LG-8: 入站语音转写面(inc-343)', () => {
  beforeEach(() => {
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: 'Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', models: [], defaultModel: 'qwen3.5:9b',
    }])
  })

  const writeVoice = async (root: string) => {
    await writeFile(nodePath.join(root, 'a.opus'), Buffer.alloc(2048, 65))
  }

  const voiceMedia = (root: string): InboundMediaInfo[] => [
    { kind: 'audio', fileName: 'a.opus', path: nodePath.join(root, 'a.opus') },
  ]

  it('已配置转写模型 → 转写文本并入理解行(provider/model 显式透传)', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai', model: 'gpt-4o-mini-transcribe' })
    transcribeSpy.mockResolvedValue({ ok: true, content: '今天下午三点开会', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc343-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      const req = chatSpy.mock.calls[0][0]
      expect(req.messages[1].content).toContain('[入站语音理解] 语音 a.opus: 今天下午三点开会')
      expect(transcribeSpy).toHaveBeenCalledTimes(1)
      const tArgs = transcribeSpy.mock.calls[0][0]
      expect(tArgs.fileName).toBe('a.opus')
      expect(tArgs.mime).toBe('audio/ogg')
      expect(Object.prototype.toString.call(tArgs.bytes)).toBe('[object Uint8Array]')
      expect(tArgs.provider).toBe('openai')
      expect(tArgs.model).toBe('gpt-4o-mini-transcribe')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('转写模型未显式配置 → 不转写不生成理解行(事实行兜底)', async () => {
    hasAudioConfigSpy.mockReturnValue(false)
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc343-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      const req = chatSpy.mock.calls[0][0]
      expect(transcribeSpy).not.toHaveBeenCalled()
      expect(req.messages[1].content).not.toContain('[入站语音理解]')
      expect(req.messages[1].content).toContain('[入站媒体] 语音 a.opus(已下载)')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('转写失败 → 诚实跳过, 主回复不受影响', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    transcribeSpy.mockResolvedValue({ ok: false, provider: 'openai', model: 'whisper-1', content: '', durationMs: 1, error: 'transcription down' })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc343-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      const req = chatSpy.mock.calls[0][0]
      expect(chatSpy).toHaveBeenCalledOnce()
      expect(req.messages[1].content).not.toContain('[入站语音理解]')
      expect(req.messages[1].content).toContain('听一下这条语音')
      expect(req.messages[1].content).toContain('语音 a.opus(已下载)')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('系统提示声明转写理解行语义(非人工听录, 不得编造)', async () => {
    await createLlmReplyGenerator()(ctx)
    const sys = chatSpy.mock.calls[0][0].messages[0].content
    expect(sys).toContain('[入站语音理解]')
    expect(sys).toContain('不得编造语音内容')
  })
})

describe('LG-9: 本地 CLI 转写回退面(inc-344)', () => {
  beforeEach(() => {
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: 'Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', models: [], defaultModel: 'qwen3.5:9b',
    }])
  })

  const writeVoice = async (root: string) => {
    await writeFile(nodePath.join(root, 'a.opus'), Buffer.alloc(2048, 65))
  }

  const voiceMedia = (root: string): InboundMediaInfo[] => [
    { kind: 'audio', fileName: 'a.opus', path: nodePath.join(root, 'a.opus') },
  ]

  const cliEntry = { command: 'whisper-cli', args: ['-m', 'models/ggml-base.bin', '-f', '{{AudioPath}}', '-otxt', '-of', '{{OutputBase}}'] }

  it('provider 未配置 + CLI 已配置 → 走 CLI 转写, 文本并入理解行', async () => {
    hasAudioConfigSpy.mockReturnValue(false)
    hasAudioCliConfigSpy.mockReturnValue(true)
    getAudioCliEntrySpy.mockReturnValue(cliEntry)
    cliSpy.mockResolvedValue({ ok: true, content: '今天下午三点开会', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc344-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      const req = chatSpy.mock.calls[0][0]
      expect(req.messages[1].content).toContain('[入站语音理解] 语音 a.opus: 今天下午三点开会')
      expect(transcribeSpy).not.toHaveBeenCalled()
      expect(cliSpy).toHaveBeenCalledTimes(1)
      expect(cliSpy.mock.calls[0][0].command).toBe('whisper-cli')
      expect(cliSpy.mock.calls[0][1].fileName).toBe('a.opus')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('wavRequired on → 归一开关与时长上限随 opts 透传', async () => {
    hasAudioConfigSpy.mockReturnValue(false)
    hasAudioCliConfigSpy.mockReturnValue(true)
    getAudioCliEntrySpy.mockReturnValue(cliEntry)
    getAudioCliWavRequiredSpy.mockReturnValue(true)
    cliSpy.mockResolvedValue({ ok: true, content: '归一转写文本', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc345-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      expect(cliSpy).toHaveBeenCalledTimes(1)
      const opts = cliSpy.mock.calls[0][2]
      expect(opts.wavRequired).toBe(true)
      expect(opts.maxDurationSeconds).toBe(1200)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('segmentMode 透传(inc-394): 旋钮 vad -> CLI opts.segmentMode vad', async () => {
    hasAudioConfigSpy.mockReturnValue(false)
    hasAudioCliConfigSpy.mockReturnValue(true)
    getAudioCliEntrySpy.mockReturnValue(cliEntry)
    getAudioSettingsSpy.mockReturnValue({ providerSegmentMode: 'vad' })
    cliSpy.mockResolvedValue({ ok: true, content: 'CLI VAD 转写', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc394a-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      expect(cliSpy).toHaveBeenCalledTimes(1)
      expect(cliSpy.mock.calls[0][2].segmentMode).toBe('vad')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('provider 已配置但转写失败 + CLI 已配置 → 级联 CLI 成功', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai', model: 'gpt-4o-mini-transcribe' })
    transcribeSpy.mockResolvedValue({ ok: false, provider: 'openai', model: 'gpt-4o-mini-transcribe', content: '', durationMs: 1, error: 'transcription down' })
    hasAudioCliConfigSpy.mockReturnValue(true)
    getAudioCliEntrySpy.mockReturnValue(cliEntry)
    cliSpy.mockResolvedValue({ ok: true, content: 'CLI 回退转写文本', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc344-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      const req = chatSpy.mock.calls[0][0]
      expect(req.messages[1].content).toContain('[入站语音理解] 语音 a.opus: CLI 回退转写文本')
      expect(transcribeSpy).toHaveBeenCalledTimes(1)
      expect(cliSpy).toHaveBeenCalledTimes(1)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('provider 与 CLI 均失败 → 诚实跳过, 主回复不受影响', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    transcribeSpy.mockResolvedValue({ ok: false, provider: 'openai', model: 'whisper-1', content: '', durationMs: 1, error: 'transcription down' })
    hasAudioCliConfigSpy.mockReturnValue(true)
    getAudioCliEntrySpy.mockReturnValue(cliEntry)
    cliSpy.mockResolvedValue({ ok: false, content: '', durationMs: 1, error: 'cli down' })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc344-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      const req = chatSpy.mock.calls[0][0]
      expect(chatSpy).toHaveBeenCalledOnce()
      expect(req.messages[1].content).not.toContain('[入站语音理解]')
      expect(req.messages[1].content).toContain('听一下这条语音')
      expect(req.messages[1].content).toContain('语音 a.opus(已下载)')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('CLI 未配置且 provider 未配置 → 不转写', async () => {
    hasAudioConfigSpy.mockReturnValue(false)
    hasAudioCliConfigSpy.mockReturnValue(false)
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc344-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      const req = chatSpy.mock.calls[0][0]
      expect(cliSpy).not.toHaveBeenCalled()
      expect(transcribeSpy).not.toHaveBeenCalled()
      expect(req.messages[1].content).not.toContain('[入站语音理解]')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('LG-10: 转写限制可配置面(inc-382)', () => {
  beforeEach(() => {
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: 'Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', models: [], defaultModel: 'qwen3.5:9b',
    }])
  })

  const writeVoice = async (root: string) => {
    await writeFile(nodePath.join(root, 'a.opus'), Buffer.alloc(2048, 65))
  }

  const voiceMedia = (root: string): InboundMediaInfo[] => [
    { kind: 'audio', fileName: 'a.opus', path: nodePath.join(root, 'a.opus') },
  ]

  it('配置限制 → provider 面收到解析后上限(时长 60s / 大小 10MB)', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai', model: 'whisper-1', maxDurationSeconds: 60, maxBytesMb: 10 })
    transcribeSpy.mockResolvedValue({ ok: true, content: '转写占位', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc382-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      const tArgs = transcribeSpy.mock.calls[0][0]
      expect(tArgs.maxDurationSeconds).toBe(60)
      expect(tArgs.maxBytes).toBe(10 * 1024 * 1024)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('provider 失败 → CLI 回退收到同一时长上限', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    hasAudioCliConfigSpy.mockReturnValue(true)
    getAudioCliEntrySpy.mockReturnValue({ command: 'whisper-cli', args: [] })
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai', model: 'whisper-1', maxDurationSeconds: 60 })
    transcribeSpy.mockResolvedValue({ ok: false, provider: 'openai', model: 'whisper-1', content: '', durationMs: 1, error: 'provider down' })
    cliSpy.mockResolvedValue({ ok: true, content: 'CLI 转写', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc382-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      expect(cliSpy).toHaveBeenCalledTimes(1)
      expect(cliSpy.mock.calls[0][2].maxDurationSeconds).toBe(60)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('配置字数上限 → 转写文本截断(maxChars 50)', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai', model: 'whisper-1', maxChars: 50 })
    transcribeSpy.mockResolvedValue({ ok: true, content: 'x'.repeat(200), durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc382-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      const content = chatSpy.mock.calls[0][0].messages[1].content
      expect(content).toContain('[入站语音理解] 语音 a.opus: ' + 'x'.repeat(50))
      expect(content).not.toContain('x'.repeat(51))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('未配置限制 → 默认常量(时长 1200 mock / 大小 25MB 真实常量)', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai', model: 'whisper-1' })
    transcribeSpy.mockResolvedValue({ ok: true, content: '转写占位', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc382-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      const tArgs = transcribeSpy.mock.calls[0][0]
      expect(tArgs.maxDurationSeconds).toBe(1200)
      expect(tArgs.maxBytes).toBe(25 * 1024 * 1024)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('LG-11: provider 面预归一透传(inc-383)', () => {
  beforeEach(() => {
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: 'Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', models: [], defaultModel: 'qwen3.5:9b',
    }])
  })

  const writeVoice = async (root: string) => {
    await writeFile(nodePath.join(root, 'a.opus'), Buffer.alloc(2048, 65))
  }

  const voiceMedia = (root: string): InboundMediaInfo[] => [
    { kind: 'audio', fileName: 'a.opus', path: nodePath.join(root, 'a.opus') },
  ]

  it('配置 providerNormalizeFormat → transcribeAudio 收到归一格式', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai', model: 'whisper-1', providerNormalizeFormat: 'wav' })
    transcribeSpy.mockResolvedValue({ ok: true, content: '转写占位', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc383-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      const tArgs = transcribeSpy.mock.calls[0][0]
      expect(tArgs.normalizeFormat).toBe('wav')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('未配置 → normalizeFormat undefined(原样直传, 零回归)', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai', model: 'whisper-1' })
    transcribeSpy.mockResolvedValue({ ok: true, content: '转写占位', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc383-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      const tArgs = transcribeSpy.mock.calls[0][0]
      expect(tArgs.normalizeFormat).toBeUndefined()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('LG-12: 失败披露面(inc-385)', () => {
  beforeEach(() => {
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: 'Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', models: [], defaultModel: 'qwen3.5:9b',
    }])
  })

  const writeVoice = async (root: string) => {
    await writeFile(nodePath.join(root, 'a.opus'), Buffer.alloc(2048, 65))
  }

  const voiceMedia = (root: string): InboundMediaInfo[] => [
    { kind: 'audio', fileName: 'a.opus', path: nodePath.join(root, 'a.opus') },
  ]

  it('provider 转写失败 → 失败告知行进用户内容(原因与建议如实转述)', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai', model: 'whisper-1' })
    transcribeSpy.mockResolvedValue({ ok: false, provider: 'openai', model: 'whisper-1', content: '', durationMs: 1, error: 'transcription HTTP 400: unsupported media type (try audio pre-normalization)' })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc385-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      const req = chatSpy.mock.calls[0][0]
      expect(chatSpy).toHaveBeenCalledOnce()
      expect(req.messages[1].content).toContain(
        '[入站语音失败提示] 语音 a.opus: 转写失败: transcription HTTP 400: unsupported media type (try audio pre-normalization)',
      )
      expect(req.messages[1].content).not.toContain('[入站语音理解]')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('转写成功 → 无失败告知行(零回归)', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai', model: 'whisper-1' })
    transcribeSpy.mockResolvedValue({ ok: true, content: '转写占位', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc385b-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      const req = chatSpy.mock.calls[0][0]
      expect(req.messages[1].content).not.toContain('[入站语音失败提示]')
      expect(req.messages[1].content).toContain('[入站语音理解]')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('CLI 转写失败 → 失败告知行亦收集(CLI 面同纪律)', async () => {
    hasAudioConfigSpy.mockReturnValue(false)
    hasAudioCliConfigSpy.mockReturnValue(true)
    getAudioCliEntrySpy.mockReturnValue({ command: 'whisper-cli', args: ['-m', 'models/ggml-base.bin', '-f', '{{AudioPath}}', '-otxt', '-of', '{{OutputBase}}'] })
    cliSpy.mockResolvedValue({ ok: false, content: '', durationMs: 1, error: 'cli transcription failed: exit 1' })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc385c-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      const req = chatSpy.mock.calls[0][0]
      expect(req.messages[1].content).toContain('[入站语音失败提示] 语音 a.opus: 转写失败: cli transcription failed: exit 1')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('系统提示声明失败告知行语义(如实转述原因, 不得假装已收到语音)', async () => {
    await createLlmReplyGenerator()(ctx)
    const sys = chatSpy.mock.calls[0][0].messages[0].content
    expect(sys).toContain('[入站语音失败提示]')
    expect(sys).toContain('不得假装已收到并理解语音')
  })
})

describe('LG-13: 分块上传旋钮透传(inc-386)', () => {
  beforeEach(() => {
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: 'Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', models: [], defaultModel: 'qwen3.5:9b',
    }])
  })

  const writeVoice = async (root: string) => {
    await writeFile(nodePath.join(root, 'a.opus'), Buffer.alloc(2048, 65))
  }

  const voiceMedia = (root: string): InboundMediaInfo[] => [
    { kind: 'audio', fileName: 'a.opus', path: nodePath.join(root, 'a.opus') },
  ]

  it('旋钮未配置 → chunkedUpload true(缺省启用)', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai', model: 'whisper-1' })
    transcribeSpy.mockResolvedValue({ ok: true, content: '转写占位', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc386a-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      const tArgs = transcribeSpy.mock.calls[0][0]
      expect(tArgs.chunkedUpload).toBe(true)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("旋钮 off → chunkedUpload false(旧拒绝行为)", async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai', model: 'whisper-1', providerChunkedUpload: false })
    transcribeSpy.mockResolvedValue({ ok: true, content: '转写占位', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc386b-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      const tArgs = transcribeSpy.mock.calls[0][0]
      expect(tArgs.chunkedUpload).toBe(false)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('分块面候选超时常量钉死 300_000', async () => {
    const mod = await import('../../electron/channel/InboundAudioOffload')
    expect(mod.INBOUND_AUDIO_OFFLOAD_CHUNKED_TIMEOUT_MS).toBe(300_000)
  })
})

describe('LG-14: VAD 分段模式透传(inc-387)', () => {
  beforeEach(() => {
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: 'Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', models: [], defaultModel: 'qwen3.5:9b',
    }])
  })

  const writeVoice = async (root: string) => {
    await writeFile(nodePath.join(root, 'a.opus'), Buffer.alloc(2048, 65))
  }

  const voiceMedia = (root: string): InboundMediaInfo[] => [
    { kind: 'audio', fileName: 'a.opus', path: nodePath.join(root, 'a.opus') },
  ]

  it('旋钮缺省形态 vad → segmentMode vad', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai', model: 'whisper-1', providerSegmentMode: 'vad' })
    transcribeSpy.mockResolvedValue({ ok: true, content: '转写占位', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc387a-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      expect(transcribeSpy.mock.calls[0][0].segmentMode).toBe('vad')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('旋钮 time → segmentMode time', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai', model: 'whisper-1', providerSegmentMode: 'time' })
    transcribeSpy.mockResolvedValue({ ok: true, content: '转写占位', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc387b-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      expect(transcribeSpy.mock.calls[0][0].segmentMode).toBe('time')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('LG-19: VAD 灵敏度参数透传(inc-395)', () => {
  beforeEach(() => {
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: 'Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', models: [], defaultModel: 'qwen3.5:9b',
    }])
  })

  const writeVoice = async (root: string) => {
    await writeFile(nodePath.join(root, 'a.opus'), Buffer.alloc(2048, 65))
  }

  const voiceMedia = (root: string): InboundMediaInfo[] => [
    { kind: 'audio', fileName: 'a.opus', path: nodePath.join(root, 'a.opus') },
  ]

  const cliEntry = { command: 'whisper-cli', args: ['-m', 'models/ggml-base.bin', '-f', '{{AudioPath}}', '-otxt', '-of', '{{OutputBase}}'] }

  it('provider 面: vadNoiseDb/vadMinSilenceSeconds → transcribeAudio params', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai', model: 'whisper-1', vadNoiseDb: -50, vadMinSilenceSeconds: 0.5 })
    transcribeSpy.mockResolvedValue({ ok: true, content: '转写占位', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc395a-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      expect(transcribeSpy).toHaveBeenCalledTimes(1)
      expect(transcribeSpy.mock.calls[0][0].vadNoiseDb).toBe(-50)
      expect(transcribeSpy.mock.calls[0][0].vadMinSilenceSeconds).toBe(0.5)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('CLI 面: vadNoiseDb/vadMinSilenceSeconds → CLI opts', async () => {
    hasAudioConfigSpy.mockReturnValue(false)
    hasAudioCliConfigSpy.mockReturnValue(true)
    getAudioCliEntrySpy.mockReturnValue(cliEntry)
    getAudioSettingsSpy.mockReturnValue({ vadNoiseDb: -20, vadMinSilenceSeconds: 1 })
    cliSpy.mockResolvedValue({ ok: true, content: 'CLI 转写', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc395b-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      expect(cliSpy).toHaveBeenCalledTimes(1)
      expect(cliSpy.mock.calls[0][2].vadNoiseDb).toBe(-20)
      expect(cliSpy.mock.calls[0][2].vadMinSilenceSeconds).toBe(1)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('LG-20: VAD 预设档与 CLI 专用旋钮(inc-396)', () => {
  beforeEach(() => {
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: 'Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', models: [], defaultModel: 'qwen3.5:9b',
    }])
  })

  const writeVoice = async (root: string) => {
    await writeFile(nodePath.join(root, 'a.opus'), Buffer.alloc(2048, 65))
  }

  const voiceMedia = (root: string): InboundMediaInfo[] => [
    { kind: 'audio', fileName: 'a.opus', path: nodePath.join(root, 'a.opus') },
  ]

  const cliEntry = { command: 'whisper-cli', args: ['-m', 'models/ggml-base.bin', '-f', '{{AudioPath}}', '-otxt', '-of', '{{OutputBase}}'] }

  it('provider 面: 预设档 clean 无显式旋钮 → -50dB / 0.3s', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai', model: 'whisper-1', vadPreset: 'clean' })
    transcribeSpy.mockResolvedValue({ ok: true, content: '转写占位', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc396a-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      expect(transcribeSpy.mock.calls[0][0].vadNoiseDb).toBe(-50)
      expect(transcribeSpy.mock.calls[0][0].vadMinSilenceSeconds).toBe(0.3)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('provider 面: 预设 noisy + 显式 vadNoiseDb → 显式优先, 预设补齐 minSilence', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai', model: 'whisper-1', vadPreset: 'noisy', vadNoiseDb: -60 })
    transcribeSpy.mockResolvedValue({ ok: true, content: '转写占位', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc396b-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      expect(transcribeSpy.mock.calls[0][0].vadNoiseDb).toBe(-60)
      expect(transcribeSpy.mock.calls[0][0].vadMinSilenceSeconds).toBe(0.5)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('CLI 面: entry.vadSegmentMode time 覆盖共享 providerSegmentMode vad', async () => {
    hasAudioConfigSpy.mockReturnValue(false)
    hasAudioCliConfigSpy.mockReturnValue(true)
    getAudioCliEntrySpy.mockReturnValue({ ...cliEntry, vadSegmentMode: 'time' })
    getAudioSettingsSpy.mockReturnValue({ providerSegmentMode: 'vad' })
    cliSpy.mockResolvedValue({ ok: true, content: 'CLI 转写', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc396c-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      expect(cliSpy.mock.calls[0][2].segmentMode).toBe('time')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('CLI 面: entry 未设分段模式 → 跟随共享 providerSegmentMode(零回归)', async () => {
    hasAudioConfigSpy.mockReturnValue(false)
    hasAudioCliConfigSpy.mockReturnValue(true)
    getAudioCliEntrySpy.mockReturnValue(cliEntry)
    getAudioSettingsSpy.mockReturnValue({ providerSegmentMode: 'time' })
    cliSpy.mockResolvedValue({ ok: true, content: 'CLI 转写', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc396d-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      expect(cliSpy.mock.calls[0][2].segmentMode).toBe('time')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('CLI 面: entry.vadNoiseDb 覆盖共享有效值; 未设时跟随(显式 > 预设)', async () => {
    hasAudioConfigSpy.mockReturnValue(false)
    hasAudioCliConfigSpy.mockReturnValue(true)
    getAudioCliEntrySpy.mockReturnValue({ ...cliEntry, vadNoiseDb: -50, vadMinSilenceSeconds: 0.8 })
    getAudioSettingsSpy.mockReturnValue({ vadNoiseDb: -20, vadMinSilenceSeconds: 1, vadPreset: 'clean' })
    cliSpy.mockResolvedValue({ ok: true, content: 'CLI 转写', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc396e-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      expect(cliSpy.mock.calls[0][2].vadNoiseDb).toBe(-50)
      expect(cliSpy.mock.calls[0][2].vadMinSilenceSeconds).toBe(0.8)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('CLI 面: entry 未设旋钮 → 跟随共享显式/预设有效值', async () => {
    hasAudioConfigSpy.mockReturnValue(false)
    hasAudioCliConfigSpy.mockReturnValue(true)
    getAudioCliEntrySpy.mockReturnValue(cliEntry)
    getAudioSettingsSpy.mockReturnValue({ vadNoiseDb: -20, vadPreset: 'noisy' })
    cliSpy.mockResolvedValue({ ok: true, content: 'CLI 转写', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc396f-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      expect(cliSpy.mock.calls[0][2].vadNoiseDb).toBe(-20)
      expect(cliSpy.mock.calls[0][2].vadMinSilenceSeconds).toBe(0.5)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('LG-15: 部分结果披露面(inc-388)', () => {
  beforeEach(() => {
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: 'Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', models: [], defaultModel: 'qwen3.5:9b',
    }])
  })

  const writeVoice = async (root: string) => {
    await writeFile(nodePath.join(root, 'a.opus'), Buffer.alloc(2048, 65))
  }

  const voiceMedia = (root: string): InboundMediaInfo[] => [
    { kind: 'audio', fileName: 'a.opus', path: nodePath.join(root, 'a.opus') },
  ]

  it('分块中途失败已得文本 → 告知行融合部分结果披露', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai', model: 'whisper-1' })
    transcribeSpy.mockResolvedValue({ ok: false, content: '', model: 'whisper-1', durationMs: 5, error: 'chunked transcription failed at segment 2/3: bad', partialContent: '已得部分文本' })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc388a-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      const req = chatSpy.mock.calls[0][0]
      expect(req.messages[1].content).toContain('转写失败: chunked transcription failed at segment 2/3: bad (部分已得: 已得部分文本)')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('转写成功 → partialContent 不改变理解行形态(零回归)', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai', model: 'whisper-1' })
    transcribeSpy.mockResolvedValue({ ok: true, content: '转写占位', durationMs: 5, partialContent: '不应出现' })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc388b-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      const req = chatSpy.mock.calls[0][0]
      expect(req.messages[1].content).toContain('[入站语音理解] 语音 a.opus: 转写占位')
      expect(req.messages[1].content).not.toContain('不应出现')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('CLI 回退路径: provider 失败挂部分文本 → CLI 全文重试成功, 部分结果不披露(v1 如实声明)', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    hasAudioCliConfigSpy.mockReturnValue(true)
    getAudioCliEntrySpy.mockReturnValue({ command: 'whisper-cli', args: ['-m', 'models/ggml-base.bin', '-f', '{{AudioPath}}', '-otxt', '-of', '{{OutputBase}}'] })
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai', model: 'whisper-1' })
    transcribeSpy.mockResolvedValue({ ok: false, content: '', model: '', durationMs: 5, error: 'boom', partialContent: '已得部分文本' })
    cliSpy.mockResolvedValue({ ok: true, content: 'cli 全文', durationMs: 1 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc388c-'))
    try {
      await writeVoice(root)
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听一下这条语音',
        media: voiceMedia(root),
      })
      const req = chatSpy.mock.calls[0][0]
      expect(req.messages[1].content).toContain('[入站语音理解] 语音 a.opus: cli 全文')
      expect(req.messages[1].content).not.toContain('已得部分文本')
      expect(req.messages[1].content).not.toContain('[入站语音失败提示]')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('LG-16: 视频抽帧理解面(inc-389)', () => {
  beforeEach(() => {
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: 'Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', models: [], defaultModel: 'qwen3.5:9b',
    }])
  })

  it('视频 + vision 配置 → 帧集入视觉模型 → 理解行', async () => {
    hasVisionConfigSpy.mockReturnValue(true)
    getVisionSettingsSpy.mockReturnValue({})
    visionSpy.mockResolvedValue({ ok: true, content: '视频描述占位' })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc389a-'))
    try {
      const file = nodePath.join(root, 'a.mp4')
      await writeFile(file, Buffer.alloc(64, 65))
      await createLlmReplyGenerator({
        mediaRoot: () => root,
        extractVideoFrames: async (_inputPath, outputDir, maxFrames) => {
          expect(maxFrames).toBe(4)
          const p1 = nodePath.join(outputDir, 'frame-000.jpg')
          const p2 = nodePath.join(outputDir, 'frame-001.jpg')
          await writeFile(p1, Buffer.from('f1'))
          await writeFile(p2, Buffer.from('f2'))
          return [p1, p2]
        },
      })({
        ...ctx,
        cleanContent: '看这个视频',
        media: [{ kind: 'video', fileName: 'a.mp4', path: file }],
      })
      const req = chatSpy.mock.calls[0][0]
      expect(req.messages[1].content).toContain('[入站视频理解] 视频 a.mp4: 视频描述占位')
      expect(visionSpy).toHaveBeenCalledOnce()
      const frames = visionSpy.mock.calls[0][1]
      expect(frames).toHaveLength(2)
      expect(frames[0].dataUrl.startsWith('data:image/jpeg;base64,')).toBe(true)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('vision 未配置 → 诚实跳过(事实行兜底)', async () => {
    hasVisionConfigSpy.mockReturnValue(false)
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc389b-'))
    try {
      const file = nodePath.join(root, 'a.mp4')
      await writeFile(file, Buffer.alloc(64, 65))
      await createLlmReplyGenerator({
        mediaRoot: () => root,
        extractVideoFrames: async () => {
          throw new Error('must not extract')
        },
      })({
        ...ctx,
        cleanContent: '看这个视频',
        media: [{ kind: 'video', fileName: 'a.mp4', path: file }],
      })
      const req = chatSpy.mock.calls[0][0]
      expect(req.messages[1].content).not.toContain('[入站视频理解]')
      expect(visionSpy).not.toHaveBeenCalled()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('抽帧失败 → 诚实跳过(永不编造)', async () => {
    hasVisionConfigSpy.mockReturnValue(true)
    getVisionSettingsSpy.mockReturnValue({})
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc389c-'))
    try {
      const file = nodePath.join(root, 'a.mp4')
      await writeFile(file, Buffer.alloc(64, 65))
      await createLlmReplyGenerator({
        mediaRoot: () => root,
        extractVideoFrames: async () => {
          throw new Error('ffmpeg missing')
        },
      })({
        ...ctx,
        cleanContent: '看这个视频',
        media: [{ kind: 'video', fileName: 'a.mp4', path: file }],
      })
      const req = chatSpy.mock.calls[0][0]
      expect(req.messages[1].content).not.toContain('[入站视频理解]')
      expect(visionSpy).not.toHaveBeenCalled()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('系统提示登记视频理解 marker 语义', async () => {
    await createLlmReplyGenerator()(ctx)
    const sys = chatSpy.mock.calls[0][0].messages[0].content
    expect(sys).toContain('[入站视频理解]')
    expect(sys).toContain('帧集生成, 非完整视频直读')
  })
})

describe('LG-17: 视频音轨转写面(inc-390)', () => {
  beforeEach(() => {
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: 'Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', models: [], defaultModel: 'qwen3.5:9b',
    }])
  })

  it('视频 + audio 配置 → 音轨抽取 → 转写 → 理解行', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai-compatible', model: 'whisper-1' })
    transcribeSpy.mockResolvedValue({ ok: true, content: '视频音轨转写占位' })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc390a-'))
    try {
      const file = nodePath.join(root, 'a.mp4')
      await writeFile(file, Buffer.alloc(64, 65))
      const trackSeen: string[] = []
      await createLlmReplyGenerator({
        mediaRoot: () => root,
        extractAudioTrack: async (inputPath, outputDir) => {
          trackSeen.push(inputPath)
          const p = nodePath.join(outputDir, 'track.mp3')
          await writeFile(p, Buffer.from('track-bytes'))
          return p
        },
      })({
        ...ctx,
        cleanContent: '听这个视频',
        media: [{ kind: 'video', fileName: 'a.mp4', path: file }],
      })
      const req = chatSpy.mock.calls[0][0]
      expect(req.messages[1].content).toContain('[入站视频转写] 视频 a.mp4: 视频音轨转写占位')
      expect(trackSeen).toEqual([file])
      expect(transcribeSpy).toHaveBeenCalledOnce()
      const tReq = transcribeSpy.mock.calls[0][0]
      expect(Buffer.from(tReq.bytes).toString()).toBe('track-bytes')
      expect(tReq.fileName).toBe('track.mp3')
      expect(tReq.mime).toBe('audio/mpeg')
      expect(tReq.provider).toBe('openai-compatible')
      expect(tReq.model).toBe('whisper-1')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('audio 未配置 → 诚实跳过(事实行兜底)', async () => {
    hasAudioConfigSpy.mockReturnValue(false)
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc390b-'))
    try {
      const file = nodePath.join(root, 'a.mp4')
      await writeFile(file, Buffer.alloc(64, 65))
      await createLlmReplyGenerator({
        mediaRoot: () => root,
        extractAudioTrack: async () => {
          throw new Error('must not extract')
        },
      })({
        ...ctx,
        cleanContent: '听这个视频',
        media: [{ kind: 'video', fileName: 'a.mp4', path: file }],
      })
      const req = chatSpy.mock.calls[0][0]
      expect(req.messages[1].content).not.toContain('[入站视频转写]')
      expect(transcribeSpy).not.toHaveBeenCalled()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('抽取失败 → 诚实跳过(永不编造)', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai-compatible', model: 'whisper-1' })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc390c-'))
    try {
      const file = nodePath.join(root, 'a.mp4')
      await writeFile(file, Buffer.alloc(64, 65))
      await createLlmReplyGenerator({
        mediaRoot: () => root,
        extractAudioTrack: async () => {
          throw new Error('ffmpeg missing')
        },
      })({
        ...ctx,
        cleanContent: '听这个视频',
        media: [{ kind: 'video', fileName: 'a.mp4', path: file }],
      })
      const req = chatSpy.mock.calls[0][0]
      expect(req.messages[1].content).not.toContain('[入站视频转写]')
      expect(transcribeSpy).not.toHaveBeenCalled()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('CLI 回退复用: provider 未配置 → transcribeWithCli 收音轨字节', async () => {
    hasAudioConfigSpy.mockReturnValue(false)
    hasAudioCliConfigSpy.mockReturnValue(true)
    getAudioCliEntrySpy.mockReturnValue({ command: 'whisper-cli', args: [] })
    transcribeSpy.mockResolvedValue({ ok: true, content: '不应被用' })
    cliSpy.mockResolvedValue({ ok: true, content: 'CLI 视频音轨转写' })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc390d-'))
    try {
      const file = nodePath.join(root, 'a.mp4')
      await writeFile(file, Buffer.alloc(64, 65))
      await createLlmReplyGenerator({
        mediaRoot: () => root,
        extractAudioTrack: async (_inputPath, outputDir) => {
          const p = nodePath.join(outputDir, 'track.mp3')
          await writeFile(p, Buffer.from('track-bytes'))
          return p
        },
      })({
        ...ctx,
        cleanContent: '听这个视频',
        media: [{ kind: 'video', fileName: 'a.mp4', path: file }],
      })
      const req = chatSpy.mock.calls[0][0]
      expect(req.messages[1].content).toContain('[入站视频转写] 视频 a.mp4: CLI 视频音轨转写')
      expect(cliSpy).toHaveBeenCalledOnce()
      expect(Buffer.from(cliSpy.mock.calls[0][1].bytes).toString()).toBe('track-bytes')
      expect(transcribeSpy).not.toHaveBeenCalled()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('转写失败 → 失败披露面融合(视频选词 + 部分已得)', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai-compatible', model: 'whisper-1' })
    transcribeSpy.mockResolvedValue({ ok: false, error: 'asr down', partialContent: '已得转写' })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc390e-'))
    try {
      const file = nodePath.join(root, 'a.mp4')
      await writeFile(file, Buffer.alloc(64, 65))
      await createLlmReplyGenerator({
        mediaRoot: () => root,
        extractAudioTrack: async (_inputPath, outputDir) => {
          const p = nodePath.join(outputDir, 'track.mp3')
          await writeFile(p, Buffer.from('track-bytes'))
          return p
        },
      })({
        ...ctx,
        cleanContent: '听这个视频',
        media: [{ kind: 'video', fileName: 'a.mp4', path: file }],
      })
      const req = chatSpy.mock.calls[0][0]
      expect(req.messages[1].content).toContain('[入站语音失败提示] 视频 a.mp4: 转写失败: asr down (部分已得: 已得转写)')
      expect(req.messages[1].content).not.toContain('[入站视频转写]')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('系统提示登记视频转写 marker 语义', async () => {
    await createLlmReplyGenerator()(ctx)
    const sys = chatSpy.mock.calls[0][0].messages[0].content
    expect(sys).toContain('[入站视频转写]')
    expect(sys).toContain('入站视频音轨的转写文本')
  })

  it('音频面零回归钉死: 语音+视频混合消息两面各自独立', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai-compatible', model: 'whisper-1' })
    transcribeSpy.mockResolvedValue({ ok: true, content: '转写文本' })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc390f-'))
    try {
      const videoFile = nodePath.join(root, 'a.mp4')
      await writeFile(videoFile, Buffer.alloc(64, 65))
      const voiceFile = nodePath.join(root, 'v.opus')
      await writeFile(voiceFile, Buffer.alloc(2048, 65))
      await createLlmReplyGenerator({
        mediaRoot: () => root,
        extractAudioTrack: async (_inputPath, outputDir) => {
          const p = nodePath.join(outputDir, 'track.mp3')
          await writeFile(p, Buffer.from('track-bytes'))
          return p
        },
      })({
        ...ctx,
        cleanContent: '又看又听',
        media: [
          { kind: 'audio', fileName: 'v.opus', path: voiceFile },
          { kind: 'video', fileName: 'a.mp4', path: videoFile },
        ],
      })
      const req = chatSpy.mock.calls[0][0]
      expect(req.messages[1].content).toContain('[入站语音理解] 语音 v.opus: 转写文本')
      expect(req.messages[1].content).toContain('[入站视频转写] 视频 a.mp4: 转写文本')
      expect(transcribeSpy).toHaveBeenCalledTimes(2)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('LG-18: hasAudio 守卫与抽取失败披露(inc-391)', () => {
  beforeEach(() => {
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: 'Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', models: [], defaultModel: 'qwen3.5:9b',
    }])
  })

  it('probe false → 无音轨跳过且无披露(非错误)', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai-compatible', model: 'whisper-1' })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc391a-'))
    try {
      const file = nodePath.join(root, 'a.mp4')
      await writeFile(file, Buffer.alloc(64, 65))
      let extractCalled = false
      await createLlmReplyGenerator({
        mediaRoot: () => root,
        probeHasAudio: async () => false,
        extractAudioTrack: async () => {
          extractCalled = true
          throw new Error('must not extract')
        },
      })({
        ...ctx,
        cleanContent: '听这个视频',
        media: [{ kind: 'video', fileName: 'a.mp4', path: file }],
      })
      const req = chatSpy.mock.calls[0][0]
      expect(req.messages[1].content).not.toContain('[入站视频转写]')
      expect(req.messages[1].content).not.toContain('[入站语音失败提示]')
      expect(extractCalled).toBe(false)
      expect(transcribeSpy).not.toHaveBeenCalled()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('抽取失败 → 音轨抽取失败告知行(stage 选词)', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai-compatible', model: 'whisper-1' })
    transcribeSpy.mockResolvedValue({ ok: true, content: '不应被用' })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc391b-'))
    try {
      const file = nodePath.join(root, 'a.mp4')
      await writeFile(file, Buffer.alloc(64, 65))
      await createLlmReplyGenerator({
        mediaRoot: () => root,
        probeHasAudio: async () => true,
        extractAudioTrack: async () => {
          throw new Error('ffmpeg missing')
        },
      })({
        ...ctx,
        cleanContent: '听这个视频',
        media: [{ kind: 'video', fileName: 'a.mp4', path: file }],
      })
      const req = chatSpy.mock.calls[0][0]
      expect(req.messages[1].content).toContain('[入站语音失败提示] 视频 a.mp4: 音轨抽取失败: ffmpeg missing')
      expect(req.messages[1].content).not.toContain('[入站视频转写]')
      expect(transcribeSpy).not.toHaveBeenCalled()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('probe true → 照抽转写成功', async () => {
    hasAudioConfigSpy.mockReturnValue(true)
    getAudioSettingsSpy.mockReturnValue({ provider: 'openai-compatible', model: 'whisper-1' })
    transcribeSpy.mockResolvedValue({ ok: true, content: '视频音轨转写' })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc391c-'))
    try {
      const file = nodePath.join(root, 'a.mp4')
      await writeFile(file, Buffer.alloc(64, 65))
      await createLlmReplyGenerator({
        mediaRoot: () => root,
        probeHasAudio: async () => true,
        extractAudioTrack: async (_inputPath, outputDir) => {
          const p = nodePath.join(outputDir, 'track.mp3')
          await writeFile(p, Buffer.from('track-bytes'))
          return p
        },
      })({
        ...ctx,
        cleanContent: '听这个视频',
        media: [{ kind: 'video', fileName: 'a.mp4', path: file }],
      })
      const req = chatSpy.mock.calls[0][0]
      expect(req.messages[1].content).toContain('[入站视频转写] 视频 a.mp4: 视频音轨转写')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('LG-21: 字幕产物告知行(inc-398)', () => {
  beforeEach(() => {
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: 'Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', models: [], defaultModel: 'qwen3.5:9b',
    }])
  })

  const cliEntry = { command: 'whisper-cli', args: ['-m', 'models/ggml-base.bin', '-f', '{{AudioPath}}', '-osrt', '-of', '{{OutputBase}}'] }
  const SRT = '1\n00:00:00,000 --> 00:00:02,000\nhello\n'
  const VTT = 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nhola\n'

  it('音频面: CLI 字幕 → 源文件旁 sidecar 落盘 + 告知行 + 转写行完整', async () => {
    hasAudioConfigSpy.mockReturnValue(false)
    hasAudioCliConfigSpy.mockReturnValue(true)
    getAudioCliEntrySpy.mockReturnValue(cliEntry)
    getAudioSettingsSpy.mockReturnValue({})
    cliSpy.mockResolvedValue({ ok: true, content: '语音转写', durationMs: 5, subtitles: SRT })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc398a-'))
    try {
      const file = nodePath.join(root, 'a.opus')
      await writeFile(file, Buffer.alloc(2048, 65))
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听这条语音',
        media: [{ kind: 'audio', fileName: 'a.opus', path: file }],
      })
      const msg = chatSpy.mock.calls[0][0].messages[1].content
      expect(msg).toContain('[入站语音理解] 语音 a.opus: 语音转写')
      expect(msg).toContain('[入站字幕产物] 语音 a.opus: 字幕已存: ' + nodePath.join(root, 'a.srt'))
      expect(await readFile(nodePath.join(root, 'a.srt'), 'utf8')).toBe(SRT)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('产物已存在 → 诚实跳过: 无告知行, 转写行完整, 既有内容不覆盖', async () => {
    hasAudioConfigSpy.mockReturnValue(false)
    hasAudioCliConfigSpy.mockReturnValue(true)
    getAudioCliEntrySpy.mockReturnValue(cliEntry)
    getAudioSettingsSpy.mockReturnValue({})
    cliSpy.mockResolvedValue({ ok: true, content: '语音转写', durationMs: 5, subtitles: SRT })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc398b-'))
    try {
      const file = nodePath.join(root, 'a.opus')
      await writeFile(file, Buffer.alloc(2048, 65))
      await writeFile(nodePath.join(root, 'a.srt'), 'user content')
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听这条语音',
        media: [{ kind: 'audio', fileName: 'a.opus', path: file }],
      })
      const msg = chatSpy.mock.calls[0][0].messages[1].content
      expect(msg).toContain('[入站语音理解] 语音 a.opus: 语音转写')
      expect(msg).not.toContain('[入站字幕产物]')
      expect(await readFile(nodePath.join(root, 'a.srt'), 'utf8')).toBe('user content')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('视频音轨面: CLI 字幕 → 原视频旁落盘(.vtt 探测) + 视频选词', async () => {
    hasAudioConfigSpy.mockReturnValue(false)
    hasAudioCliConfigSpy.mockReturnValue(true)
    getAudioCliEntrySpy.mockReturnValue(cliEntry)
    getAudioSettingsSpy.mockReturnValue({})
    cliSpy.mockResolvedValue({ ok: true, content: '视频音轨转写', durationMs: 5, subtitles: VTT })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc398c-'))
    try {
      const file = nodePath.join(root, 'a.mp4')
      await writeFile(file, Buffer.alloc(64, 65))
      await createLlmReplyGenerator({
        mediaRoot: () => root,
        probeHasAudio: async () => true,
        extractAudioTrack: async (_inputPath, outputDir) => {
          const p = nodePath.join(outputDir, 'track.mp3')
          await writeFile(p, Buffer.from('track-bytes'))
          return p
        },
      })({
        ...ctx,
        cleanContent: '看这个视频',
        media: [{ kind: 'video', fileName: 'a.mp4', path: file }],
      })
      const msg = chatSpy.mock.calls[0][0].messages[1].content
      expect(msg).toContain('[入站视频转写] 视频 a.mp4: 视频音轨转写')
      expect(msg).toContain('[入站字幕产物] 视频 a.mp4: 字幕已存: ' + nodePath.join(root, 'a.vtt'))
      expect(await readFile(nodePath.join(root, 'a.vtt'), 'utf8')).toBe(VTT)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('CLI 无 subtitles → 无告知行(inc-397/393 行为零回归)', async () => {
    hasAudioConfigSpy.mockReturnValue(false)
    hasAudioCliConfigSpy.mockReturnValue(true)
    getAudioCliEntrySpy.mockReturnValue(cliEntry)
    getAudioSettingsSpy.mockReturnValue({})
    cliSpy.mockResolvedValue({ ok: true, content: '语音转写', durationMs: 5 })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc398d-'))
    try {
      const file = nodePath.join(root, 'a.opus')
      await writeFile(file, Buffer.alloc(2048, 65))
      await createLlmReplyGenerator({ mediaRoot: () => root })({
        ...ctx,
        cleanContent: '听这条语音',
        media: [{ kind: 'audio', fileName: 'a.opus', path: file }],
      })
      const msg = chatSpy.mock.calls[0][0].messages[1].content
      expect(msg).toContain('[入站语音理解] 语音 a.opus: 语音转写')
      expect(msg).not.toContain('[入站字幕产物]')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('LG-22: 字幕翻译产物面(inc-400)', () => {
  beforeEach(() => {
    getEnabledProviders.mockReturnValue([{
      id: 'p1', name: 'Ollama', type: 'ollama', enabled: true,
      baseUrl: 'http://localhost:11434', models: [], defaultModel: 'qwen3.5:9b',
    }])
  })

  const cliEntry = { command: 'whisper-cli', args: ['-m', 'models/ggml-base.bin', '-f', '{{AudioPath}}', '-osrt', '-of', '{{OutputBase}}'] }
  const SRT = '1\n00:00:00,000 --> 00:00:02,000\nhello\n'

  it('目标语言已配置 → 译文 sidecar 落盘 + 翻译告知行与原字幕告知行并存', async () => {
    hasAudioConfigSpy.mockReturnValue(false)
    hasAudioCliConfigSpy.mockReturnValue(true)
    getAudioCliEntrySpy.mockReturnValue(cliEntry)
    getAudioSettingsSpy.mockReturnValue({})
    getSubtitleTranslateTargetSpy.mockReturnValue('zh')
    cliSpy.mockResolvedValue({ ok: true, content: '语音转写', durationMs: 5, subtitles: SRT })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc400a-'))
    try {
      const file = nodePath.join(root, 'a.opus')
      await writeFile(file, Buffer.alloc(2048, 65))
      await createLlmReplyGenerator({
        mediaRoot: () => root,
        translateSubtitleComplete: async () => '你好',
      })({
        ...ctx,
        cleanContent: '听这条语音',
        media: [{ kind: 'audio', fileName: 'a.opus', path: file }],
      })
      const msg = chatSpy.mock.calls[0][0].messages[1].content
      expect(msg).toContain('[入站字幕产物] 语音 a.opus: 字幕已存: ' + nodePath.join(root, 'a.srt'))
      expect(msg).toContain('语音 a.opus: 字幕翻译已存: ' + nodePath.join(root, 'a.zh.srt'))
      const translated = await readFile(nodePath.join(root, 'a.zh.srt'), 'utf8')
      expect(translated).toContain('00:00:00,000 --> 00:00:02,000')
      expect(translated).toContain('你好')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('译文行数不符 → 静默跳过: 无译文文件, 原字幕告知行仍在', async () => {
    hasAudioConfigSpy.mockReturnValue(false)
    hasAudioCliConfigSpy.mockReturnValue(true)
    getAudioCliEntrySpy.mockReturnValue(cliEntry)
    getAudioSettingsSpy.mockReturnValue({})
    getSubtitleTranslateTargetSpy.mockReturnValue('zh')
    cliSpy.mockResolvedValue({ ok: true, content: '语音转写', durationMs: 5, subtitles: SRT })
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc400b-'))
    try {
      const file = nodePath.join(root, 'a.opus')
      await writeFile(file, Buffer.alloc(2048, 65))
      await createLlmReplyGenerator({
        mediaRoot: () => root,
        translateSubtitleComplete: async () => '一\n二\n三',
      })({
        ...ctx,
        cleanContent: '听这条语音',
        media: [{ kind: 'audio', fileName: 'a.opus', path: file }],
      })
      const msg = chatSpy.mock.calls[0][0].messages[1].content
      expect(msg).toContain('字幕已存: ' + nodePath.join(root, 'a.srt'))
      expect(msg).not.toContain('字幕翻译已存')
      await expect(readFile(nodePath.join(root, 'a.zh.srt'))).rejects.toBeDefined()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('目标语言未配置 → 零回归: 翻译补全缝不被调用, 无译文文件', async () => {
    hasAudioConfigSpy.mockReturnValue(false)
    hasAudioCliConfigSpy.mockReturnValue(true)
    getAudioCliEntrySpy.mockReturnValue(cliEntry)
    getAudioSettingsSpy.mockReturnValue({})
    cliSpy.mockResolvedValue({ ok: true, content: '语音转写', durationMs: 5, subtitles: SRT })
    const seam = vi.fn(async () => '你好')
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc400c-'))
    try {
      const file = nodePath.join(root, 'a.opus')
      await writeFile(file, Buffer.alloc(2048, 65))
      await createLlmReplyGenerator({
        mediaRoot: () => root,
        translateSubtitleComplete: seam,
      })({
        ...ctx,
        cleanContent: '听这条语音',
        media: [{ kind: 'audio', fileName: 'a.opus', path: file }],
      })
      const msg = chatSpy.mock.calls[0][0].messages[1].content
      expect(msg).toContain('字幕已存: ' + nodePath.join(root, 'a.srt'))
      expect(msg).not.toContain('字幕翻译已存')
      expect(seam).not.toHaveBeenCalled()
      await expect(readFile(nodePath.join(root, 'a.zh.srt'))).rejects.toBeDefined()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
