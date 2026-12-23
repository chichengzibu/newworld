/**
 * New World - RunCheckpointManager (#004 设计稿 A1-A3 落实)
 *
 * run 层 checkpoint:把 LlmAgentBrain 一次 run 的 {messages(含轮内工具结果), tool_state,
 * iteration, status} 以 **append-only 事件流** 落盘,供崩溃/中止后恢复续跑。
 *
 * 纪律(逐条对应裁决):
 *  - A1 纯函数:无单例 / 无模块态 / 无路径内省 —— 全部函数接收 dir(绝对路径字符串)
 *    或事件数组;dir 由调用方(W5 接线时的 ChatManager / 测试)拼装。
 *    依赖方向单向:本文件 import type brain 的事件类型;LlmAgentBrain 【不】 import 本文件。
 *  - A2 append-only:只追加、永不重写/删除/修改已有行;快照的"最新态"由读取侧推导
 *    (取最后一条 run.snapshot 行)。恢复原子性 = 单次 append 落一行(Win/Posix 单次
 *    append 对小行足够;损坏行在读取侧跳过并计数,不静默)。
 *  - A3 惰性 sweep:不做启动清扫。本 run 的第一条 checkpoint 事件到达时,才把"其它
 *    runId 且仍 running 且未被标记"的旧快照各追加一行 interrupted 标记(append,不改旧行)。
 *  - 目录避撞(A 裁决):旧三件套(W5 清理, DEV-024)占 userData/checkpoints/;
 *    本 manager 用 userData/run-checkpoints/ —— 两个时代不共目录。
 *  - 冻结:main.ts / IpcServer / commandDecide / BashTool 零接触;恢复后 confirm 门
 *    仍经既有 execCommand 咽喉(本文件不触碰任何确认/审计逻辑, DEV-023 残留见台账)。
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { writeFileAtomic } from '../core/atomicWrite'
import type { RunCheckpointEvent, RunSnapshotPayload } from './LlmAgentBrain'

/** 约定目录名(相对 userData / 测试 tmp 根)——不占用旧 'checkpoints' 目录 */
export const RUN_CHECKPOINTS_DIRNAME = 'run-checkpoints'

const DEFAULT_MAX_RUNS = 100
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024
const DEFAULT_COMPACT_AT_BYTES = 2 * 1024 * 1024
const DEFAULT_FINALIZED_RETENTION_MS = 14 * 24 * 60 * 60 * 1000

const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/(Bearer\s+)[A-Za-z0-9._~+/-]{12,}/gi, '$1[REDACTED]'],
  [/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED_API_KEY]'],
  [
    /\b((?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password)\s*[:=]\s*)(["']?)([^"'\s,;]{4,})\2/gi,
    '$1$2[REDACTED]$2',
  ],
]

function redactCheckpointText(value: string): string {
  let next = value
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    next = next.replace(pattern, replacement)
  }
  return next
}

function redactCheckpointValue<T>(value: T): T {
  if (typeof value === 'string') return redactCheckpointText(value) as T
  if (Array.isArray(value)) return value.map((item) => redactCheckpointValue(item)) as T
  if (!value || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const sensitiveKey = /^(api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|authorization)$/i.test(key)
    out[key] = sensitiveKey && child ? '[REDACTED]' : redactCheckpointValue(child)
  }
  return out as T
}

/** 在落盘与读回两侧都脱敏，兼容历史上已经写入的事件。 */
export function redactCheckpointEvent(ev: RunCheckpointEvent): RunCheckpointEvent {
  return redactCheckpointValue(ev)
}

export function resolveCheckpointDir(baseDir: string): string {
  return path.join(baseDir, RUN_CHECKPOINTS_DIRNAME)
}

