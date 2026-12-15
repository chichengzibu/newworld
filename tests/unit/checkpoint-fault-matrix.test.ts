/**
 * New World - P0-7 checkpoint 更严故障矩阵
 *
 * 补足 run-checkpoint.test.ts 未覆盖的故障面:
 *   1. 部分完成工具组恢复(completed 复用 + pending 只执行一次)
 *   2. 混合组(completed 副作用 + started 副作用)→ 阻断且不重复执行
 *   3. checkpoint 钩子全量异常 → pushCkpt 吞掉,run 不受影响(红线)
 *   4. 压缩(atomicWrite)失败 → 事件流追加不受影响,损坏写不截断流
 *   5. 损坏行(截断 JSON / 非法 type)→ skippedCorrupt 计数,恢复链路可用
 *   6. "至少一次"完整窗口: started 标记落盘后钩子全面失效 → 恢复被阻断,
 *      副作用工具全程恰好执行一次
 * ChatManager 层的并发恢复/失败重试/兜底路径见 tests/integration/chat-checkpoint-wiring.test.ts。
 */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'

import {
  appendEvent as mgrAppend,
  readEvents,
  collectForRestore,
  listRecoverableRuns,
  maintainCheckpointStore,
  RUN_CHECKPOINTS_DIRNAME,
} from '../../electron/agent/RunCheckpointManager'
import { LlmAgentBrain } from '../../electron/agent/LlmAgentBrain'
import type { CheckpointPendingToolGroup, RunCheckpointEvent } from '../../electron/agent/LlmAgentBrain'
import type { LlmStreamChunk } from '../../electron/llm/types'
import { activatePermissiveForTest } from '../../tests/unit/auto-confirm'

// ─── 替身面 (与 run-checkpoint.test.ts 同配方) ───
vi.mock('electron', () => ({
  ipcMain: { on: vi.fn(), handle: vi.fn() },
  BrowserWindow: Object.assign(vi.fn(function () {}), { getAllWindows: () => [] }),
  shell: { openExternal: vi.fn() },
  clipboard: { readText: vi.fn(() => ''), writeText: vi.fn() },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => s,
    decryptString: (s: string) => s,
  },
  nativeTheme: { shouldUseDarkColors: false, on: vi.fn() },
}))

// 脚本化 LLM: handler(callIndex) → 块序列 或 'throw'; 缺省 = 单轮 final content
const llm = vi.hoisted(() => ({
  callCount: 0,
  lastMessages: [] as Array<Record<string, any>>,
  handler: null as null | ((callIndex: number) => Array<Record<string, any>> | 'throw'),
}))
vi.mock('../../electron/llm/LlmClient', () => ({
  LlmClient: { getInstance: () => ({
    streamChat: async function* (req: { messages?: Array<{ role: string; content: string }> }): AsyncGenerator<LlmStreamChunk> {
      llm.lastMessages = (req.messages ?? []) as Array<Record<string, any>>
      const n = llm.callCount++
      const action = llm.handler
        ? llm.handler(n)
        : [{ type: 'content', delta: 'resumed', accumulated: { content: 'resumed' } }]
      if (action === 'throw') throw new Error('fault-matrix: mock crash: connection reset')
      for (const chunk of action) yield chunk as unknown as LlmStreamChunk
    },
  }) },
}))

// 原子写故障注入: 默认透传真实现, fail 时抛错 (仅影响 maintainCheckpointStore 的压缩写)
const atomic = vi.hoisted(() => ({ fail: false }))
vi.mock('../../electron/core/atomicWrite', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return {
    ...actual,
    writeFileAtomic: (filePath: string, data: string, opts?: Record<string, unknown>) => {
      if (atomic.fail) throw new Error('fault-matrix: simulated atomic write failure')
      return (actual.writeFileAtomic as (p: string, d: string, o?: Record<string, unknown>) => void)(filePath, data, opts)
    },
  }
})

// ─── 环境 ───
let tmpBase: string

beforeEach(() => {
  activatePermissiveForTest() // 非权限主题: 无限制模式, 工具门不被 RBAC 拦
  tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'newworld-ckpt-fm-'))
  llm.callCount = 0
  llm.lastMessages = []
  llm.handler = null
  atomic.fail = false
})

afterAll(() => { /* mkdtemp 目录随系统 tmp 清理, 不逐一删除 */ })

