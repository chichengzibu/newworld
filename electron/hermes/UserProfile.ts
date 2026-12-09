/**
 * New World - 长期用户模型(用户画像) v3
 * ═══════════════════════════════════════════════════════════════
 * 【这个文件补的是什么】
 * Hermes 的自学习闭环里有"长期用户模型";本项目此前只有策展式声明记忆
 * (HermesMemory 的 core 概念上就是用户画像, 但刻意不自动写入, 见其晋升注释)。
 * 隐性统计偏好(常用模型/成功率/活跃时段/常用技能)从未被归纳进 prompt ——
 * agent 不知道"自己在为什么样的用户服务"。这里补上这一层。
 *
 * 【设计要点】
 *   1. 纯规则归纳, 零 LLM 调用 —— 数据源是运行账本(AgentRunMetrics),
 *      不新增采集、不新增存储: 账本即唯一真源, 画像按需派生、永远新鲜。
 *   2. 统计偏好而非声明记忆 —— 与 HermesMemory core(人工/LLM 策展)分离,
 *      避免"自动污染用户画像"红线。
 *   3. 样本门槛: 不足 USER_PROFILE_MIN_RUNS 次运行不渲染, 防止把少量样本的
 *      噪声当画像注入 prompt。
 *   4. 渲染输出显式标注"系统自动归纳", 不冒充用户明示偏好。
 *   5. 全量降级: 空账本/字段异常 → 空串或跳过该维度, 调用方再包一层
 *      try/catch(ChatManager dispatchToAgent), 任何情况下不阻塞主链路。
 *   6. v1 接线主聊天派发链路; 其他 think() 调用方(GoalRunner 等)后续按需接入。
 *
 * 【版本演进】
 *   v1: 统计偏好归纳 + 主聊天接线(初始形态)。
 *   v2: 看板可见性(insight 通道 user-profile, UI 渲染同一 UserProfileStats)。
 *   v3: 行为维度 —— topTools / approvalStats / topErrorCodes / avgIterations,
 *       全部派生自账本既有字段(tools / approval* / errorCode / iterations),
 *       零新增采集; approvalStats 无审批事件时为 null, 错误码只统计 failed run。
 */

import { AgentRunMetrics, type AgentRunRecord } from '../insight/AgentRunMetrics';

/** 样本量低于门槛不渲染(防止少量样本噪声进 prompt) */
export const USER_PROFILE_MIN_RUNS = 3;
/** 每个 top 维度取前几条 */
export const USER_PROFILE_TOP_N = 3;
/** 账本采样上限(与 AgentRunMetrics.listRecent 的 500 上限一致) */
export const USER_PROFILE_SAMPLE_LIMIT = 500;

export interface UserProfileModelUse {
  provider: string;
  model: string;
  uses: number;
}

export interface UserProfileSkillUse {
  name: string;
  uses: number;
}

export interface UserProfileHourUse {
  /** 0-23(本地时区) */
  hour: number;
  runs: number;
}

export interface UserProfileToolUse {
  name: string;
  /** 跨 run 累计调用次数 */
  calls: number;
  /** 跨 run 累计失败次数 */
  failures: number;
}

export interface UserProfileErrorCodeUse {
  /** 失败 run 在账本记录的 errorCode */
  errorCode: string;
  runs: number;
}

export interface UserProfileApprovalStats {
  requested: number;
  approved: number;
  denied: number;
  timedOut: number;
}

export interface UserProfileStats {
  totalRuns: number;
  /** 状态已判定(success/failed/cancelled)的运行数 */
  decidedRuns: number;
  successRuns: number;
  /** null = 无已判定样本 */
  successRate: number | null;
  /** null = 无有效耗时记录 */
  avgDurationMs: number | null;
  periodStart: number | null;
  periodEnd: number | null;
  topModels: UserProfileModelUse[];
  topSkills: UserProfileSkillUse[];
  topHours: UserProfileHourUse[];
  /** v3: 累计调用次数 top 工具(含失败数) */
  topTools: UserProfileToolUse[];
  /** v3: 审批行为累计; null = 未观察到审批事件 */
  approvalStats: UserProfileApprovalStats | null;
  /** v3: 失败码分布(只统计 failed run) */
  topErrorCodes: UserProfileErrorCodeUse[];
  /** v3: 平均迭代轮次; null = 无有效迭代记录 */
  avgIterations: number | null;
}

const DECIDED_STATUSES = new Set<string>(['success', 'failed', 'cancelled']);

/**
 * 从运行账本记录归纳统计画像(纯函数, 可测)。
 * 字段防御性访问: 持久化记录可能缺字段, 缺了就跳过对应维度。
 */
