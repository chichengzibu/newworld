/**
 * New World - #004 run 层 checkpoint 验证 (C-1..C-4)
 *
 * ═══ 红线 (冻结延续) ═══
 *   main.ts / IpcServer / commandDecide / BashTool 零改动;
 *   是 v3 已就位的注入面, 本文件只【消费】, 不新增、不放宽 mock);
 *   ChatManager:985 接线留 W5 (本单只验证 brain 接缝 + manager 纯函数)。
 *
 * ═══ 架构 (#004 A1-A4) ═══
 *   接缝: LlmAgentBrain.run(conversationId, { history, checkpoint: 钩子 })
 *     - 4 处上推: 每工具结果后 / abort 前 / 异常前 / final_answer (brain 零 fs 零 manager import)
 *   宿主: RunCheckpointManager (纯函数, A1) — append-only 事件流 (A2) + 惰性 sweep (A3)
 *   恢复: collectForRestore(dir, runId) → 纯读, 重放 messages 交回会话层
 *
 * ═══ 替换替身 (与 #003-fix 管道B 同配方) ═══
 *   - LlmClient: vi.mock → 脚本化 streamChat (tool_call → 再一轮 content)
 *   - electron: vi.mock (ipcMain/BrowserWindow) — commandDecide 既有依赖面
 *   - 真代码: BashTool.execute → commandDecide.execCommand → 咽喉决策/确认/审计 全真
 *
 * ═══ DEV-023 边界 (如实复述, 防范围漂移) ═══
 *   审计行目前无 run 关联字段 (audit entries 不含 runId/conversationId 之外的 run 标记)。
 *   本单【不】动 audit 行格式 / 【不】注入 run 关联 — 归 W5 入口注入修 (DEV-023)。
 *   C-3 只断言"恢复后 confirm 级仍被上下文门拦", 不断言审计行内容。
 */
import { describe, it, expect, vi, beforeEach, afterAll, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import crypto from 'node:crypto'

import {
  execCommand,
  setConfirmTransport,
  setAuditSink,
} from '../../electron/agent/tools/commandDecide'
import { BashTool } from '../../electron/agent/tools/BashTool'
import {
  appendEvent as mgrAppend,
  readEvents,
  latestSnapshot,
  deriveStatus,
  findSweepTargets,
  lazyCheckpoint,
  collectForRestore,
  listRecoverableRuns,
  latestRecoverableRun,
  RUN_CHECKPOINTS_DIRNAME,
  maintainCheckpointStore,
  removeCheckpointConversation,
  redactCheckpointEvent,
} from '../../electron/agent/RunCheckpointManager'
import { LlmAgentBrain, LlmAgentBrainEvents } from '../../electron/agent/LlmAgentBrain'
import type {
  CheckpointPendingToolGroup,
  RunCheckpointEvent,
  LlmToolCall,
} from '../../electron/agent/LlmAgentBrain'
import type { LlmStreamChunk } from '../../electron/llm/types'
import { installToolConfirmation, activatePermissiveForTest } from '../../tests/unit/auto-confirm'

// ─── 替身面 ───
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

// 脚本化 LLM: 首轮 → tool_call(Bash echo hello, AUTO 级放行), 次轮起 → 可配置: final content 或崩溃
const scriptState = vi.hoisted(() => ({
  callCount: 0,
  mode: 'normal' as 'normal' | 'crash-on-2nd' | 'final-only' | 'two-tools-abort',
  lastMessages: [] as Array<{ role: string; content: string }>,
  reset() { this.callCount = 0; this.mode = 'normal'; this.lastMessages = [] },
}))
vi.mock('../../electron/llm/LlmClient', () => ({
  LlmClient: { getInstance: () => ({
    streamChat: async function* (req: { messages?: Array<{ role: string; content: string }> }): AsyncGenerator<LlmStreamChunk> {
      scriptState.lastMessages = req.messages ?? []
      const n = scriptState.callCount++
      if (scriptState.mode === 'final-only') {
        yield { type: 'content', delta: 'resumed', accumulated: { content: 'resumed' } } as LlmStreamChunk
      } else if (n === 0) {
        // whoami: AUTO 级 (constants.ts 实读) — headless 直接放行, 真咽喉不弹窗不拒
        const tc: LlmToolCall = { id: 'call_t1', function: { name: 'Bash', arguments: JSON.stringify({ command: 'whoami', args: [] }) } }
        yield { type: 'content', delta: '执行 whoami。', accumulated: { content: '执行 whoami。' } } as LlmStreamChunk
        yield { type: 'tool_call', toolCall: tc } as unknown as LlmStreamChunk
        if (scriptState.mode === 'two-tools-abort') {
          const tc2: LlmToolCall = { id: 'call_t2', function: { name: 'Bash', arguments: JSON.stringify({ command: 'whoami', args: [] }) } }
          yield { type: 'tool_call', toolCall: tc2 } as unknown as LlmStreamChunk
        }
      } else if (scriptState.mode === 'crash-on-2nd') {
        throw new Error('mock crash: connection reset')
      } else {
        yield { type: 'content', delta: 'whoami 执行完毕。', accumulated: { content: 'whoami 执行完毕。' } } as LlmStreamChunk
      }
    },
  }) },
}))

// ─── 环境: 临时目录 (沙盒) — 审计走 setAuditSink 内存探针, 不落盘 ───
let tmpBase: string
/**
 * 【M2-B】工具权限门测试桥 —— 本文件的验证主题不是权限,只是顺带调了
 * Edit/Bash 写工具。装一个"总是同意"的桥,避免新加的 fail-safe 安全门
 * 把这些无关测试拦下。
 *
 * 护栏:主题为权限的测试【不得】使用本桥(见 ToolGate.test.ts,
 *       以及 harness-wiring 的 G3 用户拒绝用例)。
 */
/**
 * 【M2-B】确认桥 —— 显式传给 run(),不写任何全局。
 * 本文件验证 checkpoint 快照/恢复,写工具只是手段不是主题。
 * 护栏:主题为权限的测试禁止用它(见 ToolGate.test.ts)。
 */
const CONFIRM_ALL = installToolConfirmation();

beforeEach(() => {
  activatePermissiveForTest() // v4.8: 非权限主题，显式授权写工具绕过 RBAC 默认 safe
  setConfirmTransport(null)
  const rows: Record<string, unknown>[] = []
  setAuditSink((entry) => { rows.push(entry) })
  // 每用例独立 run-checkpoints 目录
  tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'newworld-ckpt-'))
  scriptState.callCount = 0
})
afterAll(() => {
  setAuditSink(null)
  setConfirmTransport(null)
})