/** 读取整个事件流(append-only 行)。损坏 JSON 行跳过,返回 { events, skippedCorrupt }。 */
export function readEvents(dir: string): { events: RunCheckpointEvent[]; skippedCorrupt: number } {
  const file = path.join(dir, 'events.jsonl')
  if (!fs.existsSync(file)) return { events: [], skippedCorrupt: 0 }
  const lines = fs.readFileSync(file, 'utf-8').split('\n').filter((l) => l.trim() !== '')
  const events: RunCheckpointEvent[] = []
  let skippedCorrupt = 0
  for (const line of lines) {
    try {
      const ev = JSON.parse(line) as RunCheckpointEvent
      if (ev && (ev.type === 'run.snapshot' || ev.type === 'run.status')) {
        events.push(redactCheckpointEvent(ev))
      }
      else skippedCorrupt++
    } catch {
      skippedCorrupt++
    }
  }
  return { events, skippedCorrupt }
}

/** 追加一行事件(唯一写路径 —— append-only, A2) */
export function appendEvent(dir: string, ev: RunCheckpointEvent): void {
  fs.mkdirSync(dir, { recursive: true })
  const stored = {
    ...redactCheckpointEvent(ev),
    ts: (ev as RunCheckpointEvent & { ts?: number }).ts ?? Date.now(),
  }
  fs.appendFileSync(path.join(dir, 'events.jsonl'), JSON.stringify(stored) + '\n', 'utf8')
  maybeMaintainCheckpointStore(dir)
}

export interface CheckpointMaintenanceOptions {
  maxRuns?: number
  maxBytes?: number
  compactAtBytes?: number
  finalizedRetentionMs?: number
  now?: number
  liveRunIds?: Iterable<string>
  force?: boolean
}

export interface CheckpointMaintenanceResult {
  changed: boolean
  keptRuns: number
  droppedRuns: number
  bytes: number
}

function eventTimestamp(ev: RunCheckpointEvent, index: number): number {
  const ts = (ev as RunCheckpointEvent & { ts?: number }).ts
  return typeof ts === 'number' && Number.isFinite(ts) ? ts : index
}

/**
 * 压缩事件流并执行保留策略。
 *
 * 每个 run 只保留最新快照和最新状态行，避免长任务重复快照无限增长。
 * finalized run 按保留期淘汰；仍为 running/interrupted 的 run 受最大
 * run 数约束。写入使用原子替换，压缩失败时保留原事件流。
 */
export function maintainCheckpointStore(
  dir: string,
  options: CheckpointMaintenanceOptions = {},
): CheckpointMaintenanceResult {
  const file = path.join(dir, 'events.jsonl')
  if (!fs.existsSync(file)) {
    return { changed: false, keptRuns: 0, droppedRuns: 0, bytes: 0 }
  }

  const maxRuns = Math.max(1, options.maxRuns ?? DEFAULT_MAX_RUNS)
  const maxBytes = Math.max(1024, options.maxBytes ?? DEFAULT_MAX_BYTES)
  const compactAtBytes = Math.max(1024, options.compactAtBytes ?? DEFAULT_COMPACT_AT_BYTES)
  const finalizedRetentionMs = Math.max(0, options.finalizedRetentionMs ?? DEFAULT_FINALIZED_RETENTION_MS)
  const now = options.now ?? Date.now()
  const currentBytes = fs.statSync(file).size
  if (!options.force && currentBytes < compactAtBytes) {
    return { changed: false, keptRuns: 0, droppedRuns: 0, bytes: currentBytes }
  }

  const { events } = readEvents(dir)
  if (events.length === 0) {
    fs.rmSync(file, { force: true })
    return { changed: true, keptRuns: 0, droppedRuns: 0, bytes: 0 }
  }

  const live = new Set(options.liveRunIds ?? [])
  const lastEventIndex = new Map<string, number>()
  const lastEventTs = new Map<string, number>()
  const lastStatus = new Map<string, 'running' | 'interrupted' | 'finalized' | 'abandoned'>()
  events.forEach((ev, index) => {
    lastEventIndex.set(ev.runId, index)
    lastEventTs.set(ev.runId, eventTimestamp(ev, index))
    lastStatus.set(ev.runId, ev.status)
  })

  const candidates = Array.from(lastEventIndex.keys())
    .filter((runId) => {
      if (live.has(runId)) return true
      const status = lastStatus.get(runId)
      if (status !== 'finalized' && status !== 'abandoned') return true
      return now - (lastEventTs.get(runId) ?? 0) <= finalizedRetentionMs
    })
    .sort((a, b) => (lastEventTs.get(b) ?? 0) - (lastEventTs.get(a) ?? 0))

  const kept = new Set<string>()
  for (const runId of live) {
    if (lastEventIndex.has(runId)) kept.add(runId)
  }
  for (const runId of candidates) {
    if (kept.size >= maxRuns && !live.has(runId)) continue
    kept.add(runId)
  }

  const latestSnapshotIndex = new Map<string, number>()
  const latestStatusIndex = new Map<string, number>()
  events.forEach((ev, index) => {
    if (!kept.has(ev.runId)) return
    if (ev.type === 'run.snapshot') latestSnapshotIndex.set(ev.runId, index)
    else latestStatusIndex.set(ev.runId, index)
  })
  const retainedIndexes = new Set<number>([
    ...latestSnapshotIndex.values(),
    ...latestStatusIndex.values(),
  ])
  let compacted = events.filter((_, index) => retainedIndexes.has(index))

  const serialize = (items: RunCheckpointEvent[]): string =>
    items.map((ev) => JSON.stringify(ev)).join('\n') + (items.length > 0 ? '\n' : '')

  let data = serialize(compacted)
  if (Buffer.byteLength(data, 'utf8') > maxBytes) {
    const dropOrder = candidates
      .filter((runId) => kept.has(runId) && !live.has(runId))
      .reverse()
    for (const runId of dropOrder) {
      kept.delete(runId)
      compacted = compacted.filter((ev) => ev.runId !== runId)
      data = serialize(compacted)
      if (Buffer.byteLength(data, 'utf8') <= maxBytes) break
    }
  }

  writeFileAtomic(file, data, { fsync: true })
  return {
    changed: true,
    keptRuns: kept.size,
    droppedRuns: Math.max(0, lastEventIndex.size - kept.size),
    bytes: Buffer.byteLength(data, 'utf8'),
  }
}

