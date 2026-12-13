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
 *    每群覆盖与 bot 线程策略(openclaw requireMentionInBotThreads / resolveBotThreadMentionPolicy)留 backlog;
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
