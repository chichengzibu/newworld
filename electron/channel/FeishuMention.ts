/**
 * New World - electron/channel/FeishuMention(inc-318)
 * ═══════════════════════════════════════════════════════════════
 * 飞书提及渲染归一 —— openclaw extensions/feishu/src/mention.ts 融合等价(纯函数无 IO)。
 *
 * 【对标取证(归档 .tmp-build-logs/inc318-openclaw-feishu-mention.ts, 3835B 活体实取)】
 *  - normalizeFeishuMentionSource: 入站文本中的提及占位键(@_user_N) → <at user_id="open_id">name</at>
 *    (id 缺位回落 @name); name 内 < > 转义; 键最长优先排序 + 正则转义(防 @_user_1 前缀误替换 @_user_11)。
 *  - isFeishuBroadcastMention: key @all/@_all 或 id 三元(open_id/user_id/union_id)任意为 all —— 广播提及。
 *
 * 【与 openclaw 的偏离(如实声明)】
 *  - CommandSource range 保护不移植(openclaw replaceChannelCommandSource 跳过命令区间) ——
 *    本项目入站路径无命令区间概念, 键 token 全局替换(@_user_N 为飞书平台生成占位符, 用户自 typed 撞名概率低);
 *  - extractMentionTargets / isMentionForwardRequest / buildMentionedCardContent 本轮不移植
 *    (出站 at 渲染与转发治理需真实消费面, 挂账 backlog);
 *  - mentions 条目按不可信输入逐字段形状校验(与平台事件面同纪律), 非法条目跳过不编造。
 */

/** 正则元字符转义(openclaw escapeRegExp 等价) */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * openclaw isFeishuBroadcastMention 等价: key @all/@_all 或 id 三元任意为 all ——
 * 广播提及(ack 语义包含机器人)。条目按不可信输入校验, 非法形态 false。
 */
export function isFeishuBroadcastMention(mention: unknown): boolean {
  if (!mention || typeof mention !== 'object' || Array.isArray(mention)) return false
  const m = mention as { key?: unknown; id?: unknown }
  const key = typeof m.key === 'string' ? m.key.trim().toLowerCase() : ''
  if (key === '@all' || key === '@_all') return true
  const id = m.id && typeof m.id === 'object' && !Array.isArray(m.id) ? (m.id as Record<string, unknown>) : undefined
  return [id?.open_id, id?.user_id, id?.union_id].some(
    (v) => typeof v === 'string' && v.trim().toLowerCase() === 'all',
  )
}

/**
 * openclaw normalizeFeishuMentionSource 等价(入站文本提及渲染归一):
 * 提及占位键(@_user_N) → <at user_id="open_id">name</at>; id 缺位 → @name 回落。
 * name 内 < > 转义(at 标签内); 键最长优先 + 正则转义; mentions 缺位/空/全非法 → 原样返回。
 */
export function normalizeFeishuMentionText(text: string, mentions: unknown): string {
  if (!Array.isArray(mentions) || mentions.length === 0) return text
  const replacements = new Map<string, string>()
  for (const item of mentions) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const m = item as { key?: unknown; id?: unknown; name?: unknown }
    const key = typeof m.key === 'string' ? m.key.trim() : ''
    if (!key) continue
    // id 双形态: v2 对象 { open_id } / v1 字符串(openclaw typeof mention.id === 'string' 等价)
    const idObj = m.id && typeof m.id === 'object' && !Array.isArray(m.id) ? (m.id as { open_id?: unknown }) : undefined
    const mentionId =
      typeof m.id === 'string' ? m.id.trim() : typeof idObj?.open_id === 'string' ? idObj.open_id.trim() : ''
    const name = typeof m.name === 'string' ? m.name : ''
    const escapedName = name.replace(/</g, '&lt;').replace(/>/g, '&gt;')
    replacements.set(key, mentionId ? `<at user_id="${mentionId}">${escapedName}</at>` : `@${name}`)
  }
  if (replacements.size === 0) return text
  // 键最长优先排序(openclaw toSorted((a, b) => b.length - a.length) 等价, 防前缀误替换)
  const keys = [...replacements.keys()].sort((a, b) => b.length - a.length).map(escapeRegExp)
  return text.replace(new RegExp(keys.join('|'), 'g'), (match) => replacements.get(match) ?? match)
}