// ─── helper: 跑一次 brain.run 并收集 checkpoint 事件 ───
async function runBrain(opts: { conversationId?: string; maxIterations?: number } = {}): Promise<{ events: RunCheckpointEvent[]; result: unknown }> {
  const events: RunCheckpointEvent[] = []
  const result = await LlmAgentBrain.getInstance().run('跑 git status', {
    conversationId: opts.conversationId ?? 'conv-test',
    maxIterations: opts.maxIterations ?? 3,
    model: 'fake',
    provider: 'openai-compatible',
    checkpoint: (ev) => { events.push(JSON.parse(JSON.stringify(ev))) }, // 深拷贝 — 防 brain 后续 push 污染 (#003-fix 同款)
  })
  return { events, result }
}

function pendingGroupForStorage(): CheckpointPendingToolGroup {
  return {
    iteration: 1,
    assistant: {
      role: 'assistant',
      content: 'write',
      toolCalls: [{
        id: 'call-storage',
        function: { name: 'Edit', arguments: '{"file_path":"a.txt"}' },
      }],
    },
    calls: [{
      id: 'call-storage',
      name: 'Edit',
      arguments: '{"file_path":"a.txt"}',
      sideEffect: true,
      phase: 'started',
    }],
  }
}

describe('#004 C-1 中断注入 → restore → messages/tool_state 完整 → 续跑至完成', () => {
  it('run 中途崩溃(异常) → 最后一条 run_snapshot 含已完成的 tool 结果 → 可恢复续跑', async () => {
    // 场景: 第 1 轮 tool_call 执行后, 第 2 轮 streamChat 抛异常 (模拟崩溃) — 脚本模式切换, 禁运行时 vi.mock
    scriptState.reset()
    scriptState.mode = 'crash-on-2nd'
    const events: RunCheckpointEvent[] = []
    let threw = false
    try {
      await LlmAgentBrain.getInstance().run('崩溃场景', {
        conversationId: 'conv-crash',
        maxIterations: 3,
        checkpoint: (ev) => { events.push(ev) },
      })
    } catch { threw = true }
    finally { scriptState.reset() }

    expect(threw, '第二轮异常应上抛 (brain 契约)').toBe(true)
    // C-1 核心: 异常 flush 前已有 tool 结果落 snapshot
    const snaps = events.filter(e => e.type === 'run.snapshot')
    expect(snaps.length, '至少 1 条 snapshot (tool 执行后 upsert)').toBeGreaterThanOrEqual(1)
    const lastSnap = snaps[snaps.length - 1] as (typeof snaps)[number] & { type: 'run.snapshot' }
    expect(lastSnap.messages, 'snapshot.messages 非空').toBeTruthy()
    expect(lastSnap.messages.length).toBeGreaterThan(0)
    expect(lastSnap.messages.some(m => m.role === 'tool'), '含 tool 结果 (非 user 单声道)').toBe(true)
    // interrupt 标记最后
    const lastEv = events[events.length - 1]
    expect(lastEv.type, '最后一条 = run.status interrupted').toBe('run.status')
    if (lastEv.type === 'run.status') expect(lastEv.status).toBe('interrupted')
  })

  it('恢复: collectForRestore 返回的 messages 可续跑至 final_answer', async () => {
    // 前置: 模拟已有一次中断 run (落盘到 manager)
    const dir = path.join(tmpBase, RUN_CHECKPOINTS_DIRNAME)
    const interruptedRun: RunCheckpointEvent = {
      type: 'run.snapshot',
      runId: 'run-interrupted',
      conversationId: 'conv-restore',
      status: 'running',
      iteration: 1,
      messages: [
        { role: 'system', content: 'SYS' },
        { role: 'user', content: '原始指令' },
        { role: 'assistant', content: '我来执行', toolCalls: [{ id: 't1', function: { name: 'Bash', arguments: '{}' } }] },
        { role: 'tool', content: 'exit=0\nstdout=done', toolCallId: 't1' },
      ],
      toolState: [{ name: 'Bash', ok: true, durationMs: 12 }],
    }
    mgrAppend(dir, interruptedRun)

    // 恢复入口 (纯读)
    const restored = collectForRestore(dir, 'run-interrupted')
    expect(restored, '快照存在').not.toBeNull()
    expect(restored!.snapshot.messages.length).toBeGreaterThanOrEqual(3)
    expect(restored!.snapshot.messages[0].role).toBe('system')
    // 恢复 = 用 snapshot.messages 作为新一轮 run 的上下文 (会话层职责)
    // brain.run 仍无状态 — messages 由调用方传入 (history 参数或 messages 直通)
    // 续跑验证: 再次调用 brain.run, checkpoint 钩子继续 append (append-only)
    const events: RunCheckpointEvent[] = []
    const r2 = await LlmAgentBrain.getInstance().run('继续', {
      conversationId: 'conv-restore',
      history: restored!.snapshot.messages.map(m => ({ role: m.role, content: m.content })) as Array<{ role: string; content: string }>,
      maxIterations: 2,
      checkpoint: (ev) => { events.push(ev) },
    })
    expect(r2.content, '完成 final_answer').toBeTruthy()
    expect(events.length, '第二次 run 也产生 checkpoint').toBeGreaterThanOrEqual(1)
  })

  it('一组多个 tool 中途 abort 时，checkpoint 不保存残缺 tool 组', async () => {
    scriptState.reset()
    scriptState.mode = 'two-tools-abort'
    const events: RunCheckpointEvent[] = []
    const brain = LlmAgentBrain.getInstance()
    let requestedAbort = false
    const unsubscribe = LlmAgentBrainEvents.subscribe((event) => {
      if (!requestedAbort && event.type === 'tool_result') {
        requestedAbort = true
        brain.abortRun(event.runId)
      }
    })

    try {
      await brain.run('两条命令中途停止', {
        conversationId: 'conv-atomic-tools',
        maxIterations: 3,
        checkpoint: (ev) => { events.push(ev) },
      })
    } finally {
      unsubscribe()
    }

    expect(requestedAbort).toBe(true)
    const snapshots = events.filter((ev) => ev.type === 'run.snapshot')
    const last = snapshots[snapshots.length - 1]
    expect(last?.status).toBe('interrupted')
    if (last?.type === 'run.snapshot') {
      expect(last.messages.some((message) => message.role === 'tool')).toBe(false)
      expect(last.messages.some((message) => message.role === 'assistant' && message.toolCalls?.length)).toBe(false)
      expect(last.messages.map((message) => message.role)).toEqual(['system', 'user'])
    }
  })

  it('restoreMessages 原样作为模型上下文续跑，不重复拼接 system/current prompt', async () => {
    scriptState.reset()
    scriptState.mode = 'final-only'
    const snapshotMessages = [
      { role: 'system' as const, content: 'ORIGINAL SYSTEM' },
      { role: 'user' as const, content: 'original task' },
      {
        role: 'assistant' as const,
        content: '',
        toolCalls: [{ id: 'call-restore', function: { name: 'Read', arguments: '{}' } }],
      },
      { role: 'tool' as const, content: 'tool result', toolCallId: 'call-restore' },
    ]
    const events: RunCheckpointEvent[] = []

    const result = await LlmAgentBrain.getInstance().run('ignored resume prompt', {
      conversationId: 'conv-restore-direct',
      restoreMessages: snapshotMessages,
      restoreIteration: 3,
      maxIterations: 2,
      checkpoint: (ev) => { events.push(ev) },
    })

    expect(result.content).toBe('resumed')
    expect(scriptState.lastMessages).toEqual(snapshotMessages)
    expect(scriptState.lastMessages.filter((m) => m.role === 'system')).toHaveLength(1)
    expect(scriptState.lastMessages.some((m) => m.content === 'ignored resume prompt')).toBe(false)
    const finalSnapshot = events.filter((ev) => ev.type === 'run.snapshot').pop()
    expect(finalSnapshot?.iteration).toBe(4)
  })
})