function maybeMaintainCheckpointStore(dir: string): void {
  try {
    const file = path.join(dir, 'events.jsonl')
    if (fs.existsSync(file) && fs.statSync(file).size >= DEFAULT_COMPACT_AT_BYTES) {
      maintainCheckpointStore(dir)
    }
  } catch {
    // checkpoint 保养失败不能影响主 run；下次追加会再次尝试。
  }
}

/** 永久移除某会话的 checkpoint。用于用户删除会话后的数据清理。 */
export function removeCheckpointConversation(dir: string, conversationId: string): number {
  const file = path.join(dir, 'events.jsonl')
  if (!fs.existsSync(file)) return 0
  const { events } = readEvents(dir)
  const kept = events.filter((ev) => ev.conversationId !== conversationId)
  const removed = events.length - kept.length
  if (kept.length === 0) {
    fs.rmSync(file, { force: true })
  } else if (removed > 0) {
    writeFileAtomic(file, kept.map((ev) => JSON.stringify(ev)).join('\n') + '\n')
  }
  return removed
}

/** 纯函数:取某 run 最后一条 snapshot 行(= 最新快照) */
export function latestSnapshot(events: RunCheckpointEvent[], runId?: string): RunSnapshotPayload | null {
  let found: RunSnapshotPayload | null = null
  for (const ev of events) {
    if (ev.type !== 'run.snapshot') continue
    if (runId && ev.runId !== runId) continue
    found = {
      runId: ev.runId,
      conversationId: ev.conversationId,
      status: ev.status,
      iteration: ev.iteration,
      messages: ev.messages,
      toolState: ev.toolState,
      ...(ev.pendingToolGroup ? { pendingToolGroup: ev.pendingToolGroup } : {}),
      ...(ev.parentRunId ? { parentRunId: ev.parentRunId } : {}),
    }
  }
  return found
}

/** 纯函数:推导某 run 的最终状态 —— 以最后一条快照或状态行的 status 为准。 */
export function deriveStatus(events: RunCheckpointEvent[], runId: string): 'running' | 'interrupted' | 'finalized' | 'abandoned' | null {
  let status: 'running' | 'interrupted' | 'finalized' | 'abandoned' | null = null
  for (const ev of events) {
    if (ev.runId !== runId) continue
    status = ev.status
  }
  return status
}

