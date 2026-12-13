/**
 * New World - electron/channel/GroupReplyPolicy (inc-254)
 *
 * 群聊回复门控 —— 群消息是否分派给回复回合的纯函数策略原语(无 IO)。
 *
 * 取证(openclaw main, 活体实取 .tmp-build-logs/inc254-*):
 *  - extensions/feishu/src/policy.ts resolveFeishuReplyPolicy(265-292):
 *    requireMention = groups.<chatId>.requireMention ?? channels.<ch>.requireMention ?? (groupPolicy !== "open");
 *    注释明言 open 策略下缺省 false —— 非文本消息(图片等)无法携带 @ 提及, 仍需送达 agent;
 *    allowlist 策略下缺省 true(准入 + 提及双重门)。
 *  - extensions/feishu/src/bot.ts(360, 405-425, 1401): DM 永不要求提及(requireMention 初始 false,
 *    仅群覆盖); 未提及 → "did not mention bot" 不分派(记入 pending history, 非静默丢弃);
 *    分派条件 ctx.mentionedBot || !requireMention(1401)。
 *
 * 本项目映射(单账号通道, 偏离如实声明):
 *  - 无 account/groups.<chatId> 两层配置面 → v1 仅通道级 requireMention 布尔(IMConfig.requireMention);
 *    bot 线程策略已于 inc-274 闭合(requireMentionInBotThreads 三态覆盖); 每群覆盖已于 inc-275 闭合
 *    (groupMentions 字段, openclaw groups.<chatId>.requireMention 等价); account 层覆盖仍无对应物(单账号通道);
 *  - 无 groupPolicy 准入概念(本项目准入面独立: IMInboundGuard / 权限管理器) →
 *    缺省 false 保持既有逐条回复行为, 显式 opt-in; openclaw 缺省随准入策略 —— 偏离如实声明;
 *  - canDetectMention=false(平台缺检测所需身份)时不静默: 无法评估提及 → 保持可响应。
 *    与 ack 门控「缺事实不 ack」方向相反 —— ack 宁缺毋假, 门控宁响应勿缄默, 语义均如实。
 */

/**
 * normalizeGroupRequireMention —— 通道级 requireMention 开关归一。
 * 只收显式 true 启用门控(缺位/undefined/false/非布尔一律 false = 关闭),
 * 与 normalizeImplicitMentionsConfig 同纪律(只收显式布尔, 未知值丢弃)。
 */
export function normalizeGroupRequireMention(channelConfig: { requireMention?: unknown } | undefined): boolean {
  return channelConfig?.requireMention === true
}

/**
 * 【inc-274】normalizeRequireMentionInBotThreads —— bot 线程提及覆盖三态归一(openclaw
 * requireMentionInBotThreads 契约等价, src/config/types.telegram.ts 活体实取):
 * true = bot 所有权线程仅显式提及有效(隐式提及失效); false = bot 所有权线程免提及;
 * undefined = 不覆盖(跟随通道级 requireMention 门控)。
 * 只收显式布尔(undefined/缺位/非布尔一律 → undefined = 不覆盖), 与 normalizeGroupRequireMention 同纪律。
 */
export function normalizeRequireMentionInBotThreads(
  channelConfig: { requireMentionInBotThreads?: unknown } | undefined,
): boolean | undefined {
  const v = channelConfig?.requireMentionInBotThreads
  return v === true || v === false ? v : undefined
}

export interface GroupReplyDecisionInput {
  /** 会话类型(入站消息事实); 缺位 = 平台未声明 → 按非群处理(不门控) */
  conversationType: 'direct' | 'group' | undefined
  /** 门控是否启用(normalizeGroupRequireMention 产出) */
  requireMention: boolean
  /** 平台侧是否具备 mention 检测所需身份(Telegram getMe / Discord READY / 飞书 mentions 数组) */
  canDetectMention: boolean
  /** 有效提及: 显式提及 || 隐式提及经 allowlist 过滤(resolveImplicitMentionDecision 产出) */
  effectiveWasMentioned: boolean
}

export interface GroupReplyDecision {
  dispatch: boolean
  /** 静默原因(诚实回执: 仅 dispatch=false 时产出) */
  suppressReason?: 'mention-required'
}