const dir = (): string => path.join(tmpBase, RUN_CHECKPOINTS_DIRNAME)

function brainTools(): Map<string, unknown> {
  return (LlmAgentBrain.getInstance() as unknown as { tools: Map<string, unknown> }).tools
}

function registerFakeTool(name: string, sideEffect: boolean, execute: (args: Record<string, unknown>) => Promise<{ ok: boolean; result?: string; error?: string }>): void {
  brainTools().set(name, {
    metadata: {
      name,
      description: `test-only ${name}`,
      parametersJson: { type: 'object' },
      requiresPermission: false,
      sideEffect,
    },
    execute,
  })
}

function unregisterFakeTool(name: string): void {
  brainTools().delete(name)
}

interface CallSpec {
  id: string
  name: string
  sideEffect: boolean
  phase: 'pending' | 'started' | 'completed' | 'failed'
  result?: string
}

function multiCallGroup(calls: CallSpec[]): CheckpointPendingToolGroup {
  return {
    iteration: 1,
    assistant: {
      role: 'assistant',
      content: '准备调用工具',
      toolCalls: calls.map((c) => ({ id: c.id, function: { name: c.name, arguments: '{"path":"a.txt"}' } })),
    },
    calls: calls.map((c) => ({
      id: c.id,
      name: c.name,
      arguments: '{"path":"a.txt"}',
      sideEffect: c.sideEffect,
      phase: c.phase,
      ...(c.result !== undefined ? { result: c.result } : {}),
    })),
  }
}

describe('P0-7 checkpoint 故障矩阵: 部分完成工具组', () => {
  it('completed 调用复用结果不重执行, pending 调用恰好执行一次, 两条 tool 消息都进模型上下文', async () => {
    const doneName = 'FaultMatrixDoneTool'
    const pendName = 'FaultMatrixPendingTool'
    const doneExec = vi.fn(async () => ({ ok: true, result: 'should-not-run' }))
    const pendExec = vi.fn(async () => ({ ok: true, result: 'done-2' }))
    registerFakeTool(doneName, true, doneExec)
    registerFakeTool(pendName, true, pendExec)

    try {
      const result = await LlmAgentBrain.getInstance().run('继续半组任务', {
        conversationId: 'conv-fm-partial',
        restoreMessages: [{ role: 'user', content: '写两个文件' }],
        restoreIteration: 1,
        restorePendingToolGroup: multiCallGroup([
          { id: 'call-1', name: doneName, sideEffect: true, phase: 'completed', result: 'done-1' },
          { id: 'call-2', name: pendName, sideEffect: true, phase: 'pending' },
        ]),
        maxIterations: 2,
        preApprovedToolConfirm: true,
      })
      expect(result.content).toBe('resumed')
    } finally {
      unregisterFakeTool(doneName)
      unregisterFakeTool(pendName)
    }

    expect(doneExec, 'completed 调用不得重复执行').not.toHaveBeenCalled()
    expect(pendExec, 'pending 调用恰好执行一次').toHaveBeenCalledTimes(1)
    expect(llm.lastMessages).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'tool', toolCallId: 'call-1', content: 'done-1' }),
      expect.objectContaining({ role: 'tool', toolCallId: 'call-2', content: 'done-2' }),
    ]))
  })

  it('混合组 [completed 副作用, started 副作用] → 阻断恢复, 两个工具都不执行', async () => {
    const aName = 'FaultMatrixMixedDone'
    const bName = 'FaultMatrixMixedStarted'
    const aExec = vi.fn(async () => ({ ok: true, result: 'should-not-run' }))
    const bExec = vi.fn(async () => ({ ok: true, result: 'should-not-run' }))
    registerFakeTool(aName, true, aExec)
    registerFakeTool(bName, true, bExec)

    try {
      await expect(LlmAgentBrain.getInstance().run('恢复混合组', {
        conversationId: 'conv-fm-mixed',
        restoreMessages: [{ role: 'user', content: '写两个文件' }],
        restoreIteration: 1,
        restorePendingToolGroup: multiCallGroup([
          { id: 'call-a', name: aName, sideEffect: true, phase: 'completed', result: 'done-a' },
          { id: 'call-b', name: bName, sideEffect: true, phase: 'started' },
        ]),
        maxIterations: 2,
        preApprovedToolConfirm: true,
      })).rejects.toThrow(/自动恢复已阻止.*FaultMatrixMixedStarted/)
    } finally {
      unregisterFakeTool(aName)
      unregisterFakeTool(bName)
    }

    expect(aExec, '已完成的副作用调用不得重执行').not.toHaveBeenCalled()
    expect(bExec, 'started 副作用调用被阻断').not.toHaveBeenCalled()
  })
})

