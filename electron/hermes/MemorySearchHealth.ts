/**
 * New World - Hermes / MemorySearchHealth(inc-227, memory_search 诚实失败分类)
 * ═══════════════════════════════════════════════════════════════
 * 【为什么需要这个模块】
 * inc-227 之前 memory_search 的失败面只有单态: catch → `记忆搜索出错: ${String(e)}`。
 * 模型只拿到一行原始错误, 无法区分三种完全不同的处境:
 *   ① 搜索没有完成(子系统不可用) —— 应告知用户并给出可执行的下一步;
 *   ② 搜索完成了但没有匹配(合法空结果) —— 可以换关键词再查;
 *   ③ 搜索完成了但质量降级(静默回落) —— 结果可用但语义相关性打折。
 * 把 ① 说成 ② 会让模型对用户讲「我不记得」—— 搜索根本没发生, 「不记得」是无据断言;
 * 把 ③ 说成正常结果会让模型把降级结果当完整结果用。三态必须分开, 且每一态都要诚实。
 *
 * 【对标融合(openclaw tools.shared.ts / search-deadline.ts 源码实取)】
 * openclaw buildMemorySearchUnavailableResult 返回三态结构化结果:
 *   { results: [], disabled, unavailable, error, warning, action, debug }
 * —— warning 一句话说明「为什么不可用」, action 给具体处置, error 保留原始原因;
 * 分类法: 规范错误码 > 正则(配额/运行时缺位) > deadline 归属 > 默认(嵌入/提供方错误)。
 * 两条关键纪律(源码注释实取):
 *   · 归属先于文本: 「是不是本工具自己的超时」由对象归属判定(WeakSet 注册, 对象同一性),
 *     不按消息文本 —— 提供方错误可以与超时文本一模一样, catch 侧扁平化成字符串后无从区分;
 *   · 裸 429 不必然是配额错误 —— 配额正则收窄为 insufficient_quota 等无歧义词组。
 * 本项目 ErrorClassifier.ts 已有同精神纪律(结构化信号优先, 字符串兜底收窄为无歧义词组),
 * 本模块是同一纪律在记忆搜索工具面的落地。
 *
 * 【超越 openclaw 的一步: 降级诚实】
 * EmbeddingService 在提供方失败时静默降级 stub 伪向量(M3 时代「零配置记忆修复」决策 ——
 * 可用性优先是正确的), 但降级事件只落 warn 日志, 模型不知道语义路已失效, 会把
 * 字面匹配结果当语义结果用。openclaw 的 unavailable 三态覆盖「整个搜索没完成」,
 * 覆盖不了「搜索完成了但降级了」—— 本模块增加降级事件记录:
 *   · EmbeddingService 回落时 recordEmbeddingDegradation 记录(模型名 + 原因);
 *   · 工具侧在时间窗内读到则如实披露「本次结果以字面匹配为主」。
 * 降级记录不因后续成功而提前清除: embedText 的缓存会保留降级期写入的伪向量,
 * 提供方恢复后缓存命中仍可能返回降级向量 —— 窗口期内持续披露才是诚实口径。
 *
 * 【设计】
 *   · 纯函数 + 模块级状态, 零 LLM、零 IO; 一切非法输入回落 unknown(诚实不依赖输入合法);
 *   · 分类优先级: 结构化归属(AbortError / code) > HTTP 状态码(适配层统一 `HTTP {status}` 形态,
 *     EmbeddingService 实取: `Embedding API HTTP {status} ...` / `Ollama HTTP {status}`) >
 *     无歧义词组兜底 > unknown;
 *   · 本模块只描述「记忆搜索子系统」的失败分类, 不与 ErrorClassifier(提供方重试决策)耦合 ——
 *     后者管「要不要重试」, 本模块管「怎么向模型如实解释」。
 *
 * 【工具家族统一(inc-228)】
 * openclaw 的失败-空结果区分纪律是全家族性的(memory-read-tool.ts 实取: memory_get 失败返回
 * { status: 'error', code: 'MEMORY_READ_FAILED', error } 结构化结果, status 'not_found' 与 'error'
 * 两态分立), 不止搜索面。本模块以 buildMemoryToolFailureError(surface, error) 统一六个记忆工具
 * 的失败渲染: 分类法共享(错误驱动的类别与处置), honestNote 按工具面区分「未完成」与对应
 * 「空结果」语义(读取未完成 ≠ 记忆不存在 / 写入未完成 ≠ 已生效 / …), 防模型无据断言。
 */