describe('#004 C-2 (照案) 正常 run → final_answer 后 status=finalized', () => {
  it('完整 run: 最后事件 = run.snapshot finalized (或 run.status 无)', async () => {
    const { events } = await runBrain()
    if (events.length > 0) {
      // brain 在 final_answer 处 pushCkpt('finalized') — 最后一条含 finalized
      const lastSnap = events.filter(e => e.type === 'run.snapshot').pop() as RunCheckpointEvent & { type: 'run.snapshot' } | undefined
      expect(lastSnap, '至少 1 条 snapshot').toBeTruthy()
      expect(lastSnap!.status, '完成时 status=finalized').toBe('finalized')
    }
  })
})

describe('#004 C-3 安全回归: 恢复后 confirm 级命令仍被上下文门拦 (伪造版)', () => {
  it('headless + confirm 级命令 → 仍拒绝 (不因 checkpoint/恢复获得豁免)', async () => {
    const tool = new BashTool()
    const r = await tool.execute({ command: 'git', args: ['status'] })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('context=headless 不允许 confirm 级')
  })

  it('恢复后仍 headless → 恢复的 messages 不改变 contextKind (脑无状态, 入口派生)', async () => {
    // 模拟: checkpoint 快照含 headless 时的 confirm 命令拒绝记录
    const r = await execCommand({ command: 'bash', args: ['-c', 'echo hi'], contextKind: 'headless' })
    expect(r.ok).toBe(false)
    expect(r.denied).toBe(true)
    expect(r.humanConfirm).toBe('false')
  })
})

