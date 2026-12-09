import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const USER_DATA = path.join(process.cwd(), `.tmp-chat-checkpoint-${process.pid}`)

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((key: string) => key === 'userData' ? USER_DATA : path.join(USER_DATA, key)),
    getAppPath: () => process.cwd(),
    getVersion: () => '0.0.0-test',
    getName: () => 'new-world-test',
    on: vi.fn(),
    off: vi.fn(),
  },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: { showMessageBox: vi.fn(), showOpenDialog: vi.fn() },
  shell: { openExternal: vi.fn(), openPath: vi.fn() },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (value: string) => value,
    decryptString: (value: Buffer) => value.toString(),
  },
}))

vi.mock('electron-log', () => ({
  default: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    transports: {
      file: { resolvePathFn: vi.fn(), maxSize: 0, format: '' },
      console: { level: 'info' },
    },
  },
}))

vi.mock('../../electron/hermes/HermesAdapter', () => ({
  RECALL_CHAT_MIN_SCORE: 0.1,
  HermesAdapter: {
    getInstance: () => ({
      recall: async () => [],
      store: async () => {},
    }),
  },
}))

vi.mock('../../electron/models/ModelManager', () => ({
  ModelManager: {
    getInstance: () => ({
      getAllProviders: () => [{
        id: 'mock-provider',
        name: 'Mock',
        type: 'openai-compatible',
        enabled: true,
        apiKey: 'test-key',
        baseUrl: 'http://127.0.0.1:9',
      }],
      getProvider: () => ({
        id: 'mock-provider',
        name: 'Mock',
        type: 'openai-compatible',
        enabled: true,
        apiKey: 'test-key',
        baseUrl: 'http://127.0.0.1:9',
      }),
      getActiveModel: () => ({ id: 'mock-model' }),
      listModels: () => [],
      getEnabledProviders: () => [],
    }),
  },
}))

vi.mock('../../electron/learning/SelfLearner', () => ({
  SelfLearner: {
    getInstance: () => ({
      checkAndTrigger: async () => null,
      getPendingProposal: () => null,
      saveSkillFromProposal: () => true,
      observeExecution: vi.fn(),
    }),
  },
}))

vi.mock('../../electron/learning/SkillEffectivenessTracker', () => ({
  SkillEffectivenessTracker: {
    getInstance: () => ({ record: vi.fn() }),
  },
}))

vi.mock('../../electron/learning/AcceptanceLog', () => ({
  AcceptanceLog: {
    getInstance: () => ({ registerRun: vi.fn() }),
  },
}))

vi.mock('../../electron/insight/CostTracker', () => ({
  CostTracker: {
    getInstance: () => ({ recordUsage: vi.fn() }),
  },
}))

import { ChatManager } from '../../electron/chat/ChatManager'
import {
  appendEvent,
  collectForRestore,
  readEvents,
  resolveCheckpointDir,
} from '../../electron/agent/RunCheckpointManager'