export function buildUserProfileStats(runs: AgentRunRecord[]): UserProfileStats {
  const stats: UserProfileStats = {
    totalRuns: runs.length,
    decidedRuns: 0,
    successRuns: 0,
    successRate: null,
    avgDurationMs: null,
    periodStart: null,
    periodEnd: null,
    topModels: [],
    topSkills: [],
    topHours: [],
    topTools: [],
    approvalStats: null,
    topErrorCodes: [],
    avgIterations: null,
  };
  if (runs.length === 0) return stats;

  const modelCounts = new Map<string, UserProfileModelUse>();
  const skillCounts = new Map<string, number>();
  const hourCounts = new Map<number, number>();
  const toolCounts = new Map<string, UserProfileToolUse>();
  const errorCodeCounts = new Map<string, number>();
  let approvalRequested = 0;
  let approvalApproved = 0;
  let approvalDenied = 0;
  let approvalTimedOut = 0;
  let iterationSum = 0;
  let iterationCount = 0;
  let durationSum = 0;
  let durationCount = 0;

  for (const run of runs) {
    const status = (run as { status?: unknown })?.status;
    if (typeof status === 'string' && DECIDED_STATUSES.has(status)) {
      stats.decidedRuns += 1;
      if (status === 'success') stats.successRuns += 1;
    }

    const duration = (run as { durationMs?: unknown })?.durationMs;
    if (typeof duration === 'number' && Number.isFinite(duration) && duration >= 0) {
      durationSum += duration;
      durationCount += 1;
    }

    const startedAt = (run as { startedAt?: unknown })?.startedAt;
    if (typeof startedAt === 'number' && Number.isFinite(startedAt)) {
      if (stats.periodStart === null || startedAt < stats.periodStart) stats.periodStart = startedAt;
      if (stats.periodEnd === null || startedAt > stats.periodEnd) stats.periodEnd = startedAt;
      const hour = new Date(startedAt).getHours();
      hourCounts.set(hour, (hourCounts.get(hour) ?? 0) + 1);
    }

    const provider = (run as { provider?: unknown })?.provider;
    const model = (run as { model?: unknown })?.model;
    if (typeof provider === 'string' && provider && typeof model === 'string' && model) {
      const key = `${provider}/${model}`;
      const existing = modelCounts.get(key);
      if (existing) existing.uses += 1;
      else modelCounts.set(key, { provider, model, uses: 1 });
    }

    const appliedSkills = (run as { appliedSkills?: unknown })?.appliedSkills;
    if (Array.isArray(appliedSkills)) {
      for (const skill of appliedSkills) {
        if (typeof skill === 'string' && skill) {
          skillCounts.set(skill, (skillCounts.get(skill) ?? 0) + 1);
        }
      }
    }

    const tools = (run as { tools?: unknown })?.tools;
    if (Array.isArray(tools)) {
      for (const tool of tools) {
        const name = (tool as { name?: unknown })?.name;
        const calls = (tool as { calls?: unknown })?.calls;
        if (typeof name !== 'string' || !name) continue;
        if (typeof calls !== 'number' || !Number.isFinite(calls) || calls < 0) continue;
        const failuresRaw = (tool as { failures?: unknown })?.failures;
        const failures =
          typeof failuresRaw === 'number' && Number.isFinite(failuresRaw) && failuresRaw >= 0
            ? failuresRaw
            : 0;
        const existing = toolCounts.get(name);
        if (existing) {
          existing.calls += calls;
          existing.failures += failures;
        } else {
          toolCounts.set(name, { name, calls, failures });
        }
      }
    }

    const approvalRequestedRaw = (run as { approvalRequested?: unknown })?.approvalRequested;
    if (typeof approvalRequestedRaw === 'number' && Number.isFinite(approvalRequestedRaw) && approvalRequestedRaw > 0) {
      approvalRequested += approvalRequestedRaw;
    }
    const approvalApprovedRaw = (run as { approvalApproved?: unknown })?.approvalApproved;
    if (typeof approvalApprovedRaw === 'number' && Number.isFinite(approvalApprovedRaw) && approvalApprovedRaw > 0) {
      approvalApproved += approvalApprovedRaw;
    }
    const approvalDeniedRaw = (run as { approvalDenied?: unknown })?.approvalDenied;
    if (typeof approvalDeniedRaw === 'number' && Number.isFinite(approvalDeniedRaw) && approvalDeniedRaw > 0) {
      approvalDenied += approvalDeniedRaw;
    }
    const approvalTimedOutRaw = (run as { approvalTimedOut?: unknown })?.approvalTimedOut;
    if (typeof approvalTimedOutRaw === 'number' && Number.isFinite(approvalTimedOutRaw) && approvalTimedOutRaw > 0) {
      approvalTimedOut += approvalTimedOutRaw;
    }

    const iterations = (run as { iterations?: unknown })?.iterations;
    if (typeof iterations === 'number' && Number.isFinite(iterations) && iterations >= 0) {
      iterationSum += iterations;
      iterationCount += 1;
    }

    if (status === 'failed') {
      const errorCode = (run as { errorCode?: unknown })?.errorCode;
      if (typeof errorCode === 'string' && errorCode) {
        errorCodeCounts.set(errorCode, (errorCodeCounts.get(errorCode) ?? 0) + 1);
      }
    }
  }

  if (stats.decidedRuns > 0) stats.successRate = stats.successRuns / stats.decidedRuns;
  if (durationCount > 0) stats.avgDurationMs = Math.round(durationSum / durationCount);
  if (approvalRequested > 0) {
    stats.approvalStats = {
      requested: approvalRequested,
      approved: approvalApproved,
      denied: approvalDenied,
      timedOut: approvalTimedOut,
    };
  }
  if (iterationCount > 0) {
    stats.avgIterations = Math.round((iterationSum / iterationCount) * 10) / 10;
  }

  stats.topModels = [...modelCounts.values()]
    .sort((a, b) => b.uses - a.uses || a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model))
    .slice(0, USER_PROFILE_TOP_N);

  stats.topSkills = [...skillCounts.entries()]
    .map(([name, uses]) => ({ name, uses }))
    .sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name))
    .slice(0, USER_PROFILE_TOP_N);

  stats.topHours = [...hourCounts.entries()]
    .map(([hour, hourRuns]) => ({ hour, runs: hourRuns }))
    .sort((a, b) => b.runs - a.runs || a.hour - b.hour)
    .slice(0, USER_PROFILE_TOP_N);

  stats.topTools = [...toolCounts.values()]
    .sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name))
    .slice(0, USER_PROFILE_TOP_N);

  stats.topErrorCodes = [...errorCodeCounts.entries()]
    .map(([errorCode, runs]) => ({ errorCode, runs }))
    .sort((a, b) => b.runs - a.runs || a.errorCode.localeCompare(b.errorCode))
    .slice(0, USER_PROFILE_TOP_N);

  return stats;
}