/**
 * resolveGroupReplyDecision —— 群回复门控决策(openclaw mentionedBot || !requireMention 等价)。
 *  - 非群(direct/缺位) → 一律分派(DM 永不要求提及, openclaw bot.ts 360 纪律);
 *  - 群 + 门控关 → 分派(保持既有行为);
 *  - 群 + 门控开 + 平台无法检测提及 → 分派(缺事实 → 保持可响应, 不静默);
 *  - 群 + 门控开 + 可检测 + 有效提及 → 分派;
 *  - 群 + 门控开 + 可检测 + 无提及 → 静默(suppressReason mention-required)。
 */
export function resolveGroupReplyDecision(input: GroupReplyDecisionInput): GroupReplyDecision {
  if (input.conversationType !== 'group') return { dispatch: true }
  if (!input.requireMention) return { dispatch: true }
  if (!input.canDetectMention) return { dispatch: true }
  if (input.effectiveWasMentioned) return { dispatch: true }
  return { dispatch: false, suppressReason: 'mention-required' }
}
/**
 * 【inc-275】每群提及策略条目(openclaw groups.<chatId> 契约等价)。
 * 取证(活体实取 .tmp-build-logs/inc275-*):
 *  - src/config/types.telegram.ts(inc273 归档) TelegramAccountConfig.groups?: Record<string, TelegramGroupConfig>
 *    —— 每群配置表是一等契约字段;
 *  - src/config/group-policy.ts resolveChannelGroupRequireMention: 精确群组条目 + '*' 缺省 →
 *    buildSelectedGroupScope 投影(只收 typeof === 'boolean' 显式布尔) → resolveScopeRequireMention;
 *  - src/config/group-scope-tree.ts resolveFromScopes: 字段级级联 —— 选中节点字段缺位 → '*' 缺省节点 → 缺位;
 *  - extensions/feishu/src/policy.ts(inc-254 取证): groups.<chatId>.requireMention ?? channels.<ch>.requireMention ?? 缺省.
 * 【inc-276】扩展: 条目另携 requireMentionInBotThreads 三态(openclaw feishu configuredBotThreadMention
 * group ?? account 继承等价, .tmp-build-logs/inc276-* 活体取证; 群条目契约继承同字段 types.telegram.ts).
 */
export interface GroupMentionPolicy {
  requireMention?: boolean
  /** 【inc-276】每群 bot 线程提及覆盖三态(openclaw requireMentionInBotThreads 等价; 群条目继承同字段) */
  requireMentionInBotThreads?: boolean
}

/** 每群覆盖条目上限与键长界(inc-268 failureNoticeGovernance overrides 同界; openclaw 无显式界, 本项目有界纪律) */
export const GROUP_MENTION_MAX_ENTRIES = 100
export const GROUP_MENTION_KEY_MAX_LENGTH = 200

/**
 * normalizeGroupMentions —— 每群提及覆盖归一(openclaw buildSelectedGroupScope 投影纪律等价:
 * 只收显式布尔; + 本项目 inc-268 有界纪律: 键 trim 非空 ≤ 200, 原型链键拒收, 条目有界 100,
 * 无显式布尔字段的条目不写(空条目无解析面))。非对象输入 → undefined; 归一后无条目 → undefined.
 */