/**
 * 纯函数(A3 决策):找出"其它 runId + 仍 running + 尚无 interrupted 标记"的旧快照 runId 集合。
 * 返回需要追加 marked 的 runId 列表(决策,不写盘)——让写入与决策可独立测试。
 */
export function findSweepTargets(
  events: RunCheckpointEvent[],
  currentRunId: string,
  liveRunIds: Iterable<string> = [],
): string[] {
  const running = new Set<string>()
  const interrupted = new Set<string>()
  const parented = new Set<string>()
  const live = new Set(liveRunIds)
  for (const ev of events) {
    if (ev.runId === currentRunId) continue
    if (ev.type === 'run.snapshot') {
      running.add(ev.runId)
      if (ev.parentRunId) parented.add(ev.runId)
    }
    else if (ev.type === 'run.status' && ev.status === 'interrupted') interrupted.add(ev.runId)
  }
  const targets: string[] = []
  for (const id of running) {
    if (!interrupted.has(id) && !live.has(id) && !parented.has(id)) targets.push(id)
  }
  return targets.sort()
}

/**
 * A3 惰性 sweep + 追加:本 run 第一条 checkpoint 事件到达时触发。
 * ① 找出旧 running 未标记的 runId,各 append 一行 { type:'run.status', status:'interrupted' }
 * ② append 本事件。
 * 全程 append-only:旧行字节级不动(测试断言)。
 * 返回 { swept: 被标记的 runId[], }
 */
export function lazyCheckpoint(
  dir: string,
  ev: RunCheckpointEvent,
  currentRunId: string,
  liveRunIds: Iterable<string> = [],
): { swept: string[] } {
  // 子 run 与父 run 共享同一条事件流。子 run 的第一条事件不能把仍在执行的
  // 父 run 当成孤儿；顶层 run 的 sweep 则由调用方传入进程内活跃 run 集合。
  if (ev.parentRunId) {
    appendEvent(dir, ev)
    return { swept: [] }
  }
  const { events } = readEvents(dir)
  const targets = findSweepTargets(events, currentRunId, liveRunIds)
  for (const oldRunId of targets) {
    appendEvent(dir, {
      type: 'run.status',
      runId: oldRunId,
      conversationId: ev.conversationId,
      status: 'interrupted',
      reason: 'swept-by-lazy',
    })
  }
  appendEvent(dir, ev)
  return { swept: targets }
}

/** 恢复入口(纯读):取某 run 的最新快照 + 推导状态;无快照返回 null */
export function collectForRestore(
  dir: string,
  runId: string,
): { snapshot: RunSnapshotPayload; status: 'running' | 'interrupted' | 'finalized' | 'abandoned' | null } | null {
  const { events } = readEvents(dir)
  const snapshot = latestSnapshot(events, runId)
  if (!snapshot) return null
  return { snapshot, status: deriveStatus(events, runId) }
}

export interface RecoverableRun {
  runId: string
  conversationId: string
  iteration: number
  messageCount: number
  status: 'running' | 'interrupted'
  /** A side-effecting call started but has no durable completion record. */
  requiresReconciliation: boolean
}

/**
 * 列出仍可恢复的 run。一次 run 以最后一条 snapshot 为准，若后续已出现
 * finalized 状态则排除。结果按首次出现的顺序返回，最后一项通常是最新 run。
 */