describe('P0-7 checkpoint 故障矩阵: 钩子与存储故障', () => {
  it('钩子对所有快照抛异常时 run 仍完成 (pushCkpt 吞异常红线, 只读组可重执行)', async () => {
    const readName = 'FaultMatrixReadOnlyTool'
    const readExec = vi.fn(async () => ({ ok: true, result: 'fresh-read' }))
    registerFakeTool(readName, false, readExec)

    try {
      const result = await LlmAgentBrain.getInstance().run('钩子全失效', {
        conversationId: 'conv-fm-hookdown',
        restoreMessages: [{ role: 'user', content: '读文件' }],
        restoreIteration: 1,
        restorePendingToolGroup: multiCallGroup([
          { id: 'call-r', name: readName, sideEffect: false, phase: 'started' },
        ]),
        maxIterations: 2,
        preApprovedToolConfirm: true,
        checkpoint: () => { throw new Error('fault-matrix: hook always fails') },
      })
      expect(result.content).toBe('resumed')
    } finally {
      unregisterFakeTool(readName)
    }

    expect(readExec, '只读 started 调用重置为 pending 后重执行一次').toHaveBeenCalledTimes(1)
  })

  it('压缩写失败: maintainCheckpointStore 抛错, 但 appendEvent 追加不受影响, 事件流不被截断', () => {
    const file = path.join(dir(), 'events.jsonl')
    mgrAppend(dir(), {
      type: 'run.snapshot',
      runId: 'run-pad',
      conversationId: 'conv-pad',
      status: 'running',
      iteration: 1,
      messages: [{ role: 'user', content: 'pad' }],
      toolState: [],
    })
    // 填充到 ≥ 2MiB 触发压缩阈值 (直接批量写盘, 不经 appendEvent 保养)
    const padLine = JSON.stringify({
      type: 'run.status',
      runId: 'run-pad',
      conversationId: 'conv-pad',
      status: 'running',
      reason: 'padding line to push the store over the compaction threshold',
      ts: Date.now(),
    })
    // 一次算好行字节数再 repeat: 原 while + 每轮 Buffer.byteLength 全量重扫累积串
    // 是 O(n²), 共享 runner 负载下 15s 测试超时打不住(ubuntu CI 实测超时)。
    const line = padLine + '\n'
    const filler = line.repeat(Math.ceil((2 * 1024 * 1024 + 1) / Buffer.byteLength(line, 'utf8')))
    fs.appendFileSync(file, filler, 'utf8')
    expect(fs.statSync(file).size).toBeGreaterThanOrEqual(2 * 1024 * 1024)

    atomic.fail = true
    expect(() => maintainCheckpointStore(dir(), { force: true }))
      .toThrow('fault-matrix: simulated atomic write failure')

    // 追加路径: maybeMaintain 吞掉压缩异常, appendFileSync 先行落盘 → 流完整
    mgrAppend(dir(), {
      type: 'run.snapshot',
      runId: 'run-after-fail',
      conversationId: 'conv-pad',
      status: 'interrupted',
      iteration: 2,
      messages: [{ role: 'user', content: 'appended after compaction failure' }],
      toolState: [],
    })
    atomic.fail = false

    const { events, skippedCorrupt } = readEvents(dir())
    expect(skippedCorrupt).toBe(0)
    expect(events.some((ev) => ev.runId === 'run-pad')).toBe(true, '原事件未被截断')
    expect(events[events.length - 1].runId).toBe('run-after-fail')
  })

  it('损坏行: 截断 JSON 与非法 type 计入 skippedCorrupt, 有效事件仍可恢复', () => {
    const target = dir()
    fs.mkdirSync(target, { recursive: true })
    const validSnapshot: RunCheckpointEvent = {
      type: 'run.snapshot',
      runId: 'run-corrupt-matrix',
      conversationId: 'conv-corrupt',
      status: 'running',
      iteration: 1,
      messages: [{ role: 'user', content: '有效快照' }],
      toolState: [],
    }
    const validStatus: RunCheckpointEvent = {
      type: 'run.status',
      runId: 'run-corrupt-matrix',
      conversationId: 'conv-corrupt',
      status: 'interrupted',
      reason: 'simulated crash',
    }
    const lines = [
      JSON.stringify(validSnapshot),
      '{"type":"run.snapshot","runId":"run-corrupt-matrix"', // 截断 JSON
      JSON.stringify({ type: 'not-a-real-type', runId: 'run-corrupt-matrix' }), // 非法 type
      JSON.stringify(validStatus),
    ]
    fs.writeFileSync(path.join(target, 'events.jsonl'), lines.join('\n') + '\n', 'utf8')

    const { events, skippedCorrupt } = readEvents(target)
    expect(skippedCorrupt).toBe(2)
    expect(events).toHaveLength(2)
    expect(events.map((ev) => ev.type)).toEqual(['run.snapshot', 'run.status'])

    const restored = collectForRestore(target, 'run-corrupt-matrix')
    expect(restored?.status).toBe('interrupted')
    expect(restored?.snapshot.messages[0].content).toBe('有效快照')
    expect(listRecoverableRuns(events, 'conv-corrupt')).toEqual([
      expect.objectContaining({ runId: 'run-corrupt-matrix', requiresReconciliation: false }),
    ])
  })
})

