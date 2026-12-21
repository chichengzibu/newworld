/**
 * New World - 命令面板跨域检索源 (inc-408)
 *
 * 从 CommandPalette.vue 抽出的**纯函数**索引构建层,让「会话搜索 / 技能搜索」
 * 可以脱离 Vue 组件挂载单独单测。设计参照:
 *   - Raycast / Linear 命令面板: 面板不只是导航清单,而是跨数据域的即时检索入口;
 *   - VS Code Quick Open: 结果按域分组 + 相关性排序 + 数量帽,避免长列表淹没键盘流。
 *
 * 纪律:
 *   - fuzzyMatch 语义与原 CommandPalette.vue 内联版逐字符一致(子串强匹配 2 /
 *     字符顺序匹配 1 / 不匹配 0),迁移不改打分口径;
 *   - 本模块不做 IO —— 数据拉取(技能列表)留在组件层,失败 fail-open;
 *   - 输入一律做形状守卫,畸形元素静默跳过而不是抛错(面板不该因一条脏数据崩掉)。
 */

import i18n from '@/locales'

/** 会话最小形状(与 stores/chat.ts Conversation 结构兼容的只读子集) */
export interface PaletteConversationLike {
  id: string
  title: string
  status: string
  pinned: boolean
  updatedAt: number
}

/** 技能最小形状(与 electron-api.d.ts SkillSummary 兼容的只读子集) */
export interface PaletteSkillLike {
  id: string
  name: string
  description?: string
  enabled: boolean
  triggerKeywords?: string[]
  usageCount?: number
}

export interface PaletteSourceItem {
  /** 展示用唯一 id(带域前缀,防跨域碰撞) */
  id: string
  /** 原始数据 id(会话/技能本体),调用方执行动作用它,不做前缀反解 */
  refId: string
  kind: 'conversation' | 'skill'
  title: string
  subtitle: string
  icon: string
  keywords: string[]
  badge?: string
}

/**
 * 模糊匹配打分(自 CommandPalette.vue 原样迁移):
 * 子串包含 = 2(强匹配);字符按顺序全部出现 = 1;否则 0。
 */
export function fuzzyMatch(needle: string, haystack: string): number {
  if (!needle) return 1
  const n = needle.toLowerCase()
  const h = haystack.toLowerCase()
  if (h.includes(n)) return 2
  let i = 0
  for (const ch of h) {
    if (ch === n[i]) i++
    if (i === n.length) return 1
  }
  return 0
}

function safeStr(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

/**
 * 会话检索项: 只取 active 会话,相关性 → 置顶 → 最近更新排序,数量帽默认 8。
 * excludeIds 用于去掉「最近对话」组已展示的条目,避免同一会话出现两次。
 */
export function buildConversationItems(
  conversations: readonly unknown[] | null | undefined,
  opts?: { query?: string; limit?: number; excludeIds?: readonly string[] },
): PaletteSourceItem[] {
  const query = safeStr(opts?.query).trim()
  const limit = opts?.limit && opts.limit > 0 ? opts.limit : 8
  const exclude = new Set(opts?.excludeIds ?? [])
  if (!Array.isArray(conversations)) return []

  const scored: Array<{ item: PaletteSourceItem; score: number; pinned: boolean; updatedAt: number }> = []
  for (const raw of conversations) {
    if (!raw || typeof raw !== 'object') continue
    const c = raw as Record<string, unknown>
    const id = safeStr(c.id)
    const title = safeStr(c.title)
    if (!id || !title) continue
    if (c.status !== 'active') continue
    if (exclude.has(id)) continue
    const score = query ? fuzzyMatch(query, title) : 1
    if (query && score === 0) continue
    scored.push({
      score,
      pinned: c.pinned === true,
      updatedAt: typeof c.updatedAt === 'number' ? c.updatedAt : 0,
      item: {
        id: `conv-${id}`,
        refId: id,
        kind: 'conversation',
        title,
        subtitle: i18n.global.t('palette.conversationSubtitle'),
        icon: 'ChatLineRound',
        keywords: ['conversation', 'huihua', '对话', '会话', id],
      },
    })
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    return b.updatedAt - a.updatedAt
  })
  return scored.slice(0, limit).map((s) => s.item)
}

/**
 * 技能检索项: 启用优先,名称/描述/触发词都可命中,数量帽默认 6。
 * 停用技能保留但打「已停用」徽章 —— 用户搜得到但知道为什么不可用。
 */
export function buildSkillItems(
  skills: readonly unknown[] | null | undefined,
  opts?: { query?: string; limit?: number },
): PaletteSourceItem[] {
  const query = safeStr(opts?.query).trim()
  const limit = opts?.limit && opts.limit > 0 ? opts.limit : 6
  if (!Array.isArray(skills)) return []

  const scored: Array<{ item: PaletteSourceItem; score: number; enabledFirst: number }> = []
  for (const raw of skills) {
    if (!raw || typeof raw !== 'object') continue
    const s = raw as Record<string, unknown>
    const id = safeStr(s.id)
    const name = safeStr(s.name)
    if (!id || !name) continue
    const description = safeStr(s.description)
    const keywords = Array.isArray(s.triggerKeywords)
      ? s.triggerKeywords.filter((k): k is string => typeof k === 'string')
      : []
    let score = 1
    if (query) {
      score = Math.max(
        fuzzyMatch(query, name),
        fuzzyMatch(query, description),
        ...keywords.map((k) => fuzzyMatch(query, k)),
      )
      // 名称命中加权,保证「按名字搜」优先于「按描述撞大运」
      if (score > 0 && fuzzyMatch(query, name) > 0) score += 0.5
      if (score === 0) continue
    }
    const enabled = s.enabled === true
    scored.push({
      score,
      enabledFirst: enabled ? 1 : 0,
      item: {
        id: `skill-${id}`,
        refId: id,
        kind: 'skill',
        title: name,
        subtitle: description || i18n.global.t('palette.skillSubtitle'),
        icon: 'Tools',
        keywords: ['skill', 'jineng', '技能', id, ...keywords],
        badge: enabled ? undefined : i18n.global.t('palette.disabledBadge'),
      },
    })
  }

  scored.sort((a, b) => {
    if (b.enabledFirst !== a.enabledFirst) return b.enabledFirst - a.enabledFirst
    if (b.score !== a.score) return b.score - a.score
    return 0
  })
  return scored.slice(0, limit).map((s) => s.item)
}