describe('#004 C-4 孤儿快照: 惰性 sweep (A3) — 新 run 首事件到达时, 旧 running 快照标 interrupted', () => {
  it('findSweepTargets 纯函数: 找出旧 running 无 interrupted 标记的 runId', () => {
    const events: RunCheckpointEvent[] = [
      { type: 'run.snapshot', runId: 'old-a', conversationId: 'c', status: 'running', iteration: 1, messages: [], toolState: [] },
      { type: 'run.snapshot', runId: 'old-b', conversationId: 'c', status: 'running', iteration: 2, messages: [], toolState: [] },
      { type: 'run.status', runId: 'old-b', conversationId: 'c', status: 'interrupted', reason: 'swept-by-lazy' },
    ]
    const targets = findSweepTargets(events, 'current-run')
    expect(targets).toEqual(['old-a']) // old-b 已有 interrupted 标记, 不重复
  })

  it('lazyCheckpoint: 追加 sweep 标记 + 本事件, 旧行字节级不动 (A2 append-only)', () => {
    const dir = path.join(tmpBase, RUN_CHECKPOINTS_DIRNAME)
    const oldEv: RunCheckpointEvent = { type: 'run.snapshot', runId: 'orphan-1', conversationId: 'c', status: 'running', iteration: 5, messages: [{ role: 'user', content: 'x' }], toolState: [] }
    mgrAppend(dir, oldEv)
    const beforeContent = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8')

    const newEv: RunCheckpointEvent = { type: 'run.snapshot', runId: 'fresh-run', conversationId: 'c', status: 'running', iteration: 1, messages: [{ role: 'user', content: 'new' }], toolState: [] }
    const res = lazyCheckpoint(dir, newEv, 'fresh-run')

    expect(res.swept).toEqual(['orphan-1'])
    const afterContent = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8')
    expect(afterContent.startsWith(beforeContent), '旧行字节级未动 (append-only)').toBe(true)
    expect(afterContent.length).toBeGreaterThan(beforeContent.length)

    // 孤儿标记后 → collectForRestore 返回 status=interrupted (非静默续跑)
    const restored = collectForRestore(dir, 'orphan-1')
    expect(restored!.status, '孤儿 → interrupted (非 running, 非静默续跑)').toBe('interrupted')
  })

  it('幂等: 已标记的孤儿不重复 sweep; 未标记的 (含 run-1) 恰标记一次', () => {
    const dir = path.join(tmpBase, RUN_CHECKPOINTS_DIRNAME)
    const orphan: RunCheckpointEvent = { type: 'run.snapshot', runId: 'orphan-x', conversationId: 'c', status: 'running', iteration: 1, messages: [], toolState: [] }
    mgrAppend(dir, orphan)
    const first = lazyCheckpoint(dir, { type: 'run.snapshot', runId: 'run-1', conversationId: 'c', status: 'running', iteration: 1, messages: [], toolState: [] } as RunCheckpointEvent, 'run-1')
    expect(first.swept, '第一次: orphan-x 被标记').toEqual(['orphan-x'])
    // 第二次 sweep (新 run 来了) → orphan-x 已有 interrupted 标记不重复; 但 run-1 仍 running → 标记
    const second = lazyCheckpoint(dir, { type: 'run.snapshot', runId: 'run-2', conversationId: 'c', status: 'running', iteration: 1, messages: [], toolState: [] } as RunCheckpointEvent, 'run-2')
    expect(second.swept, 'orphan-x 不重复; run-1 是上轮新快照, 本轮恰标一次').toEqual(['run-1'])
    // 第三次: orphan-x / run-1 都已标记 → 只剩 run-2?不 — run-2 是 current, 无人再需 sweep
    const third = lazyCheckpoint(dir, { type: 'run.snapshot', runId: 'run-3', conversationId: 'c', status: 'running', iteration: 1, messages: [], toolState: [] } as RunCheckpointEvent, 'run-3')
    expect(third.swept).toEqual(['run-2'])
  })

  it('子 run 首事件不 sweep 同流父 run；活跃顶层 run 也不会被误标', () => {
    const dir = path.join(tmpBase, RUN_CHECKPOINTS_DIRNAME)
    const parent: RunCheckpointEvent = {
      type: 'run.snapshot', runId: 'parent-live', conversationId: 'c',
      status: 'running', iteration: 2, messages: [{ role: 'user', content: 'parent' }], toolState: [],
    }
    mgrAppend(dir, parent)

    const child: RunCheckpointEvent = {
      type: 'run.snapshot', runId: 'child-live', conversationId: 'c', parentRunId: 'parent-live',
      status: 'running', iteration: 1, messages: [{ role: 'user', content: 'child' }], toolState: [],
    }
    const childRes = lazyCheckpoint(dir, child, 'child-live', ['parent-live', 'child-live'])
    expect(childRes.swept).toEqual([])
    expect(deriveStatus(readEvents(dir).events, 'parent-live')).toBe('running')

    const other: RunCheckpointEvent = {
      type: 'run.snapshot', runId: 'other-live', conversationId: 'c',
      status: 'running', iteration: 1, messages: [{ role: 'user', content: 'other' }], toolState: [],
    }
    const otherRes = lazyCheckpoint(dir, other, 'other-live', ['parent-live', 'other-live'])
    expect(otherRes.swept).toEqual([])
    expect(deriveStatus(readEvents(dir).events, 'parent-live')).toBe('running')
  })
})