export function normalizeGroupMentions(groups: unknown): Record<string, GroupMentionPolicy> | undefined {
  if (groups === null || typeof groups !== 'object' || Array.isArray(groups)) return undefined
  const out: Record<string, GroupMentionPolicy> = {}
  let count = 0
  for (const [rawKey, entry] of Object.entries(groups as Record<string, unknown>)) {
    if (count >= GROUP_MENTION_MAX_ENTRIES) break
    if (rawKey === '__proto__' || rawKey === 'constructor' || rawKey === 'prototype') continue
    const key = rawKey.trim()
    if (!key || key.length > GROUP_MENTION_KEY_MAX_LENGTH) continue
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
    // 【inc-276】条目携双字段(requireMention / requireMentionInBotThreads), 逐项只收显式布尔;
    // 至少一个显式布尔才写条目(无显式字段的条目不写 —— 空条目无解析面, inc-275 纪律不变)。
    const src = entry as { requireMention?: unknown; requireMentionInBotThreads?: unknown }
    const normalized: GroupMentionPolicy = {}
    if (src.requireMention === true || src.requireMention === false) normalized.requireMention = src.requireMention
    if (src.requireMentionInBotThreads === true || src.requireMentionInBotThreads === false) normalized.requireMentionInBotThreads = src.requireMentionInBotThreads
    if (normalized.requireMention === undefined && normalized.requireMentionInBotThreads === undefined) continue
    out[key] = normalized
    count++
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * resolveGroupMentionOverride —— 每群提及覆盖解析(openclaw resolveFromScopes 字段级级联等价:
 * 精确会话键 > 大小写不敏感会话键 [inc-281] > '*' 通配 > 缺位 = 跟随通道级)。hasOwn 严格键查找(原型链不命中)。
 * chatId 空/缺位 → undefined(无解析面, 与 inc-268 空会话 ID 不写同精神)。
 */
/**
 * 【inc-276】pickGroupScopedBoolean —— 每群条目字段级级联私有助手(openclaw resolveFromScopes 纪律等价:
 * 条目无该字段则级联续探, 字段间不串扰)。
 * 【inc-281】键级联升三层(openclaw resolveFeishuExplicitGroupConfigKey + resolveScopeKeyCaseInsensitive 等价):
 * 精确会话键 > 大小写不敏感会话键(两侧 trim + toLowerCase, 插入序首键命中, '*' 除外) > '*' 通配 > 缺位.
 * hasOwn 严格查找(原型链不命中)。
 */
function pickGroupScopedBoolean(
  groups: Record<string, GroupMentionPolicy> | undefined,
  chatId: string | null | undefined,
  field: 'requireMention' | 'requireMentionInBotThreads',
): boolean | undefined {
  if (!groups) return undefined
  const id = chatId?.trim()
  if (!id) return undefined
  // 层 1: 精确会话键(inc-268/275 纪律不变: hasOwn 严格查找, 原型链不命中)
  if (Object.prototype.hasOwnProperty.call(groups, id)) {
    const v = groups[id]?.[field]
    if (v === true || v === false) return v
  }
  // 层 2: 大小写不敏感(inc-281, openclaw resolveFeishuExplicitGroupConfigKey CI 层 +
  // resolveScopeKeyCaseInsensitive 等价: 两侧 trim + toLowerCase, 插入序首键命中, '*' 除外;
  // 字段级级联 —— 候选条目无该字段续下一候选, openclaw resolveFromScopes value !== undefined 纪律等价)
  const lowered = id.toLowerCase()
  for (const key of Object.keys(groups)) {
    if (key === '*') continue
    if (key.trim().toLowerCase() !== lowered) continue
    const v = groups[key]?.[field]
    if (v === true || v === false) return v
  }
  // 层 3: '*' 通配(inc-268/275 纪律不变)
  if (Object.prototype.hasOwnProperty.call(groups, '*')) {
    const v = groups['*']?.[field]
    if (v === true || v === false) return v
  }
  return undefined
}

export function resolveGroupMentionOverride(
  groups: Record<string, GroupMentionPolicy> | undefined,
  chatId: string | null | undefined,
): boolean | undefined {
  return pickGroupScopedBoolean(groups, chatId, 'requireMention')
}

/**
 * 【inc-276】resolveGroupBotThreadMentionOverride —— 每群 bot 线程提及覆盖解析(openclaw feishu
 * bot-thread-mentions.ts configuredBotThreadMention 等价: groupConfig?.requireMentionInBotThreads ??
 * account.config.requireMentionInBotThreads; .tmp-build-logs/inc276-* 活体取证)。字段级级联与
 * resolveGroupMentionOverride 同一(精确 > 大小写不敏感 [inc-281] > '*' > 缺位, 字段间不串扰 —— 条目无该字段 → 次层级 → 缺位);
 * 缺位 = 回落通道级三态(InboundBridge 消费, 消费序 = 每群 ?? 通道级)。
 */
export function resolveGroupBotThreadMentionOverride(
  groups: Record<string, GroupMentionPolicy> | undefined,
  chatId: string | null | undefined,
): boolean | undefined {
  return pickGroupScopedBoolean(groups, chatId, 'requireMentionInBotThreads')
}