export type MemoryFailureKind =
  | 'timeout'    // 超时/中止 —— 可能瞬时, 重试有意义
  | 'rate-limit' // 限流/配额耗尽 —— 立即重试无意义, 需退避
  | 'config'     // 配置/凭证问题 —— 重试无意义, 需人工修正配置
  | 'provider'   // 服务不可达/网络抖动 —— 可能瞬时, backoff 后重试
  | 'storage'    // 本地存储/权限问题 —— 重试无意义, 需环境修复
  | 'unknown'    // 未识别 —— 诚实兜底: 承认不知道原因

export interface MemoryFailureClassification {
  kind: MemoryFailureKind
  /** 一句话解释为什么搜索不可用(面向模型/用户) */
  warning: string
  /** 具体处置建议(面向模型: 下一步能做什么) */
  action: string
}

const KIND_LABEL: Record<MemoryFailureKind, string> = {
  timeout: '超时',
  'rate-limit': '限流/配额',
  config: '配置/凭证',
  provider: '服务不可达',
  storage: '存储/权限',
  unknown: '未识别',
}

/** 从错误文本抽 HTTP 状态码 —— 适配层统一 `XXX HTTP {status} ...` 形态(最可靠信号, ErrorClassifier 同纪律)。 */
function extractStatus(msg: string): number | null {
  const m = msg.match(/\bHTTP\s+(\d{3})\b/i)
  if (m) return Number(m[1])
  const m2 = msg.match(/(?:^|\s)([1-5]\d{2})(?:\s|$|:)/)
  return m2 ? Number(m2[1]) : null
}

/**
 * 分类一个记忆搜索失败。优先级: 结构化归属 > HTTP 状态码 > 无歧义词组 > unknown。
 * openclaw 归属纪律的本项目适配: AbortError / code 是「归属级」信号(谁中止的由错误对象自身回答),
 * 纯文本 'timed out' 只作为词组兜底 —— 两者的 warning 措辞都承认可能性, 不做过度断言。
 */
