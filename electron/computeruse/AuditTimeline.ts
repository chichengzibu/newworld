/**
 * New World — Computer Use 审计动作时间线（P1-4 视觉轨迹学习 v1）
 * ═══════════════════════════════════════════════════════════════
 * 【要解决的问题】
 * D5 的技能归纳此前只有「录屏抽样的静态关键帧 + 帧数」——提示词只能要求
 * 模型「不要声称看到了鼠标轨迹」，因为确实没有任何动作证据可给它。
 * 而 Computer Use 早已有持久化审计（computeruse.audit.jsonl）：每个动作的
 * requested/approved/executed/failed/cancelled 阶段与类型/目标进程/按键/
 * 耗时/结果都在。本模块把录制窗口内的审计读成有序动作时间线，供技能草稿
 * 与关键帧视觉观察融合 —— 步骤从动作归纳，帧提供界面上下文。
 *
 * 【口径 —— 审计能证明什么、不能证明什么】
 * - 审计 API 本身不收文本内容（只有 textLength），时间线继承该隐私边界。
 * - 时间线只覆盖「经 Computer Use 审批执行的动作」；手动鼠标键盘不在审计内，
 *   技能草稿必须把它们标注为待验证步骤（提示词侧承担该表述责任）。
 * - requested 而无后续终态 = 动作只被请求、未执行 —— 阶段如实上报，
 *   草稿侧不得当作已完成动作。
 *
 * 【fail-soft 但不 fail-blind】
 * - 审计文件缺失（Computer Use 从未运行）→ 空时间线 + missing=true，属正常。
 * - 损坏行（JSON 失败/必备字段缺失）→ 跳过并计数（corruptLines），
 *   与 run checkpoint「损坏行计数」口径一致；学习证据是补充材料，不值得中断主流程。
 * - 其他读取错误 → 原样抛出，由调用方（D5）决定兜住并记日志，模块自己不吞错。
 */
import fs from 'node:fs'
import path from 'node:path'
import { getHost } from '../platform/runtime'

/** 动作阶段 —— 终态（executed/failed/cancelled）优先于中间态（approved/requested） */
export type AuditActionPhase = 'executed' | 'failed' | 'cancelled' | 'approved' | 'requested'

/** 阶段中文标签 —— 技能草稿/日志展示用（单一真源，展示侧不再各自造词） */
export const AUDIT_PHASE_LABEL: Record<AuditActionPhase, string> = {
  executed: '执行成功',
  failed: '执行失败',
  cancelled: '已取消',
  approved: '已批准未执行',
  requested: '仅请求',
}

/** 时间线上的一条聚合动作（对应一次 Computer Use 审批计划） */
export interface AuditTimelineAction {
  /** 该动作窗口内最早一条记录的时间戳（ms） */
  ts: number
  planId: string
  actionId?: string
  kind: string
  phase: AuditActionPhase
  targetProcess?: string
  key?: string
  textLength?: number
  durationMs?: number
  code?: string
  error?: string
}

export interface AuditTimelineResult {
  /** 动作列表（按 ts 升序） */
  actions: AuditTimelineAction[]
  /** 解析时跳过的损坏行数（JSON 失败或必备字段缺失） */
  corruptLines: number
  /** 窗口内有效审计记录总数（全部阶段，未按动作聚合） */
  totalRecords: number
  /** 审计文件不存在（Computer Use 从未运行，属正常状态） */
  missing: boolean
  /** 因超过 maxActions 截断（保留最近的条目） */
  truncated: boolean
}

export interface AuditTimelineQuery {
  /** 窗口起点（ms，含）—— 通常为录制开始时间 */
  sinceTs: number
  /** 窗口终点（ms，含）—— 通常为录制结束时间 */
  untilTs: number
  /** 审计文件路径；缺省取 ComputerUseAudit 写入的持久化审计 */
  auditPath?: string
  /** 动作条数上限，默认 50；超出保留最近的并置 truncated=true */
  maxActions?: number
}

const DEFAULT_MAX_ACTIONS = 50

/** 阶段权重 —— 数字越大越「终态」；同权重时后到记录覆盖（终态 last-write-wins） */
const PHASE_RANK: Record<AuditActionPhase, number> = {
  executed: 4,
  failed: 3,
  cancelled: 3,
  approved: 2,
  requested: 1,
}

const VALID_PHASES = new Set<string>(['executed', 'failed', 'cancelled', 'approved', 'requested'])

/**
 * 默认审计路径 —— 与 ComputerUseAudit.appendComputerUseAudit 的写入侧镜像。
 * 依赖 getHost()（未注入宿主时抛错 —— 调用方按需兜住）。
 */
export function defaultAuditPath(): string {
  return path.join(getHost().getPath('userData'), 'audit', 'computeruse.audit.jsonl')
}