function formatDate(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 把画像渲染为 prompt 小节(纯函数)。
 * 样本不足门槛或账本为空返回空串; 维度缺失整行跳过。
 */
export function renderUserProfileSection(stats: UserProfileStats): string {
  if (stats.totalRuns < USER_PROFILE_MIN_RUNS) return '';

  const lines: string[] = ['用户画像(系统从运行账本自动归纳的统计偏好, 非用户明示偏好):'];

  const period =
    stats.periodStart !== null && stats.periodEnd !== null
      ? `(${formatDate(stats.periodStart)} ~ ${formatDate(stats.periodEnd)})`
      : '';
  let sampleLine = `- 样本: ${stats.totalRuns} 次运行${period}`;
  if (stats.successRate !== null) {
    sampleLine += `, 成功率 ${Math.round(stats.successRate * 100)}%(${stats.successRuns}/${stats.decidedRuns} 次已判定)`;
  }
  if (stats.avgDurationMs !== null) {
    sampleLine += `, 平均耗时 ${Math.round(stats.avgDurationMs / 1000)}s`;
  }
  lines.push(sampleLine);

  if (stats.topModels.length > 0) {
    lines.push(`- 常用模型: ${stats.topModels.map(m => `${m.provider}/${m.model}(${m.uses} 次)`).join('、')}`);
  }
  if (stats.topSkills.length > 0) {
    lines.push(`- 常用技能: ${stats.topSkills.map(s => `${s.name}(${s.uses} 次)`).join('、')}`);
  }
  if (stats.topHours.length > 0) {
    lines.push(`- 活跃高峰: ${stats.topHours.map(h => `${h.hour} 时`).join(' / ')}`);
  }
  if (stats.topTools.length > 0) {
    lines.push(
      `- 常用工具: ${stats.topTools
        .map(t => (t.failures > 0 ? `${t.name}(${t.calls} 次, ${t.failures} 失败)` : `${t.name}(${t.calls} 次)`))
        .join('、')}`,
    );
  }
  if (stats.approvalStats !== null) {
    const a = stats.approvalStats;
    lines.push(`- 审批行为: 需审批操作 ${a.requested} 次(批准 ${a.approved} / 拒绝 ${a.denied} / 超时 ${a.timedOut})`);
  }
  if (stats.topErrorCodes.length > 0) {
    lines.push(`- 常见失败类型: ${stats.topErrorCodes.map(e => `${e.errorCode}(${e.runs} 次)`).join('、')}`);
  }
  if (stats.avgIterations !== null) {
    lines.push(`- 平均迭代: ${stats.avgIterations} 轮/次`);
  }

  return lines.join('\n');
}

/**
 * 接线入口: 从当前账本派生画像并渲染(失败由调用方降级)。
 */
export function currentUserProfileSection(): string {
  const runs = AgentRunMetrics.getInstance().listRecent(USER_PROFILE_SAMPLE_LIMIT);
  return renderUserProfileSection(buildUserProfileStats(runs));
}