export function classifyMemorySearchFailure(error: unknown): MemoryFailureClassification {
  const msg = error instanceof Error ? error.message : String(error)
  const lower = msg.toLowerCase()

  // ── 0. 结构化归属优先(openclaw search-deadline.ts: 文本可以伪造超时, 归属不能) ──
  if (error instanceof Error && error.name === 'AbortError') {
    return {
      kind: 'timeout',
      warning: '搜索被中止或超时 —— 可能是嵌入服务响应慢或瞬时问题',
      action: '稍后重试一次; 若持续发生, 检查嵌入服务(ollama/API)可达性或减小 topK',
    }
  }
  const errCode = typeof (error as { code?: unknown } | null)?.code === 'string'
    ? (error as { code: string }).code
    : undefined
  if (errCode === 'ABORT_ERR' || errCode === 'UND_ERR_CONNECT_TIMEOUT') {
    return {
      kind: 'timeout',
      warning: '搜索被中止或连接超时 —— 可能是嵌入服务响应慢或瞬时问题',
      action: '稍后重试一次; 若持续发生, 检查嵌入服务(ollama/API)可达性或减小 topK',
    }
  }

  // ── 1. HTTP 状态码(适配层 `HTTP {status}` 形态, 最可靠) ──
  const status = extractStatus(msg)
  if (status !== null) {
    if (status === 429) {
      return {
        kind: 'rate-limit',
        warning: '嵌入服务限流或配额受限 —— 立即重试只会更糟',
        action: '等待一段时间后再重试; 若持续, 检查嵌入服务商的配额与限流策略',
      }
    }
    if (status === 400 || status === 401 || status === 403 || status === 404 || status === 422) {
      return {
        kind: 'config',
        warning: '嵌入配置或凭证被服务拒绝 —— 重试同样输入无意义',
        action: '检查嵌入配置(API Key / baseUrl / 模型名)后重试; 修复前记忆搜索只能依赖关键词路',
      }
    }
    if (status >= 500) {
      return {
        kind: 'provider',
        warning: '嵌入服务端错误 —— 可能是瞬时问题',
        action: 'backoff 后重试一次; 若持续, 检查嵌入服务状态(ollama 是否运行 / API 是否可达)',
      }
    }
  }

  // ── 2. 无歧义词组兜底(ErrorClassifier 同纪律: 不做单字/歧义匹配) ──
  // openclaw 配额正则实取收窄: 裸 429 不算配额证据, 词组必须无歧义。
  if (/\b(?:insufficient[_ ]quota|quota[_ ](?:exceeded|exhausted)|exceeded your current quota)\b/.test(lower)) {
    return {
      kind: 'rate-limit',
      warning: '嵌入服务配额耗尽 —— 立即重试只会更糟',
      action: '充值或切换嵌入服务商后重试; 等待配额恢复期间记忆搜索只能依赖关键词路',
    }
  }
  if (/\bmissing api key\b/i.test(msg) || /缺少\s*api\s*key/i.test(msg) || /\bapi key\b.*(invalid|missing|not set)/i.test(lower)) {
    return {
      kind: 'config',
      warning: '嵌入 API Key 缺失或无效 —— 重试同样输入无意义',
      action: '在设置中配置嵌入 API Key 后重试; 修复前记忆搜索只能依赖关键词路',
    }
  }
  if (/\b(?:timeout|timed out|etimedout)\b/.test(lower) || /\baborted\b/.test(lower)) {
    return {
      kind: 'timeout',
      warning: '搜索超时 —— 可能是嵌入服务响应慢或瞬时问题',
      action: '稍后重试一次; 若持续发生, 检查嵌入服务(ollama/API)可达性或减小 topK',
    }
  }
  if (/\b(?:econnrefused|econnreset|enotfound|epipe|socket hang up|fetch failed|network error)\b/.test(lower)) {
    return {
      kind: 'provider',
      warning: '嵌入服务不可达或网络抖动 —— 可能是瞬时问题',
      action: 'backoff 后重试一次; 若持续, 检查嵌入服务状态(ollama 是否运行 / 网络是否可达)',
    }
  }
  if (/\b(?:enoent|eacces|eperm|enospc)\b/.test(lower) || /no space|disk (full|error)/i.test(msg)) {
    return {
      kind: 'storage',
      warning: '本地存储或权限问题 —— 重试无意义',
      action: '检查应用数据目录的磁盘空间与读写权限后重试',
    }
  }

  // ── 3. unknown: 诚实兜底 —— 承认不知道原因, 不猜测 ──
  return {
    kind: 'unknown',
    warning: '未识别的错误 —— 无法确定具体原因',
    action: '重试一次; 若仍失败, 查看应用日志中对应工具的失败条目并把情况如实告知用户',
  }
}

/**
 * 渲染三态诚实失败文本(openclaw unavailable/warning/action 等价语义的本项目形态)。
 * 结构: 类别 → 原因(warning) → 建议动作(action) → 原始错误(截断) → 空结果区分声明。
 * 最后一行是关键: 运行时把失败工具的结果渲染为 `Error: {error}` 单通道,
 * 「未完成」与对应「空结果」的区分必须由文本自身承载, 模型才不会无据断言。
 */
export type MemoryToolFailureSurface = 'search' | 'read' | 'write' | 'graph' | 'timeline' | 'community'

interface MemoryToolFailureProfile {
  toolName: string
  /** 诚实声明: 区分「未完成」与该工具面的「空结果」语义(面向模型) */
  honestNote: string
}

/**
 * 六个记忆工具的失败面画像(openclaw 全家族失败-空结果分立的适配:
 * memory_get 的 status 'not_found' 与 'error' 两态分立, memory-read-tool.ts 实取)。
 * 分类法共享(错误驱动), honestNote 工具面专属。
 */