/** 聚合过程中暂存的补充字段（后到记录覆盖） */
type SupplementaryFields = Pick<
  AuditTimelineAction,
  'targetProcess' | 'key' | 'textLength' | 'durationMs' | 'code' | 'error'
>

interface TimelineGroup {
  planId: string
  actionId?: string
  kind: string
  ts: number
  bestPhase: AuditActionPhase
  bestRank: number
  fields: SupplementaryFields
}

/**
 * 纯解析：审计行数组 → 时间线。无 IO、无单例，可穷举测试。
 *
 * 【分组 —— 按 planId】审批模型里 plan 与动作一一对应
 * （prepareDesktopAction 每个动作生成一个 plan），而 requested 阶段没有
 * actionId —— 按 actionId 分组会把同一动作拆碎；planId 是唯一贯穿
 * 全部阶段的键。actionId 取首个带它的记录，仅作展示溯源。
 */
export function parseActionTimeline(
  lines: string[],
  query: { sinceTs: number; untilTs: number; maxActions?: number },
): AuditTimelineResult {
  const sinceTs = query.sinceTs
  const untilTs = query.untilTs
  const maxActions = query.maxActions ?? DEFAULT_MAX_ACTIONS

  const groups = new Map<string, TimelineGroup>()
  let corruptLines = 0
  let totalRecords = 0

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let record: any
    try {
      record = JSON.parse(trimmed)
    } catch {
      corruptLines += 1
      continue
    }
    // 必备字段校验：ts 有限数值 + phase 合法 + planId/kind 非空字符串，缺一即损坏行
    if (
      !record ||
      typeof record !== 'object' ||
      !Number.isFinite(record.ts) ||
      !VALID_PHASES.has(record.phase) ||
      typeof record.planId !== 'string' ||
      !record.planId ||
      typeof record.kind !== 'string' ||
      !record.kind
    ) {
      corruptLines += 1
      continue
    }
    if (record.ts < sinceTs || record.ts > untilTs) continue
    totalRecords += 1

    const phase = record.phase as AuditActionPhase
    let group = groups.get(record.planId)
    if (!group) {
      group = {
        planId: record.planId,
        ...(typeof record.actionId === 'string' && record.actionId ? { actionId: record.actionId } : {}),
        kind: record.kind,
        ts: record.ts,
        bestPhase: phase,
        bestRank: PHASE_RANK[phase],
        fields: {},
      }
      groups.set(record.planId, group)
    } else {
      if (record.ts < group.ts) group.ts = record.ts
      if (!group.actionId && typeof record.actionId === 'string' && record.actionId) {
        group.actionId = record.actionId
      }
    }
    // 阶段取权重更高者；同权重且已是终态时后到覆盖（failed/cancelled/executed 以最后一条为准）
    const rank = PHASE_RANK[phase]
    if (rank > group.bestRank || (rank === group.bestRank && group.bestRank >= 3)) {
      group.bestPhase = phase
      group.bestRank = rank
    }
    // 补充字段后到覆盖：executed/failed 的耗时与错误才是最终口径
    const f = group.fields
    if (typeof record.targetProcess === 'string') f.targetProcess = record.targetProcess
    if (typeof record.key === 'string') f.key = record.key
    if (Number.isFinite(record.textLength)) f.textLength = record.textLength
    if (Number.isFinite(record.durationMs)) f.durationMs = record.durationMs
    if (typeof record.code === 'string') f.code = record.code
    if (typeof record.error === 'string') f.error = record.error
  }

  let actions: AuditTimelineAction[] = [...groups.values()]
    .sort((a, b) => a.ts - b.ts || a.planId.localeCompare(b.planId))
    .map(g => ({
      ts: g.ts,
      planId: g.planId,
      ...(g.actionId ? { actionId: g.actionId } : {}),
      kind: g.kind,
      phase: g.bestPhase,
      ...g.fields,
    }))

  let truncated = false
  if (actions.length > maxActions) {
    actions = actions.slice(actions.length - maxActions)
    truncated = true
  }

  return { actions, corruptLines, totalRecords, missing: false, truncated }
}

/**
 * 读取持久化审计并解析时间线。
 * - 文件不存在 → missing=true + 空结果（不是错误）。
 * - 其他 IO 错误 → 原样抛出；调用方（D5 等）按需兜住记日志，不得阻塞主流程。
 */
export function readAuditTimeline(query: AuditTimelineQuery): AuditTimelineResult {
  const auditPath = query.auditPath ?? defaultAuditPath()
  if (!fs.existsSync(auditPath)) {
    return { actions: [], corruptLines: 0, totalRecords: 0, missing: true, truncated: false }
  }
  const content = fs.readFileSync(auditPath, 'utf8')
  return parseActionTimeline(content.split('\n'), {
    sinceTs: query.sinceTs,
    untilTs: query.untilTs,
    maxActions: query.maxActions,
  })
}
