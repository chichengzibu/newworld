import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { BrowserWindow } from 'electron'

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((key: string) => `/tmp/newworld-chat-${key}`),
    on: vi.fn(),
    off: vi.fn(),
    getName: () => 'newworld',
    getVersion: () => '0.0.0',
  },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: {},
  shell: {},
}))

vi.mock('electron-log', () => ({
  default: {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } },
  },
}))

import { ChatManager } from '../../electron/chat/ChatManager'
import { ToolGate } from '../../electron/agent/ToolGate'
import { InstructionGenerator } from '../../electron/task/InstructionGenerator'
import { d1SkillDefinition } from '../../electron/skill/builtin/D1ScreenshotQA'
import { AgentRunMetrics } from '../../electron/insight/AgentRunMetrics'

describe('ChatManager', () => {
  let cm: ChatManager

  beforeEach(() => {
    vi.clearAllMocks()
    ChatManager.destroy()
    AgentRunMetrics.destroy()
    cm = ChatManager.getInstance()
  })

  it('getInstance returns singleton', () => {
    const a = ChatManager.getInstance()
    const b = ChatManager.getInstance()
    expect(a).toBe(b)
  })

  it('createConversation returns a conversation with id', () => {
    const conv = cm.createConversation({ title: 'test-1' })
    expect(conv).toBeDefined()
    expect(conv.id).toBeTruthy()
  })

  it('getConversation returns existing conversation', () => {
    const conv = cm.createConversation({ title: 'lookup' })
    const got = cm.getConversation(conv.id)
    expect(got?.id).toBe(conv.id)
  })

  it('getConversation returns undefined for unknown id', () => {
    const got = cm.getConversation('nonexistent-id')
    expect(got).toBeUndefined()
  })

  it('截图问答写入正常会话，但不持久化截图原图', async () => {
    const skill = vi.spyOn(d1SkillDefinition, 'handler').mockResolvedValueOnce({
      ok: true,
      answer: '当前画面是一个设置页面，右侧有保存按钮。',
      captured: { format: 'PNG', sizeBytes: 68 },
      visionAvailable: true,
    } as any)
    const conv = cm.createConversation({ title: 'screenshot-qa' })
    const imageDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

    const reply = await cm.sendScreenshotMessage(
      conv.id,
      '这个页面怎么保存？',
      imageDataUrl,
      'provider-a',
      'vision-a',
    )

    expect(skill).toHaveBeenCalledWith(
      expect.objectContaining({
        question: '这个页面怎么保存？',
        imageDataUrl,
        modelId: 'vision-a',
      }),
      expect.anything(),
    )
    expect(reply.status).toBe('sent')
    expect(reply.content).toContain('保存按钮')
    const stored = cm.getConversation(conv.id)
    expect(stored?.messages.map((message) => message.content)).toEqual([
      '[截图] 这个页面怎么保存？',
      '当前画面是一个设置页面，右侧有保存按钮。',
    ])
    expect(JSON.stringify(stored?.messages)).not.toContain('iVBORw0KGgo')
  })

  it('截图问答在视觉不可用时保存结构化失败，不伪造画面', async () => {
    const skill = vi.spyOn(d1SkillDefinition, 'handler').mockResolvedValueOnce({
      ok: false,
      answer: '[D1] 已捕获截图，但视觉模型未配置。',
      error: '视觉模型未配置',
      captured: { format: 'PNG', sizeBytes: 68 },
      visionAvailable: false,
    } as any)
    const conv = cm.createConversation({ title: 'screenshot-error' })

    const reply = await cm.sendScreenshotMessage(
      conv.id,
      '读一下按钮',
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    )

    expect(reply.status).toBe('error')
    expect(reply.error).toBe('视觉模型未配置')
    expect(reply.content).toContain('视觉模型未配置')
    expect(skill).toHaveBeenCalledTimes(1)
  })

  it('截图问答在 IPC 边界拒绝非图片 data URL', async () => {
    const conv = cm.createConversation({ title: 'screenshot-invalid' })
    await expect(
      cm.sendScreenshotMessage(conv.id, '这是什么', 'https://example.com/a.png'),
    ).rejects.toThrow('截图数据格式无效')
    expect(cm.getConversation(conv.id)?.messages).toEqual([])
  })

  it('截图问答幂等重试：同一 clientMessageId 不重复用户消息，清理失败残留', async () => {
    const skill = vi.spyOn(d1SkillDefinition, 'handler')
      .mockResolvedValueOnce({
        ok: false,
        answer: '[D1] 视觉理解出错。',
        error: 'HTTP 429 rate limit',
        captured: { format: 'PNG', sizeBytes: 68 },
        visionAvailable: false,
      } as any)
      .mockResolvedValueOnce({
        ok: true,
        answer: '当前画面是一个文档编辑页面。',
        captured: { format: 'PNG', sizeBytes: 68 },
        visionAvailable: true,
      } as any)
    const conv = cm.createConversation({ title: 'screenshot-retry' })
    const imageDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
    const clientMessageId = 'msg_1_screenshot_user'

    const first = await cm.sendScreenshotMessage(
      conv.id, '读一下按钮', imageDataUrl, 'provider-a', 'vision-a', clientMessageId,
    )
    expect(first.status).toBe('error')

    const second = await cm.sendScreenshotMessage(
      conv.id, '读一下按钮', imageDataUrl, 'provider-a', 'vision-b', clientMessageId,
    )
    expect(second.status).toBe('sent')

    const stored = cm.getConversation(conv.id)
    const userMessages = stored!.messages.filter(message => message.role === 'user')
    const assistantMessages = stored!.messages.filter(message => message.role === 'assistant')
    // 幂等契约：用户消息只有一条，id 就是 clientMessageId
    expect(userMessages).toHaveLength(1)
    expect(userMessages[0].id).toBe(clientMessageId)
    expect(userMessages[0].content).toBe('[截图] 读一下按钮')
    expect(userMessages[0].metadata?.screenshot?.capturedAt).toBeTruthy()
    // 重试原地更新模型字段
    expect(userMessages[0].modelId).toBe('vision-b')
    // 上一次的 assistant 错误残留被清理，只留成功回复
    expect(assistantMessages).toHaveLength(1)
    expect(assistantMessages[0].status).toBe('sent')
    expect(skill).toHaveBeenCalledTimes(2)
  })

  it('agent run 失败后不回落旧执行管道，避免重复副作用或静默换 provider', async () => {
    vi.spyOn((cm as any).modelManager, 'getAllProviders').mockReturnValue([
      { id: 'provider-a', type: 'openai', enabled: true, apiKey: 'test', baseUrl: 'https://api.example.com/v1' },
    ])
    const fallback = vi.spyOn(InstructionGenerator.getInstance(), 'generateTaskSteps')
      .mockResolvedValue([])
    cm.registerAgent({
      think: vi.fn(async () => {
        throw new Error('simulated provider failure after run start')
      }),
      abortRun: vi.fn(() => true),
      listActiveRuns: vi.fn(() => []),
    } as any)
    const conv = cm.createConversation({
      title: 'agent-failure-no-replay',
      providerId: 'provider-a',
      modelId: 'model-a',
    })

    const reply = await cm.sendMessage(conv.id, '整理这份文件', 'provider-a', 'model-a')

    expect(reply.status).toBe('error')
    expect(reply.content).toContain('agent 执行失败')
    expect(fallback).not.toHaveBeenCalled()
  })

  it('agent dispatch 自身异常时也失败关闭，不回落旧执行管道', async () => {
    vi.spyOn((cm as any).modelManager, 'getAllProviders').mockReturnValue([
      { id: 'provider-a', type: 'openai', enabled: true, apiKey: 'test', baseUrl: 'https://api.example.com/v1' },
    ])
    const fallback = vi.spyOn(InstructionGenerator.getInstance(), 'generateTaskSteps')
      .mockResolvedValue([])
    cm.registerAgent({
      think: vi.fn(),
      abortRun: vi.fn(() => true),
      listActiveRuns: vi.fn(() => []),
    } as any)
    vi.spyOn(cm, 'dispatchToAgent').mockRejectedValue(new Error('agent setup failed'))
    const conv = cm.createConversation({
      title: 'agent-dispatch-failure-no-replay',
      providerId: 'provider-a',
      modelId: 'model-a',
    })

    const reply = await cm.sendMessage(conv.id, '整理这份文件', 'provider-a', 'model-a')

    expect(reply.status).toBe('error')
    expect(reply.content).toContain('agent 执行启动异常')
    expect(reply.content).toContain('未切换到旧执行管道')
    expect(fallback).not.toHaveBeenCalled()
  })

  it('agent 完成后写入真实运行指标与成本口径', async () => {
    cm.registerAgent({
      think: vi.fn(async () => ({
        action: 'reply',
        payload: {
          text: '完成',
          totalTokens: 120,
          promptTokens: 100,
          completionTokens: 20,
          iterations: 2,
          llmModel: 'gpt-4o-mini',
          appliedSkills: ['skill-a'],
          toolCalls: [
            { name: 'Read', ok: true, durationMs: 5 },
            { name: 'Bash', ok: false, durationMs: 8 },
          ],
        },
      })),
      abortRun: vi.fn(() => true),
      listActiveRuns: vi.fn(() => []),
    } as any)
    const conv = cm.createConversation({ title: 'agent-metrics-success' })

    const result = await cm.dispatchToAgent(conv.id, '执行任务', 'ui')

    expect(result.handled).toBe(true)
    const report = AgentRunMetrics.getInstance().getReport()
    expect(report.summary).toMatchObject({
      sampleSize: 1,
      successRate: 1,
      toolCalls: 2,
      toolFailures: 1,
    })
    expect(report.summary.cost).toMatchObject({
      totalTokens: 120,
      promptTokens: 100,
      completionTokens: 20,
      knownCostRuns: 1,
      coverageRate: 1,
    })
    expect(report.recent[0]).toMatchObject({
      source: 'ui',
      status: 'success',
      model: 'gpt-4o-mini',
      appliedSkills: ['skill-a'],
    })
  })

  it('fail-closed 的 agent 运行不会被统计成成功', async () => {
    cm.registerAgent({
      think: vi.fn(async () => ({
        action: 'reply',
        payload: {
          text: '需要人工核对',
          failed: true,
          errorCode: 'checkpoint_needs_reconcile',
          totalTokens: 0,
        },
      })),
      abortRun: vi.fn(() => true),
      listActiveRuns: vi.fn(() => []),
    } as any)
    const conv = cm.createConversation({ title: 'agent-metrics-fail-closed' })

    const result = await cm.dispatchToAgent(conv.id, '继续任务', 'ui')

    expect(result.handled).toBe(true)
    const report = AgentRunMetrics.getInstance().getReport()
    expect(report.summary.successRate).toBe(0)
    expect(report.summary.failureRate).toBe(1)
    expect(report.recent[0]).toMatchObject({
      status: 'failed',
      errorCode: 'checkpoint_needs_reconcile',
    })
  })

  it('keyless local Ollama provider can enter the agent loop', () => {
    vi.spyOn((cm as any).modelManager, 'getAllProviders').mockReturnValue([
      { id: 'ollama', type: 'ollama', enabled: true, apiKey: '', baseUrl: 'http://localhost:11434' },
    ])
    cm.registerAgent({
      think: vi.fn(),
      abortRun: vi.fn(() => true),
      listActiveRuns: vi.fn(() => []),
    } as any)
    expect((cm as any).shouldUseAgentLoop()).toBe(true)
  })

  it('keyless remote custom provider cannot enter the agent loop', () => {
    vi.spyOn((cm as any).modelManager, 'getAllProviders').mockReturnValue([
      { id: 'remote', type: 'custom', enabled: true, apiKey: '', baseUrl: 'https://api.example.com/v1' },
    ])
    cm.registerAgent({
      think: vi.fn(),
      abortRun: vi.fn(() => true),
      listActiveRuns: vi.fn(() => []),
    } as any)
    expect((cm as any).shouldUseAgentLoop()).toBe(false)
  })

  it('subscribeStream returns Disposable with dispose fn', () => {
    const unsub = cm.subscribeStream(() => {})
    expect(typeof unsub.dispose).toBe('function')
    unsub.dispose()
  })

  it('_emitStreamChunk notifies all subscribers', () => {
    let count = 0
    const unsub = cm.subscribeStream(() => { count += 1 })
    ;(cm as any)._emitStreamChunk({ conversationId: 'c1', content: 'hello', type: 'text' })
    ;(cm as any)._emitStreamChunk({ conversationId: 'c1', content: 'world', type: 'text' })
    expect(count).toBe(2)
    unsub.dispose()
  })

  it('dispose removes the subscriber from streamHandlers', () => {
    let count = 0
    const unsub = cm.subscribeStream(() => { count += 1 })
    ;(cm as any)._emitStreamChunk({ conversationId: 'x', content: 'a', type: 'text' })
    unsub.dispose()
    ;(cm as any)._emitStreamChunk({ conversationId: 'x', content: 'b', type: 'text' })
    expect(count).toBe(1)
  })

  // ============ Phase 3 Task 1: 真 LLM SSE 增量推送测试 ============

  describe('broadcastStreamChunk IPC (Phase 3 Task 1)', () => {
    let mockSend: ReturnType<typeof vi.fn>
    let mockWindow: { isDestroyed: ReturnType<typeof vi.fn>; webContents: { send: ReturnType<typeof vi.fn> } }

    beforeEach(() => {
      mockSend = vi.fn()
      mockWindow = {
        isDestroyed: vi.fn(() => false),
        webContents: { send: mockSend },
      }
      vi.spyOn(BrowserWindow, 'getAllWindows').mockReturnValue([mockWindow] as any)
    })

    it('broadcastStreamChunk sends chat:streamUpdate IPC with delta + type', () => {
      ;(cm as any).broadcastStreamChunk('conv-1', 'msg-1', 'hello', 'content')
      expect(mockSend).toHaveBeenCalledWith('chat:streamUpdate', {
        conversationId: 'conv-1',
        messageId: 'msg-1',
        delta: 'hello',
        type: 'content',
      })
    })

    it('broadcastStreamChunk supports thinking delta type', () => {
      ;(cm as any).broadcastStreamChunk('conv-1', 'msg-1', 'reasoning...', 'thinking')
      expect(mockSend).toHaveBeenCalledWith('chat:streamUpdate', {
        conversationId: 'conv-1',
        messageId: 'msg-1',
        delta: 'reasoning...',
        type: 'thinking',
      })
    })

    it('broadcastStreamChunk emits per-chunk without throttling (true per-token)', () => {
      const deltas = ['He', 'llo', ' ', 'world', '!']
      deltas.forEach(d => {
        ;(cm as any).broadcastStreamChunk('conv-1', 'msg-1', d, 'content')
      })
      expect(mockSend).toHaveBeenCalledTimes(deltas.length)
      // 验证每个 delta 都按顺序独立发送
      deltas.forEach((d, i) => {
        expect(mockSend).toHaveBeenNthCalledWith(i + 1, 'chat:streamUpdate', {
          conversationId: 'conv-1',
          messageId: 'msg-1',
          delta: d,
          type: 'content',
        })
      })
    })

    it('broadcastStreamChunk skips destroyed windows', () => {
      vi.spyOn(BrowserWindow, 'getAllWindows').mockReturnValue([
        { isDestroyed: () => true, webContents: { send: mockSend } } as any,
        mockWindow as any,
      ])
      ;(cm as any).broadcastStreamChunk('conv-1', 'msg-1', 'x', 'content')
      expect(mockSend).toHaveBeenCalledTimes(1)
    })

    it('broadcastStreamChunk + broadcastMessage both fire (compat layer)', () => {
      // 模拟 stream 方法内同时调用 broadcastMessage + broadcastStreamChunk
      const conv = cm.createConversation({ title: 'stream-test' })
      const message = cm.config.createStreamingMessage(conv.id, { role: 'assistant' })
      ;(cm as any).broadcastMessage(conv.id, message)
      ;(cm as any).broadcastStreamChunk(conv.id, message.id, 'tok', 'content')
      // 两条独立 IPC
      const channels = mockSend.mock.calls.map(c => c[0])
      expect(channels).toContain('chat:onMessage')
      expect(channels).toContain('chat:streamUpdate')
    })
  })

  describe('工具确认生产接线', () => {
    let mockSend: ReturnType<typeof vi.fn>
    let mockWindow: { isDestroyed: ReturnType<typeof vi.fn>; webContents: { send: ReturnType<typeof vi.fn> } }

    beforeEach(() => {
      mockSend = vi.fn()
      mockWindow = {
        isDestroyed: vi.fn(() => false),
        webContents: { send: mockSend },
      }
      vi.spyOn(BrowserWindow, 'getAllWindows').mockReturnValue([mockWindow] as any)
    })

    afterEach(() => {
      vi.restoreAllMocks()
    })

    function registerConfirmedToolBrain() {
      let executed = 0
      const tool = {
        metadata: {
          name: 'Write',
          description: 'test writer',
          requiresPermission: true,
        },
        execute: vi.fn(async () => {
          executed += 1
          return { ok: true }
        }),
      }
      const agent = {
        think: vi.fn(async (ctx: any) => {
          const decision = await ToolGate.check(
            tool as any,
            { path: 'A:/approved.txt' },
            { contextKind: 'ui' } as any,
            { requestConfirmation: ctx.requestToolConfirmation },
          )
          if (decision.allowed) await tool.execute()
          return {
            action: 'reply',
            payload: { text: decision.allowed ? 'executed' : 'denied', totalTokens: 0 },
          }
        }),
        call: vi.fn(),
        spawn: vi.fn(),
        checkpoint: vi.fn(),
        restore: vi.fn(),
      }
      cm.registerAgent(agent as any)
      return { agent, executed: () => executed }
    }

    it('dispatchToAgent → think → ToolGate 放行时执行工具，并发送 chat:onToolConfirm', async () => {
      const conv = cm.createConversation({ title: 'confirm-allow' })
      const run = registerConfirmedToolBrain()
      mockSend.mockImplementation((channel: string, payload: any) => {
        if (channel === 'chat:onToolConfirm') {
          setTimeout(() => cm.resolveToolConfirmation(payload.requestId, true), 0)
        }
      })

      const result = await cm.dispatchToAgent(conv.id, 'write file', 'ui')

      expect(result.handled).toBe(true)
      expect(result.content).toBe('executed')
      expect(run.executed()).toBe(1)
      expect(AgentRunMetrics.getInstance().getReport().summary.approval).toMatchObject({
        requested: 1,
        approved: 1,
        denied: 0,
      })
      expect(mockSend).toHaveBeenCalledWith(
        'chat:onToolConfirm',
        expect.objectContaining({
          conversationId: conv.id,
          toolName: 'Write',
          prompt: expect.stringContaining('A:/approved.txt'),
        }),
      )
    })

    it('用户拒绝时 ToolGate 拒绝且工具不执行', async () => {
      const conv = cm.createConversation({ title: 'confirm-deny' })
      const run = registerConfirmedToolBrain()
      mockSend.mockImplementation((channel: string, payload: any) => {
        if (channel === 'chat:onToolConfirm') {
          setTimeout(() => cm.resolveToolConfirmation(payload.requestId, false), 0)
        }
      })

      const result = await cm.dispatchToAgent(conv.id, 'write file', 'ui')

      expect(result.handled).toBe(true)
      expect(result.content).toBe('denied')
      expect(run.executed()).toBe(0)
      expect(AgentRunMetrics.getInstance().getReport().summary.approval).toMatchObject({
        requested: 1,
        approved: 0,
        denied: 1,
      })
    })

    it('run 结束时仍悬挂的确认默认拒绝', async () => {
      const conv = cm.createConversation({ title: 'run-end' })
      let confirmation: Promise<boolean> | undefined
      cm.registerAgent({
        think: vi.fn(async (ctx: any) => {
          confirmation = ctx.requestToolConfirmation('Write', 'write file')
          return { action: 'reply', payload: { text: 'done', totalTokens: 0 } }
        }),
        call: vi.fn(),
        spawn: vi.fn(),
        checkpoint: vi.fn(),
        restore: vi.fn(),
      } as any)

      const result = await cm.dispatchToAgent(conv.id, 'finish without awaiting', 'ui')

      expect(result.handled).toBe(true)
      await expect(confirmation).resolves.toBe(false)
    })

    it('停止生成会立即拒绝当前会话的确认', async () => {
      const conv = cm.createConversation({ title: 'stop' })
      let confirmation: Promise<boolean> | undefined
      let reachedConfirmation!: () => void
      const reached = new Promise<void>((resolve) => { reachedConfirmation = resolve })
      cm.registerAgent({
        think: vi.fn(async (ctx: any) => {
          confirmation = ctx.requestToolConfirmation('Write', 'write file')
          reachedConfirmation()
          const allowed = await confirmation
          return { action: 'reply', payload: { text: String(allowed), totalTokens: 0 } }
        }),
        call: vi.fn(),
        spawn: vi.fn(),
        checkpoint: vi.fn(),
        restore: vi.fn(),
      } as any)

      const dispatch = cm.dispatchToAgent(conv.id, 'wait for confirmation', 'ui')
      await reached
      expect(mockSend).toHaveBeenCalledWith('chat:onToolConfirm', expect.any(Object))
      cm.stopGeneration(conv.id)

      await expect(confirmation).resolves.toBe(false)
      await expect(dispatch).resolves.toMatchObject({ handled: true, content: 'false' })
    })

    it('确认超时默认拒绝', async () => {
      const conv = cm.createConversation({ title: 'timeout' })
      const confirmation = (cm as any).requestToolConfirmationForRun(
        conv.id,
        'run-timeout',
        'Write',
        'write file',
        20,
      ) as Promise<boolean>

      await expect(confirmation).resolves.toBe(false)
    })

    it('没有可见窗口时直接拒绝，不发送确认事件', async () => {
      vi.spyOn(BrowserWindow, 'getAllWindows').mockReturnValue([])
      const conv = cm.createConversation({ title: 'no-window' })

      const confirmation = (cm as any).requestToolConfirmationForRun(
        conv.id,
        'run-no-window',
        'Write',
        'write file',
      ) as Promise<boolean>

      await expect(confirmation).resolves.toBe(false)
      expect(mockSend).not.toHaveBeenCalled()
    })
  })

  describe('技能对照实验 provider 解析', () => {
    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('沿用最后一次仍启用的 provider/model', () => {
      ;(cm as any).config.setLastProvider('provider-a')
      ;(cm as any).config.setLastModel('model-a')
      vi.spyOn((cm as any).modelManager, 'getProvider').mockReturnValue({
        id: 'provider-a',
        enabled: true,
        defaultModel: 'default-a',
        models: [{ id: 'fallback-a' }],
      })
      vi.spyOn((cm as any).modelManager, 'getEnabledProviders').mockReturnValue([])

      expect((cm as any).trial.resolveTrialModelSelection()).toEqual({
        providerId: 'provider-a',
        modelId: 'model-a',
      })
    })

    it('上次 provider 已禁用时回退到可用的启用 provider', () => {
      ;(cm as any).config.setLastProvider('provider-disabled')
      ;(cm as any).config.setLastModel('old-model')
      vi.spyOn((cm as any).modelManager, 'getProvider').mockReturnValue({
        id: 'provider-disabled',
        enabled: false,
        models: [{ id: 'old-model' }],
      })
      vi.spyOn((cm as any).modelManager, 'getEnabledProviders').mockReturnValue([{
        id: 'provider-enabled',
        enabled: true,
        defaultModel: 'model-enabled',
        models: [{ id: 'model-enabled' }],
      }])

      expect((cm as any).trial.resolveTrialModelSelection()).toEqual({
        providerId: 'provider-enabled',
        modelId: 'model-enabled',
      })
    })

    it('没有启用 provider 时明确失败，不静默产出 0 差异实验', () => {
      vi.spyOn((cm as any).modelManager, 'getEnabledProviders').mockReturnValue([])

      expect(() => (cm as any).trial.resolveTrialModelSelection())
        .toThrow('没有启用的模型 provider')
    })

    it('跳过已启用但未绑定模型的 provider，优先选择可用 provider', () => {
      vi.spyOn((cm as any).modelManager, 'getEnabledProviders').mockReturnValue([
        {
          id: 'provider-empty-default',
          enabled: true,
          models: [],
          updatedAt: 200,
        },
        {
          id: 'provider-benchmark',
          enabled: true,
          defaultModel: 'qwen3.5:9b',
          models: [{ id: 'qwen3.5:9b' }],
          updatedAt: 100,
        },
      ])

      expect((cm as any).trial.resolveTrialModelSelection()).toEqual({
        providerId: 'provider-benchmark',
        modelId: 'qwen3.5:9b',
      })
    })

    it('启用的 provider 都没绑定模型时明确失败', () => {
      vi.spyOn((cm as any).modelManager, 'getEnabledProviders').mockReturnValue([{
        id: 'provider-empty',
        enabled: true,
        models: [],
      }])

      expect(() => (cm as any).trial.resolveTrialModelSelection())
        .toThrow('没有绑定模型')
    })
  })

  describe('placeUserMessage 幂等重试契约', () => {
    it('首次发送用 clientMessageId 作为消息 id 落盘', () => {
      const conv = cm.createConversation({ title: 'idem-new' })
      const msg = (cm as any).placeUserMessage(conv.id, '你好', 'p1', 'm1', 'client-1')
      expect(msg.id).toBe('client-1')
      const conv2 = cm.getConversation(conv.id)!
      expect(conv2.messages.filter(m => m.role === 'user')).toHaveLength(1)
      expect(conv2.messages[0].providerId).toBe('p1')
      expect(conv2.messages[0].modelId).toBe('m1')
    })

    it('重试原地更新模型字段并清理上次失败的 assistant 错误残留', () => {
      const conv = cm.createConversation({ title: 'idem-retry' })
      ;(cm as any).placeUserMessage(conv.id, '你好', 'p1', 'm1', 'client-1')
      const config = (cm as any).config
      config.addMessage(conv.id, {
        id: 'assistant_agent_err1',
        role: 'assistant',
        content: 'agent 执行失败: HTTP 429',
        timestamp: Date.now(),
        status: 'error',
      })

      const updated = (cm as any).placeUserMessage(conv.id, '你好', 'p2', 'm2', 'client-1')
      expect(updated.id).toBe('client-1')
      expect(updated.providerId).toBe('p2')
      expect(updated.modelId).toBe('m2')

      const conv2 = cm.getConversation(conv.id)!
      expect(conv2.messages.filter(m => m.role === 'user')).toHaveLength(1)
      expect(conv2.messages.find(m => m.id === 'assistant_agent_err1')).toBeUndefined()
    })

    it('重试清理只碰 error 状态，正常 assistant 历史不动', () => {
      const conv = cm.createConversation({ title: 'idem-keep' })
      ;(cm as any).placeUserMessage(conv.id, '你好', 'p1', 'm1', 'client-1')
      const config = (cm as any).config
      config.addMessage(conv.id, {
        id: 'assistant_ok',
        role: 'assistant',
        content: '更早的正常答复',
        timestamp: Date.now(),
        status: 'sent',
      })
      config.addMessage(conv.id, {
        id: 'assistant_err',
        role: 'assistant',
        content: '失败残留',
        timestamp: Date.now(),
        status: 'error',
      })

      ;(cm as any).placeUserMessage(conv.id, '你好', 'p2', 'm2', 'client-1')
      const conv2 = cm.getConversation(conv.id)!
      expect(conv2.messages.find(m => m.id === 'assistant_ok')).toBeDefined()
      expect(conv2.messages.find(m => m.id === 'assistant_err')).toBeUndefined()
      expect(conv2.messages.filter(m => m.role === 'user')).toHaveLength(1)
    })

    it('无 clientMessageId 时保持原 user_ 前缀行为', () => {
      const conv = cm.createConversation({ title: 'idem-plain' })
      const msg = (cm as any).placeUserMessage(conv.id, '你好')
      expect(msg.id).toMatch(/^user_/)
    })
  })
})