export function listRecoverableRuns(
  events: RunCheckpointEvent[],
  conversationId?: string,
): RecoverableRun[] {
  const snapshots = new Map<string, RunSnapshotPayload>()
  const statuses = new Map<string, 'running' | 'interrupted' | 'finalized' | 'abandoned'>()
  const lastEventIndex = new Map<string, number>()

  events.forEach((ev, index) => {
    lastEventIndex.set(ev.runId, index)
    if (ev.type === 'run.snapshot') {
      snapshots.set(ev.runId, {
        runId: ev.runId,
        conversationId: ev.conversationId,
        status: ev.status,
        iteration: ev.iteration,
        messages: ev.messages,
        toolState: ev.toolState,
        ...(ev.pendingToolGroup ? { pendingToolGroup: ev.pendingToolGroup } : {}),
        ...(ev.parentRunId ? { parentRunId: ev.parentRunId } : {}),
      })
      statuses.set(ev.runId, ev.status)
      return
    }
    statuses.set(ev.runId, ev.status)
  })

  const result: RecoverableRun[] = []
  for (const snapshot of snapshots.values()) {
    const status = statuses.get(snapshot.runId)
    if (status === 'finalized' || status === 'abandoned') continue
    // 子 run 的上下文依赖父 run，不能作为独立会话恢复；父 run 的工具结果
    // 快照才是用户可见的恢复点。
    if (snapshot.parentRunId) continue
    if (conversationId && snapshot.conversationId !== conversationId) continue
    if (snapshot.messages.length === 0) continue
    result.push({
      runId: snapshot.runId,
      conversationId: snapshot.conversationId,
      iteration: snapshot.iteration,
      messageCount: snapshot.messages.length,
      status: status === 'running' ? 'running' : 'interrupted',
      requiresReconciliation: snapshot.pendingToolGroup?.calls.some(
        (call) => call.sideEffect && call.phase === 'started',
      ) ?? false,
    })
  }
  return result.sort(
    (a, b) => (lastEventIndex.get(a.runId) ?? -1) - (lastEventIndex.get(b.runId) ?? -1),
  )
}

/** 取某会话最新的可恢复 run；无快照返回 null。 */
export function latestRecoverableRun(
  events: RunCheckpointEvent[],
  conversationId: string,
): RecoverableRun | null {
  const runs = listRecoverableRuns(events, conversationId)
  return runs.length > 0 ? runs[runs.length - 1] : null
}

/**
 * 【inc-430】暴露给渲染端的检查点摘要(会话回退 UX 的可见面)。
 * 只派生「可见可操作」的事实:runId、落盘时间、待提交工具名、迭代序号、run 状态;
 * 不携带 messages/toolState 载荷(体积控制,脱敏面不变 —— 事件读取侧已 redact)。
 * id 稳定 = runId + 事件流内序号(append-only 顺序,跨重启同序)。
 */
export interface CheckpointSummary {
  id: string
  runId: string
  conversationId: string
  /** appendEvent 写入时落的 ts;极旧事件可能缺失,届时为 0,UI 降级为只展示序号 */
  ts: number
  iteration: number
  /** 即将提交的工具名(pendingToolGroup.calls);空数组 = 无待提交工具的快照 */
  pendingTools: string[]
  /** 是否含 sideEffect 待提交调用 —— 只有这类检查点才守护真实副作用 */
  guardsSideEffect: boolean
  status: RunSnapshotPayload['status']
  /** 【inc-430】锚点消息 id(ts <= 检查点 ts 的最后一条 assistant 消息)。
   *  listCheckpointSummaries 纯函数看不到会话真源,置空;由 ChatManager.listCheckpoints 回填;空串 = 无法定位锚点,UI 隐藏回退入口。 */
  anchorMessageId: string
}

/** 从事件流派生某会话的检查点摘要列表(按事件流顺序,即时间顺序)。 */
export function listCheckpointSummaries(
  events: RunCheckpointEvent[],
  conversationId: string,
): CheckpointSummary[] {
  const out: CheckpointSummary[] = []
  const seqByRun = new Map<string, number>()
  for (const ev of events) {
    if (ev.type !== 'run.snapshot') continue
    if (ev.conversationId !== conversationId) continue
    const seq = (seqByRun.get(ev.runId) ?? 0) + 1
    seqByRun.set(ev.runId, seq)
    const calls = ev.pendingToolGroup?.calls ?? []
    out.push({
      id: `${ev.runId}#${seq}`,
      runId: ev.runId,
      conversationId: ev.conversationId,
      ts: (ev as RunCheckpointEvent & { ts?: number }).ts ?? 0,
      iteration: ev.iteration,
      pendingTools: calls.map((call) => call.name).filter((name) => Boolean(name)),
      guardsSideEffect: calls.some((call) => call.sideEffect),
      status: ev.status,
      // 【inc-430】锚点由 ChatManager.listCheckpoints 从会话真源回填,纯函数置空
      anchorMessageId: '',
    })
  }
  return out
}