describe('ChatManager run checkpoint wiring', () => {
  beforeEach(() => {
    fs.rmSync(USER_DATA, { recursive: true, force: true })
    fs.mkdirSync(USER_DATA, { recursive: true })
    ChatManager.destroy()
  })

  afterEach(() => {
    ChatManager.destroy()
    fs.rmSync(USER_DATA, { recursive: true, force: true })
  })

  it('persists a failed run and resumes from its complete tool messages', async () => {
    const captured: Array<Record<string, unknown>> = []
    let callCount = 0
    const fakeAgent = {
      think: vi.fn(async (ctx: Record<string, any>) => {
        captured.push(ctx)
        callCount++
        if (callCount === 1) {
          const runId = String(ctx.runId)
          const messages = [
            { role: 'system', content: 'system' },
            { role: 'user', content: 'inspect the workspace' },
            {
              role: 'assistant',
              content: '',
              toolCalls: [{
                id: 'call-1',
                function: { name: 'Read', arguments: '{"file_path":"a.txt"}' },
              }],
            },
            { role: 'tool', content: 'file body', toolCallId: 'call-1' },
          ]
          ctx.checkpoint?.({
            type: 'run.snapshot',
            runId,
            conversationId: ctx.conversationId,
            status: 'running',
            iteration: 1,
            messages,
            toolState: [{ name: 'Read', ok: true, durationMs: 3 }],
          })
          ctx.checkpoint?.({
            type: 'run.status',
            runId,
            conversationId: ctx.conversationId,
            status: 'interrupted',
            reason: 'simulated crash',
          })
          throw new Error('simulated crash')
        }
        return {
          payload: {
            text: 'resumed',
            totalTokens: 1,
            iterations: 2,
            runId: ctx.runId,
          },
        }
      }),
      abortRun: vi.fn(() => true),
      listActiveRuns: vi.fn(() => []),
    }

    const cm = ChatManager.getInstance() as any
    const conv = cm.createConversation({
      title: 'checkpoint',
      providerId: 'mock-provider',
      modelId: 'mock-model',
    })
    cm.registerAgent(fakeAgent)

    const failed = await cm.dispatchToAgent(conv.id, 'inspect the workspace', 'ui')
    expect(failed.handled).toBe(false)
    expect(failed.fallbackAllowed).toBe(false)

    const dir = resolveCheckpointDir(USER_DATA)
    const interruptedRun = readEvents(dir).events.find(
      (ev) => ev.type === 'run.status' && ev.status === 'interrupted',
    )
    expect(interruptedRun, 'failed run must be persisted').toBeTruthy()
    expect(collectForRestore(dir, interruptedRun!.runId)?.status).toBe('interrupted')

    await cm.continueGeneration(conv.id)

    expect(captured).toHaveLength(2)
    expect(captured[1].checkpoint).toBeTypeOf('function')
    expect(captured[1].restoreIteration).toBe(1)
    expect(captured[1].restoreMessages).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'assistant' }),
      expect.objectContaining({ role: 'tool', content: 'file body', toolCallId: 'call-1' }),
    ]))
    expect(cm.listRecoverableRuns(conv.id)).toEqual([])

    expect(cm.deleteConversation(conv.id)).toBe(true)
    expect(readEvents(dir).events.some((ev) => ev.conversationId === conv.id)).toBe(false)
  })

  it('refuses to resume a checkpoint that the active agent still owns', async () => {
    const fakeAgent = {
      think: vi.fn(),
      abortRun: vi.fn(() => true),
      listActiveRuns: vi.fn(() => ['run-live']),
    }
    const cm = ChatManager.getInstance() as any
    const conv = cm.createConversation({
      title: 'active run',
      providerId: 'mock-provider',
      modelId: 'mock-model',
    })
    cm.registerAgent(fakeAgent)

    const dir = resolveCheckpointDir(USER_DATA)
    appendEvent(dir, {
      type: 'run.snapshot',
      runId: 'run-live',
      conversationId: conv.id,
      status: 'running',
      iteration: 1,
      messages: [{ role: 'user', content: 'still running' }],
      toolState: [],
    })

    await expect(cm.continueGeneration(conv.id)).rejects.toThrow('不能重复恢复')
    expect(fakeAgent.think).not.toHaveBeenCalled()
  })

  it('passes a pending side-effect tool group to the agent on resume', async () => {
    const captured: Array<Record<string, unknown>> = []
    const fakeAgent = {
      think: vi.fn(async (ctx: Record<string, any>) => {
        captured.push(ctx)
        return {
          payload: {
            text: 'resumed safely',
            totalTokens: 1,
            iterations: 2,
            runId: ctx.runId,
          },
        }
      }),
      abortRun: vi.fn(() => true),
      listActiveRuns: vi.fn(() => []),
    }
    const cm = ChatManager.getInstance() as any
    const conv = cm.createConversation({
      title: 'pending tool restore',
      providerId: 'mock-provider',
      modelId: 'mock-model',
    })
    cm.registerAgent(fakeAgent)

    const dir = resolveCheckpointDir(USER_DATA)
    appendEvent(dir, {
      type: 'run.snapshot',
      runId: 'run-pending-tool',
      conversationId: conv.id,
      status: 'interrupted',
      iteration: 1,
      messages: [
        { role: 'system', content: 'system' },
        { role: 'user', content: 'write the file' },
      ],
      toolState: [],
      pendingToolGroup: {
        iteration: 1,
        assistant: {
          role: 'assistant',
          content: 'writing',
          toolCalls: [{
            id: 'call-pending',
            function: { name: 'Edit', arguments: '{"file_path":"a.txt"}' },
          }],
        },
        calls: [{
          id: 'call-pending',
          name: 'Edit',
          arguments: '{"file_path":"a.txt"}',
          sideEffect: true,
          phase: 'completed',
          result: 'written',
          durationMs: 4,
        }],
      },
    })
    appendEvent(dir, {
      type: 'run.status',
      runId: 'run-pending-tool',
      conversationId: conv.id,
      status: 'interrupted',
      reason: 'test',
    })

    await cm.continueGeneration(conv.id)

    expect(captured).toHaveLength(1)
    expect(captured[0].restorePendingToolGroup).toMatchObject({
      calls: [{
        id: 'call-pending',
        name: 'Edit',
        sideEffect: true,
        phase: 'completed',
        result: 'written',
      }],
    })
    expect(cm.listRecoverableRuns(conv.id)).toEqual([])
  })

  it('marks a checkpoint recovery block as an error instead of a stub reply', async () => {
    const fakeAgent = {
      think: vi.fn(async (ctx: Record<string, any>) => ({
        payload: {
          text: '这次任务没有继续执行，请人工核对实际结果。',
          failed: true,
          errorCode: 'CHECKPOINT_RECOVERY_BLOCKED',
          runId: ctx.runId,
        },
      })),
      abortRun: vi.fn(() => true),
      listActiveRuns: vi.fn(() => []),
    }
    const cm = ChatManager.getInstance() as any
    const conv = cm.createConversation({
      title: 'blocked recovery',
      providerId: 'mock-provider',
      modelId: 'mock-model',
    })
    cm.registerAgent(fakeAgent)

    const result = await cm.dispatchToAgent(conv.id, 'continue', 'ui')
    expect(result.handled).toBe(true)

    const messages = cm.getConversation(conv.id)?.messages ?? []
    const assistant = messages.filter((message: any) => message.role === 'assistant').pop()
    expect(assistant).toMatchObject({
      status: 'error',
      content: expect.stringContaining('没有继续执行'),
    })
  })

  it('lets the user abandon an uncertain side-effect checkpoint without replaying it', () => {
    const cm = ChatManager.getInstance() as any
    const conv = cm.createConversation({
      title: 'uncertain side effect',
      providerId: 'mock-provider',
      modelId: 'mock-model',
    })
    const runId = 'run-uncertain-side-effect'
    const dir = resolveCheckpointDir(USER_DATA)

    appendEvent(dir, {
      type: 'run.snapshot',
      runId,
      conversationId: conv.id,
      status: 'interrupted',
      iteration: 1,
      messages: [
        { role: 'system', content: 'system' },
        { role: 'user', content: 'write the file' },
      ],
      toolState: [],
      pendingToolGroup: {
        iteration: 1,
        assistant: {
          role: 'assistant',
          content: 'writing',
          toolCalls: [{
            id: 'call-uncertain',
            function: { name: 'Edit', arguments: '{"file_path":"a.txt"}' },
          }],
        },
        calls: [{
          id: 'call-uncertain',
          name: 'Edit',
          arguments: '{"file_path":"a.txt"}',
          sideEffect: true,
          phase: 'started',
        }],
      },
    })
    appendEvent(dir, {
      type: 'run.status',
      runId,
      conversationId: conv.id,
      status: 'interrupted',
      reason: 'simulated crash',
    })

    expect(cm.listRecoverableRuns(conv.id)).toEqual([
      expect.objectContaining({ runId, requiresReconciliation: true }),
    ])
    expect(cm.abandonRecoverableRun('wrong-conversation', runId)).toBe(false)
    expect(cm.abandonRecoverableRun(conv.id, runId)).toBe(true)
    expect(cm.listRecoverableRuns(conv.id)).toEqual([])
    expect(collectForRestore(dir, runId)?.status).toBe('abandoned')
    expect(cm.abandonRecoverableRun(conv.id, runId)).toBe(false)
  })

  it('rejects a concurrent second resume of the same checkpoint (double-click guard)', async () => {
    const captured: Array<Record<string, unknown>> = []
    let releaseGate!: () => void
    const gate = new Promise<void>((resolve) => { releaseGate = resolve })
    const fakeAgent = {
      think: vi.fn(async (ctx: Record<string, any>) => {
        captured.push(ctx)
        await gate
        return {
          payload: {
            text: 'resumed',
            totalTokens: 1,
            iterations: 2,
            runId: ctx.runId,
          },
        }
      }),
      abortRun: vi.fn(() => true),
      listActiveRuns: vi.fn(() => []),
    }
    const cm = ChatManager.getInstance() as any
    const conv = cm.createConversation({
      title: 'double resume',
      providerId: 'mock-provider',
      modelId: 'mock-model',
    })
    cm.registerAgent(fakeAgent)

    const dir = resolveCheckpointDir(USER_DATA)
    appendEvent(dir, {
      type: 'run.snapshot',
      runId: 'run-double-resume',
      conversationId: conv.id,
      status: 'running',
      iteration: 1,
      messages: [
        { role: 'system', content: 'system' },
        { role: 'user', content: 'inspect the workspace' },
      ],
      toolState: [],
    })
    appendEvent(dir, {
      type: 'run.status',
      runId: 'run-double-resume',
      conversationId: conv.id,
      status: 'interrupted',
      reason: 'simulated crash',
    })

    // 第一次恢复在 think 处挂起(abort 句柄尚未注册) — 第二次调用必须被恢复锁拦下
    const first = cm.continueGeneration(conv.id)
    await expect(cm.continueGeneration(conv.id)).rejects.toThrow('正在恢复中')
    releaseGate()
    await first

    expect(fakeAgent.think, 'checkpoint 只被恢复一次').toHaveBeenCalledTimes(1)
    expect(cm.listRecoverableRuns(conv.id)).toEqual([])
    const resumeMessages = (cm.getConversation(conv.id)?.messages ?? []).filter(
      (message: any) => message.content === '继续上次未完成的执行',
    )
    expect(resumeMessages).toHaveLength(1)
  })

  it('releases the resume lock after a failed resume so a retry can proceed', async () => {
    let attempt = 0
    const fakeAgent = {
      think: vi.fn(async (ctx: Record<string, any>) => {
        attempt++
        if (attempt === 1) throw new Error('simulated resume failure')
        return {
          payload: {
            text: 'resumed after retry',
            totalTokens: 1,
            iterations: 2,
            runId: ctx.runId,
          },
        }
      }),
      abortRun: vi.fn(() => true),
      listActiveRuns: vi.fn(() => []),
    }
    const cm = ChatManager.getInstance() as any
    const conv = cm.createConversation({
      title: 'resume retry',
      providerId: 'mock-provider',
      modelId: 'mock-model',
    })
    cm.registerAgent(fakeAgent)

    const dir = resolveCheckpointDir(USER_DATA)
    appendEvent(dir, {
      type: 'run.snapshot',
      runId: 'run-failed-resume',
      conversationId: conv.id,
      status: 'running',
      iteration: 1,
      messages: [
        { role: 'system', content: 'system' },
        { role: 'user', content: 'inspect the workspace' },
      ],
      toolState: [],
    })
    appendEvent(dir, {
      type: 'run.status',
      runId: 'run-failed-resume',
      conversationId: conv.id,
      status: 'interrupted',
      reason: 'simulated crash',
    })

    // 第一次续跑内部失败(handled=false) — 锁必须释放, checkpoint 保持可恢复
    await cm.continueGeneration(conv.id)
    expect(fakeAgent.think).toHaveBeenCalledTimes(1)
    expect(cm.listRecoverableRuns(conv.id)).toEqual([
      expect.objectContaining({ runId: 'run-failed-resume' }),
    ])

    // 重试成功 — 至少一次语义: 失败不消耗 checkpoint
    await cm.continueGeneration(conv.id)
    expect(fakeAgent.think).toHaveBeenCalledTimes(2)
    expect(cm.listRecoverableRuns(conv.id)).toEqual([])
  })

  it('falls back to a fresh continue message after a successful resume', async () => {
    const captured: Array<Record<string, any>> = []
    const fakeAgent = {
      think: vi.fn(async (ctx: Record<string, any>) => {
        captured.push(ctx)
        return {
          payload: {
            text: captured.length === 1 ? 'resumed' : 'continued fresh',
            totalTokens: 1,
            iterations: 2,
            runId: ctx.runId,
          },
        }
      }),
      abortRun: vi.fn(() => true),
      listActiveRuns: vi.fn(() => []),
    }
    const cm = ChatManager.getInstance() as any
    const conv = cm.createConversation({
      title: 'resume then fresh',
      providerId: 'mock-provider',
      modelId: 'mock-model',
    })
    cm.registerAgent(fakeAgent)

    const dir = resolveCheckpointDir(USER_DATA)
    appendEvent(dir, {
      type: 'run.snapshot',
      runId: 'run-then-fresh',
      conversationId: conv.id,
      status: 'running',
      iteration: 1,
      messages: [
        { role: 'system', content: 'system' },
        { role: 'user', content: 'inspect the workspace' },
      ],
      toolState: [],
    })
    appendEvent(dir, {
      type: 'run.status',
      runId: 'run-then-fresh',
      conversationId: conv.id,
      status: 'interrupted',
      reason: 'simulated crash',
    })

    await cm.continueGeneration(conv.id)
    expect(cm.listRecoverableRuns(conv.id)).toEqual([])

    // 无 checkpoint 可恢复 → 走新 run 兜底, 不再携带恢复上下文
    await cm.continueGeneration(conv.id)
    expect(captured).toHaveLength(2)
    expect(captured[0].restoreIteration).toBe(1)
    expect(captured[1].restoreIteration).toBeUndefined()
    expect(captured[1].restorePendingToolGroup).toBeUndefined()
    const messages = cm.getConversation(conv.id)?.messages ?? []
    const lastUser = [...messages].reverse().find((message: any) => message.role === 'user')
    expect(lastUser.content).toBe('请继续')
  })
})