describe('P0-7 checkpoint 故障矩阵: 至少一次语义完整窗口', () => {
  it('started 标记落盘后钩子全面失效 → run 崩溃只留下 started 记录, 恢复被阻断, 副作用恰好执行一次', async () => {
    const toolName = 'FaultMatrixAtLeastOnceTool'
    const effects: string[] = []
    registerFakeTool(toolName, true, async () => {
      effects.push(toolName)
      return { ok: true, result: 'written' }
    })

    llm.handler = (n) => {
      if (n === 0) {
        return [
          { type: 'content', delta: '执行写文件。', accumulated: { content: '执行写文件。' } },
          {
            type: 'tool_call',
            toolCall: { id: 'call-aao', function: { name: toolName, arguments: '{"path":"a.txt"}' } },
          },
        ]
      }
      return 'throw'
    }

    const target = dir()
    let durableCount = 0
    try {
      await expect(LlmAgentBrain.getInstance().run('写文件然后崩溃', {
        conversationId: 'conv-fm-aao',
        maxIterations: 3,
        preApprovedToolConfirm: true,
        checkpoint: (ev) => {
          // 只放行副作用前的 started 标记; 其余快照/状态全部抛异常 (被 pushCkpt 吞掉)
          const isStartedMarker = ev.type === 'run.snapshot'
            && ev.pendingToolGroup?.calls?.some((c) => c.phase === 'started')
          if (!isStartedMarker) throw new Error('fault-matrix: hook down')
          mgrAppend(target, ev)
          durableCount++
        },
      })).rejects.toThrow('fault-matrix: mock crash: connection reset')
    } finally {
      llm.handler = null
    }

    expect(effects, '副作用工具恰好执行一次').toHaveLength(1)
    expect(durableCount).toBe(1)

    const { events } = readEvents(target)
    expect(events).toHaveLength(1)
    const snap = events[0]
    expect(snap.type).toBe('run.snapshot')
    if (snap.type !== 'run.snapshot') throw new Error('unreachable')
    expect(snap.status).toBe('running')
    expect(snap.pendingToolGroup?.calls[0]).toMatchObject({ name: toolName, sideEffect: true, phase: 'started' })

    const recoverable = listRecoverableRuns(events, 'conv-fm-aao')
    expect(recoverable).toHaveLength(1)
    expect(recoverable[0].requiresReconciliation).toBe(true)

    // 恢复: started+副作用 → 阻断, 不再执行工具
    await expect(LlmAgentBrain.getInstance().run('恢复至少一次任务', {
      conversationId: 'conv-fm-aao',
      restoreMessages: snap.messages.map((m) => ({ role: m.role, content: m.content })) as Array<{ role: string; content: string }>,
      restoreIteration: snap.iteration,
      restorePendingToolGroup: JSON.parse(JSON.stringify(snap.pendingToolGroup)),
      maxIterations: 2,
      preApprovedToolConfirm: true,
    })).rejects.toThrow(/自动恢复已阻止/)

    expect(effects, '恢复不得再次执行副作用工具').toHaveLength(1)
    unregisterFakeTool(toolName)
  })
})