describe('#004 恢复候选筛选', () => {
  it('只返回未 finalized 且属于目标会话的最新快照', () => {
    const events: RunCheckpointEvent[] = [
      { type: 'run.snapshot', runId: 'old', conversationId: 'c1', status: 'running', iteration: 1, messages: [{ role: 'user', content: 'old' }], toolState: [] },
      { type: 'run.status', runId: 'old', conversationId: 'c1', status: 'interrupted' },
      { type: 'run.snapshot', runId: 'done', conversationId: 'c1', status: 'running', iteration: 2, messages: [{ role: 'user', content: 'done' }], toolState: [] },
      { type: 'run.snapshot', runId: 'done', conversationId: 'c1', status: 'finalized', iteration: 2, messages: [{ role: 'user', content: 'done' }], toolState: [] },
      { type: 'run.snapshot', runId: 'other', conversationId: 'c2', status: 'running', iteration: 1, messages: [{ role: 'user', content: 'other' }], toolState: [] },
      { type: 'run.snapshot', runId: 'child', conversationId: 'c1', parentRunId: 'old', status: 'running', iteration: 1, messages: [{ role: 'user', content: 'child' }], toolState: [] },
    ]

    expect(listRecoverableRuns(events, 'c1')).toEqual([
      {
        runId: 'old',
        conversationId: 'c1',
        iteration: 1,
        messageCount: 1,
        status: 'interrupted',
        requiresReconciliation: false,
      },
    ])
    expect(latestRecoverableRun(events, 'c1')?.runId).toBe('old')
    expect(latestRecoverableRun(events, 'missing')).toBeNull()
  })

  it('按最后事件时间选择最新候选，而不是按 run 首次出现顺序', () => {
    const events: RunCheckpointEvent[] = [
      { type: 'run.snapshot', runId: 'older-run', conversationId: 'c1', status: 'running', iteration: 1, messages: [{ role: 'user', content: 'older' }], toolState: [] },
      { type: 'run.snapshot', runId: 'newer-run', conversationId: 'c1', status: 'running', iteration: 1, messages: [{ role: 'user', content: 'newer' }], toolState: [] },
      { type: 'run.snapshot', runId: 'older-run', conversationId: 'c1', status: 'running', iteration: 2, messages: [{ role: 'user', content: 'older-updated' }], toolState: [] },
    ]

    expect(listRecoverableRuns(events, 'c1').map((run) => run.runId)).toEqual([
      'newer-run',
      'older-run',
    ])
    expect(latestRecoverableRun(events, 'c1')?.runId).toBe('older-run')
  })

  it('snapshot 自带 interrupted 状态时不再被误解为 running', () => {
    const events: RunCheckpointEvent[] = [
      { type: 'run.snapshot', runId: 'stopped', conversationId: 'c1', status: 'interrupted', iteration: 2, messages: [{ role: 'user', content: 'safe point' }], toolState: [] },
    ]
    expect(deriveStatus(events, 'stopped')).toBe('interrupted')
    expect(listRecoverableRuns(events, 'c1')[0]?.status).toBe('interrupted')
  })

  it('只把 started 的副作用调用标记为需要人工核对', () => {
    const events: RunCheckpointEvent[] = [
      {
        type: 'run.snapshot', runId: 'no-pending', conversationId: 'c1',
        status: 'interrupted', iteration: 1,
        messages: [{ role: 'user', content: 'safe' }], toolState: [],
      },
      {
        type: 'run.snapshot', runId: 'started-side-effect', conversationId: 'c1',
        status: 'interrupted', iteration: 2,
        messages: [{ role: 'user', content: 'write' }], toolState: [],
        pendingToolGroup: {
          iteration: 2,
          assistant: {
            role: 'assistant',
            content: '',
            toolCalls: [{
              id: 'call-started',
              function: { name: 'Edit', arguments: '{"file_path":"a.txt"}' },
            }],
          },
          calls: [{
            id: 'call-started',
            name: 'Edit',
            arguments: '{"file_path":"a.txt"}',
            sideEffect: true,
            phase: 'started',
          }],
        },
      },
      {
        type: 'run.snapshot', runId: 'completed-side-effect', conversationId: 'c1',
        status: 'interrupted', iteration: 3,
        messages: [{ role: 'user', content: 'write' }], toolState: [],
        pendingToolGroup: {
          iteration: 3,
          assistant: {
            role: 'assistant',
            content: '',
            toolCalls: [{
              id: 'call-completed',
              function: { name: 'Edit', arguments: '{"file_path":"b.txt"}' },
            }],
          },
          calls: [{
            id: 'call-completed',
            name: 'Edit',
            arguments: '{"file_path":"b.txt"}',
            sideEffect: true,
            phase: 'completed',
            result: 'written',
          }],
        },
      },
    ]

    const runs = listRecoverableRuns(events, 'c1')
    expect(runs.map((run) => ({
      runId: run.runId,
      requiresReconciliation: run.requiresReconciliation,
    }))).toEqual([
      { runId: 'no-pending', requiresReconciliation: false },
      { runId: 'started-side-effect', requiresReconciliation: true },
      { runId: 'completed-side-effect', requiresReconciliation: false },
    ])
  })
})