const TOOL_FAILURE_PROFILES: Record<MemoryToolFailureSurface, MemoryToolFailureProfile> = {
  search: {
    toolName: 'memory_search',
    honestNote: '这是搜索未完成, 不是「没有相关记忆」—— 不要据此断言记忆库状态, 更不要编造记忆内容。',
  },
  read: {
    toolName: 'memory_read',
    honestNote: '这是读取未完成, 不是「该记忆不存在」—— 不要据此断言记忆不存在, 可稍后重试。',
  },
  write: {
    toolName: 'memory_write',
    honestNote: '这是写入未完成, 记忆可能没有保存 —— 不要假设写入已生效, 可重试或如实告知用户。',
  },
  graph: {
    toolName: 'memory_graph',
    honestNote: '这是查询未完成, 不是「没有关系」—— 不要据此断言图谱状态。',
  },
  timeline: {
    toolName: 'memory_timeline',
    honestNote: '这是回放未完成, 不是「没有时序事实」—— 不要据此断言该记忆没有状态事实。',
  },
  community: {
    toolName: 'memory_community',
    honestNote: '这是查询未完成, 不是「没有社区摘要」—— 不要据此断言社区构建状态。',
  },
}

/**
 * 记忆工具家族统一的三态诚实失败渲染(inc-228)。surface 非法按 search 面回落 ——
 * 诚实不依赖输入合法(与本模块一切非法输入回落中性的口径一致)。
 */
export function buildMemoryToolFailureError(surface: MemoryToolFailureSurface, error: unknown): string {
  const p = TOOL_FAILURE_PROFILES[surface] ?? TOOL_FAILURE_PROFILES.search
  const c = classifyMemorySearchFailure(error)
  const raw = (error instanceof Error ? error.message : String(error)).slice(0, 200)
  return [
    `${p.toolName} 当前不可用(类别: ${KIND_LABEL[c.kind]})。`,
    `原因: ${c.warning}`,
    `建议动作: ${c.action}`,
    `原始错误: ${raw}`,
    `注意: ${p.honestNote}`,
  ].join('\n')
}

/** 搜索面入口(inc-227 公共契约, 保持稳定) —— 委托 buildMemoryToolFailureError('search', ...)。 */
export function buildMemorySearchUnavailableError(error: unknown): string {
  return buildMemoryToolFailureError('search', error)
}

// ============ 降级状态(EmbeddingService 写, 工具侧时间窗内读) ============

export interface EmbeddingDegradationRecord {
  /** 降级发生时刻(ms epoch) */
  at: number
  /** 发生降级的嵌入模型名 */
  model: string
  /** 降级原因(截断 200 字) */
  reason: string
}

let lastDegradation: EmbeddingDegradationRecord | null = null

/** EmbeddingService 回落 stub 时调用 —— 只记录, 不抛(记录失败不应影响搜索本身)。 */
export function recordEmbeddingDegradation(model: string, reason: string): void {
  lastDegradation = {
    at: Date.now(),
    model: model || 'unknown',
    reason: String(reason).slice(0, 200),
  }
}

/**
 * 时间窗内读取最近一次降级记录。窗口语义: 「最近发生过回落」而不是「当前正在回落」——
 * embedText 缓存会保留降级期的伪向量, 提供方恢复后缓存命中仍可能返回降级向量,
 * 故窗口期内持续披露(调用方自定窗口, 建议 10 分钟量级)。
 * windowMs 非法(非有限数/≤0)按缺位处理返回 null —— 防御式口径与 recall 主链一致。
 */
export function getRecentEmbeddingDegradation(windowMs: number): EmbeddingDegradationRecord | null {
  if (!lastDegradation) return null
  if (typeof windowMs !== 'number' || !Number.isFinite(windowMs) || windowMs <= 0) return null
  const age = Date.now() - lastDegradation.at
  if (age < 0 || age > windowMs) return null
  return lastDegradation
}

/** 测试复位(ProcessLimiter.__resetForTest / SearchRegistry.resetForTest 同精神)。 */
export function resetMemorySearchHealthForTests(): void {
  lastDegradation = null
}