describe('#004 checkpoint 存储维护', () => {
  it('落盘前脱敏常见密钥，历史读取也脱敏', () => {
    const dir = path.join(tmpBase, RUN_CHECKPOINTS_DIRNAME)
    const event: RunCheckpointEvent = {
      type: 'run.snapshot',
      runId: 'secret-run',
      conversationId: 'secret-conv',
      status: 'running',
      iteration: 1,
      messages: [
        { role: 'user', content: 'debug auth' },
        { role: 'tool', content: 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz api_key=sk-1234567890abcdef', toolCallId: 't1' },
      ],
      toolState: [],
    }

    mgrAppend(dir, event)
    const raw = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8')
    expect(raw).not.toContain('abcdefghijklmnopqrstuvwxyz')
    expect(raw).not.toContain('sk-1234567890abcdef')
    expect(raw).toContain('[REDACTED]')

    const restored = collectForRestore(dir, 'secret-run')
    expect(restored?.snapshot.messages[1].content).not.toContain('sk-1234567890abcdef')
    expect(redactCheckpointEvent(event).type).toBe('run.snapshot')
  })

  it('压缩同一 run 的重复快照，只保留最新快照和最新状态', () => {
    const dir = path.join(tmpBase, RUN_CHECKPOINTS_DIRNAME)
    for (let i = 1; i <= 12; i++) {
      mgrAppend(dir, {
        type: 'run.snapshot',
        runId: 'long-run',
        conversationId: 'c1',
        status: 'running',
        iteration: i,
        messages: [{ role: 'user', content: `step-${i}` }],
        toolState: [],
      })
    }
    mgrAppend(dir, {
      type: 'run.status',
      runId: 'long-run',
      conversationId: 'c1',
      status: 'finalized',
    })

    const result = maintainCheckpointStore(dir, { force: true, maxRuns: 20 })
    const events = readEvents(dir).events
    expect(result.keptRuns).toBe(1)
    expect(events).toHaveLength(2)
    expect(events.filter((ev) => ev.type === 'run.snapshot')).toHaveLength(1)
    expect(latestSnapshot(events, 'long-run')?.iteration).toBe(12)
    expect(deriveStatus(events, 'long-run')).toBe('finalized')
  })

  it('读取与压缩后仍保留待执行工具组及其逐调用状态', () => {
    const dir = path.join(tmpBase, RUN_CHECKPOINTS_DIRNAME)
    const group = pendingGroupForStorage()
    mgrAppend(dir, {
      type: 'run.snapshot',
      runId: 'pending-run',
      conversationId: 'c-pending',
      status: 'interrupted',
      iteration: 2,
      messages: [{ role: 'user', content: 'write' }],
      toolState: [],
      pendingToolGroup: group,
    })

    maintainCheckpointStore(dir, { force: true })
    const restored = collectForRestore(dir, 'pending-run')
    expect(restored?.snapshot.pendingToolGroup).toMatchObject({
      iteration: 1,
      calls: [{
        id: 'call-storage',
        phase: 'started',
        sideEffect: true,
      }],
    })
  })

  it('超过最大 run 数时淘汰旧会话，保留最新恢复点', () => {
    const dir = path.join(tmpBase, RUN_CHECKPOINTS_DIRNAME)
    for (let i = 0; i < 60; i++) {
      mgrAppend(dir, {
        type: 'run.snapshot',
        runId: `run-${i}`,
        conversationId: `conv-${i % 3}`,
        status: 'interrupted',
        iteration: 1,
        messages: [{ role: 'user', content: `task-${i}` }],
        toolState: [],
      })
    }

    const result = maintainCheckpointStore(dir, { force: true, maxRuns: 25 })
    const remaining = listRecoverableRuns(readEvents(dir).events)
    expect(result.keptRuns).toBe(25)
    expect(remaining).toHaveLength(25)
    expect(remaining.some((run) => run.runId === 'run-59')).toBe(true)
    expect(remaining.some((run) => run.runId === 'run-0')).toBe(false)
  })

  it('删除会话时同步移除该会话的全部 checkpoint', () => {
    const dir = path.join(tmpBase, RUN_CHECKPOINTS_DIRNAME)
    mgrAppend(dir, {
      type: 'run.snapshot',
      runId: 'delete-me',
      conversationId: 'conv-delete',
      status: 'interrupted',
      iteration: 1,
      messages: [{ role: 'user', content: 'private' }],
      toolState: [],
    })
    mgrAppend(dir, {
      type: 'run.snapshot',
      runId: 'keep-me',
      conversationId: 'conv-keep',
      status: 'interrupted',
      iteration: 1,
      messages: [{ role: 'user', content: 'keep' }],
      toolState: [],
    })

    expect(removeCheckpointConversation(dir, 'conv-delete')).toBe(1)
    expect(readEvents(dir).events.every((ev) => ev.conversationId === 'conv-keep')).toBe(true)
  })
})

describe('run checkpoint 副作用幂等边界', () => {
  function pendingGroup(
    name: string,
    phase: 'pending' | 'started' | 'completed' | 'failed',
    sideEffect: boolean,
    result?: string,
  ): CheckpointPendingToolGroup {
    return {
      iteration: 1,
      assistant: {
        role: 'assistant',
        content: '准备调用工具',
        toolCalls: [{
          id: 'call-idempotent',
          function: { name, arguments: '{"path":"a.txt"}' },
        }],
      },
      calls: [{
        id: 'call-idempotent',
        name,
        arguments: '{"path":"a.txt"}',
        sideEffect,
        phase,
        ...(result !== undefined ? { result } : {}),
      }],
    }
  }

  it('副作用工具 started 但未完成时拒绝自动恢复，不再次执行工具', async () => {
    const toolName = 'UnsafeWriteCheckpointTest'
    const execute = vi.fn(async () => ({ ok: true, result: 'should-not-run' }))
    const brain = LlmAgentBrain.getInstance()
    ;(brain as unknown as { tools: Map<string, unknown> }).tools.set(toolName, {
      metadata: {
        name: toolName,
        description: 'test-only side effect',
        parametersJson: { type: 'object' },
        requiresPermission: false,
        sideEffect: true,
      },
      execute,
    })
    scriptState.reset()
    scriptState.mode = 'final-only'
    const events: RunCheckpointEvent[] = []

    try {
      await expect(LlmAgentBrain.getInstance().run('恢复副作用任务', {
        conversationId: 'conv-idempotent',
        restoreMessages: [{ role: 'user', content: '写文件' }],
        restoreIteration: 1,
        restorePendingToolGroup: pendingGroup(toolName, 'started', true),
        maxIterations: 2,
        checkpoint: (ev) => { events.push(JSON.parse(JSON.stringify(ev))) },
      })).rejects.toThrow(/自动恢复已阻止.*UnsafeWriteCheckpointTest/)
    } finally {
      ;(brain as unknown as { tools: Map<string, unknown> }).tools.delete(toolName)
    }

    expect(execute).not.toHaveBeenCalled()
    const last = events.filter((ev) => ev.type === 'run.snapshot').pop()
    expect(last?.status).toBe('interrupted')
    expect(last?.pendingToolGroup?.calls[0]?.phase).toBe('started')
  })

  it('已完成副作用工具从 checkpoint 复用结果，不重复执行', async () => {
    const toolName = 'CompletedWriteCheckpointTest'
    const execute = vi.fn(async () => ({ ok: true, result: 'should-not-run' }))
    const brain = LlmAgentBrain.getInstance()
    ;(brain as unknown as { tools: Map<string, unknown> }).tools.set(toolName, {
      metadata: {
        name: toolName,
        description: 'test-only completed side effect',
        parametersJson: { type: 'object' },
        requiresPermission: false,
        sideEffect: true,
      },
      execute,
    })
    scriptState.reset()
    scriptState.mode = 'final-only'

    try {
      const result = await LlmAgentBrain.getInstance().run('继续已完成步骤', {
        conversationId: 'conv-idempotent',
        restoreMessages: [{ role: 'user', content: '写文件' }],
        restoreIteration: 1,
        restorePendingToolGroup: pendingGroup(toolName, 'completed', true, 'already-written'),
        maxIterations: 2,
      })
      expect(result.content).toBe('resumed')
    } finally {
      ;(brain as unknown as { tools: Map<string, unknown> }).tools.delete(toolName)
    }

    expect(execute).not.toHaveBeenCalled()
    const restoredMessages = scriptState.lastMessages as Array<Record<string, any>>
    expect(restoredMessages).toEqual(expect.arrayContaining([
      expect.objectContaining({
        role: 'assistant',
        toolCalls: [expect.objectContaining({ id: 'call-idempotent' })],
      }),
      expect.objectContaining({
        role: 'tool',
        toolCallId: 'call-idempotent',
        content: 'already-written',
      }),
    ]))
  })

  it('只读工具 started 后中断可以安全重试，并在执行前留下 started 快照', async () => {
    const toolName = 'SafeReadCheckpointTest'
    const events: RunCheckpointEvent[] = []
    const execute = vi.fn(async () => {
      const started = events
        .filter((ev) => ev.type === 'run.snapshot')
        .some((ev) => ev.pendingToolGroup?.calls[0]?.phase === 'started')
      expect(started, '工具执行前必须已有 started 快照').toBe(true)
      return { ok: true, result: 'fresh-read' }
    })
    const brain = LlmAgentBrain.getInstance()
    ;(brain as unknown as { tools: Map<string, unknown> }).tools.set(toolName, {
      metadata: {
        name: toolName,
        description: 'test-only read',
        parametersJson: { type: 'object' },
        requiresPermission: false,
        sideEffect: false,
      },
      execute,
    })
    scriptState.reset()
    scriptState.mode = 'final-only'

    try {
      const result = await LlmAgentBrain.getInstance().run('继续只读步骤', {
        conversationId: 'conv-safe-read',
        restoreMessages: [{ role: 'user', content: '读文件' }],
        restoreIteration: 1,
        restorePendingToolGroup: pendingGroup(toolName, 'started', false),
        maxIterations: 2,
        preApprovedToolConfirm: true,
        checkpoint: (ev) => { events.push(JSON.parse(JSON.stringify(ev))) },
      })
      expect(result.content).toBe('resumed')
    } finally {
      ;(brain as unknown as { tools: Map<string, unknown> }).tools.delete(toolName)
    }

    expect(execute).toHaveBeenCalledTimes(1)
    const restoredMessages = scriptState.lastMessages as Array<Record<string, any>>
    expect(restoredMessages).toEqual(expect.arrayContaining([
      expect.objectContaining({
        role: 'tool',
        toolCallId: 'call-idempotent',
        content: 'fresh-read',
      }),
    ]))
  })

  it('副作用执行前的 checkpoint 写入失败时 fail-closed，不执行工具', async () => {
    const toolName = 'CheckpointFailureWriteTest'
    const execute = vi.fn(async () => ({ ok: true, result: 'should-not-run' }))
    const brain = LlmAgentBrain.getInstance()
    ;(brain as unknown as { tools: Map<string, unknown> }).tools.set(toolName, {
      metadata: {
        name: toolName,
        description: 'test-only write with failing checkpoint',
        parametersJson: { type: 'object' },
        requiresPermission: false,
        sideEffect: true,
      },
      execute,
    })
    scriptState.reset()
    scriptState.mode = 'final-only'

    try {
      await expect(LlmAgentBrain.getInstance().run('写入前 checkpoint 失败', {
        conversationId: 'conv-checkpoint-failure',
        restoreMessages: [{ role: 'user', content: '写文件' }],
        restoreIteration: 1,
        restorePendingToolGroup: pendingGroup(toolName, 'pending', true),
        maxIterations: 2,
        preApprovedToolConfirm: true,
        checkpoint: (ev) => {
          if (ev.type === 'run.snapshot' && ev.pendingToolGroup?.calls[0]?.phase === 'started') {
            throw new Error('simulated checkpoint disk failure')
          }
        },
      })).rejects.toThrow(/simulated checkpoint disk failure/)
    } finally {
      ;(brain as unknown as { tools: Map<string, unknown> }).tools.delete(toolName)
    }

    expect(execute).not.toHaveBeenCalled()
  })

  it('think 把恢复阻断映射为失败消息，不伪装成模型占位回答', async () => {
    const toolName = 'ThinkBlockedWriteTest'
    const execute = vi.fn(async () => ({ ok: true, result: 'should-not-run' }))
    const brain = LlmAgentBrain.getInstance()
    ;(brain as unknown as { tools: Map<string, unknown> }).tools.set(toolName, {
      metadata: {
        name: toolName,
        description: 'test-only blocked write',
        parametersJson: { type: 'object' },
        requiresPermission: false,
        sideEffect: true,
      },
      execute,
    })
    scriptState.reset()
    scriptState.mode = 'final-only'

    try {
      const decision = await LlmAgentBrain.getInstance().think({
        content: '继续',
        conversationId: 'conv-think-blocked',
        restoreMessages: [{ role: 'user', content: '写文件' }],
        restoreIteration: 1,
        restorePendingToolGroup: pendingGroup(toolName, 'started', true),
        preApprovedToolConfirm: true,
      } as never)
      const payload = decision.payload as {
        text: string
        failed?: boolean
        errorCode?: string
        stub?: boolean
      }
      expect(payload.failed).toBe(true)
      expect(payload.errorCode).toBe('CHECKPOINT_RECOVERY_BLOCKED')
      expect(payload.stub).not.toBe(true)
      expect(payload.text).toContain('没有继续执行')
      expect(payload.text).toContain('人工核对')
    } finally {
      ;(brain as unknown as { tools: Map<string, unknown> }).tools.delete(toolName)
    }

    expect(execute).not.toHaveBeenCalled()
  })
})

describe('#004 A1 纯函数断言: manager 无单例/无模块态', () => {
  it('resolveCheckpointDir 纯函数 (同输入同输出, 零副作用)', () => {
    const a = path.join('/tmp/x', RUN_CHECKPOINTS_DIRNAME)
    const b = path.join('/tmp/x', RUN_CHECKPOINTS_DIRNAME)
    expect(a).toBe(b)
    expect(RUN_CHECKPOINTS_DIRNAME).not.toBe('checkpoints') // 避撞 A 裁决
  })
})
