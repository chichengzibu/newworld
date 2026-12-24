<!--
  Command Palette - 全局命令面板 (Cmd+K / Ctrl+K)

  能力:
    1. 模糊搜索所有路由(标题 / 路径 / 描述)
    2. 触发最近 5 个会话(Chat only)
    3. 触发技能 / 模板 / 模型(可扩展)
    4. 快速执行:跳转 / 创建 / 切换主题

  设计参考:Linear / Raycast / Cursor
-->
<template>
  <Teleport to="body">
    <Transition name="palette-fade">
      <div
        v-if="open"
        class="palette-backdrop"
        @click.self="close"
        role="dialog"
        aria-modal="true"
        :aria-label="t('palette.aria')"
      >
        <div class="palette" @keydown.stop>
          <div class="palette-input-wrap">
            <el-icon class="palette-search-icon"><Search /></el-icon>
            <input
              ref="inputRef"
              v-model="query"
              type="text"
              class="palette-input"
              :placeholder="placeholder"
              autocomplete="off"
              spellcheck="false"
              @keydown.down.prevent="moveSelection(1)"
              @keydown.up.prevent="moveSelection(-1)"
              @keydown.enter.prevent="commit"
              @keydown.esc="close"
            />
            <kbd v-if="!query" class="palette-hint">esc</kbd>
          </div>

          <div class="palette-results" ref="resultsRef">
            <div
              v-for="(group, gi) in groupedResults"
              :key="group.key"
              class="palette-group"
            >
              <div class="palette-group-label">{{ group.label }}</div>
              <button
                v-for="(item, ii) in group.items"
                :key="item.id"
                class="palette-item"
                :class="{
                  active: isActive(gi, ii),
                  'palette-item--recent': item.kind === 'recent',
                }"
                @click="commitItem(item)"
                @mouseenter="setActive(gi, ii)"
              >
                <el-icon v-if="item.icon" class="palette-item-icon">
                  <component :is="item.icon" />
                </el-icon>
                <div class="palette-item-body">
                  <div class="palette-item-title">{{ item.title }}</div>
                  <div v-if="item.subtitle" class="palette-item-subtitle">{{ item.subtitle }}</div>
                </div>
                <span v-if="item.badge" class="palette-item-badge">{{ item.badge }}</span>
                <kbd v-if="isActive(gi, ii)" class="palette-item-kbd">↵</kbd>
              </button>
            </div>

            <div v-if="groupedResults.length === 0" class="palette-empty">
              <span>{{ t('palette.emptyTitle') }}</span>
              <p>{{ t('palette.emptyHint') }}</p>
            </div>
          </div>

          <div class="palette-footer">
            <span><kbd>↑↓</kbd> {{ t('palette.footerSelect') }}</span>
            <span><kbd>↵</kbd> {{ t('palette.footerOpen') }}</span>
            <span><kbd>esc</kbd> {{ t('palette.footerClose') }}</span>
            <span class="palette-footer-spacer" />
            <span class="palette-footer-tip">{{ t('palette.footerTip') }}</span>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted, type Component } from 'vue'
import { useRouter } from 'vue-router'
import { Search } from '@element-plus/icons-vue'
import { useAppStore } from '@/stores/app'
import { useChatStore } from '@/stores/chat'
import { fuzzyMatch, buildConversationItems, buildSkillItems, type PaletteSkillLike } from '@/components/common/palette-sources'
import { buildSettingsItems, buildSettingsRowItems } from '@/utils/settingsCatalog'
import { useI18n } from 'vue-i18n'

interface CommandItem {
  id: string
  kind: 'nav' | 'action' | 'recent' | 'prompt' | 'conversation' | 'skill' | 'settings-tab' | 'settings-section' | 'settings-row'
  title: string
  subtitle?: string
  icon?: Component | string
  badge?: string
  keywords?: string[] // 模糊匹配扩展
  action: () => unknown | Promise<unknown>
  hidden?: boolean
}

const router = useRouter()
const { t } = useI18n()
const appStore = useAppStore()
const chatStore = useChatStore()

const open = ref(false)
const query = ref('')
const inputRef = ref<HTMLInputElement | null>(null)
const resultsRef = ref<HTMLDivElement | null>(null)
const activeGroupIdx = ref(0)
const activeItemIdx = ref(0)
let fillInputTimer: ReturnType<typeof setTimeout> | null = null

const placeholder = computed(() => {
  const hour = new Date().getHours()
  if (hour < 6) return t('palette.greetingNight')
  if (hour < 12) return t('palette.greetingMorning')
  if (hour < 18) return t('palette.greetingAfternoon')
  return t('palette.greetingEvening')
})

// ====== 命令源 ======

const recentConversations = computed<CommandItem[]>(() => {
  try {
    const all = JSON.parse(localStorage.getItem('nw_recent_commands') || '[]') as Array<{
      id: string
      title: string
      ts: number
    }>
    return all
      .sort((a, b) => b.ts - a.ts)
      .slice(0, 5)
      .map((r) => ({
        id: `recent-${r.id}`,
        kind: 'recent',
        title: r.title,
        subtitle: t('palette.recentSubtitle'),
        icon: 'ChatDotRound',
        action: () => router.push({ path: '/chat', query: { c: r.id } }),
      }))
  } catch {
    return []
  }
})

// ====== inc-408: 跨域检索源(会话 / 技能) ======

const skillIndex = ref<PaletteSkillLike[]>([])
const skillIndexLoadedAt = ref(0)

/** 技能索引首次打开时懒加载 + 60s TTL;失败 fail-open(组缺席),绝不阻塞面板。 */
async function ensureSkillIndex(): Promise<void> {
  if (skillIndex.value.length > 0 && Date.now() - skillIndexLoadedAt.value < 60_000) return
  try {
    const res = await (window as any).electronAPI?.skills?.list?.()
    if (res?.success && Array.isArray(res.data)) {
      skillIndex.value = res.data as PaletteSkillLike[]
      skillIndexLoadedAt.value = Date.now()
    }
  } catch (err) {
    console.warn('[CommandPalette] 技能索引加载失败:', err)
  }
}

/** 会话搜索: 仅在有关键词时出组(空查询由「最近对话」组承担),排除最近组已展示条目。 */
const conversationCommands = computed<CommandItem[]>(() => {
  const q = query.value.trim()
  if (!q) return []
  let exclude: string[] = []
  try {
    const all = JSON.parse(localStorage.getItem('nw_recent_commands') || '[]') as Array<{ id: string }>
    exclude = all.slice(0, 5).map((r) => r.id)
  } catch {
    // 最近记录损坏不影响搜索
  }
  return buildConversationItems(chatStore.conversations, { query: q, limit: 8, excludeIds: exclude }).map((it) => ({
    id: it.id,
    kind: 'conversation' as const,
    title: it.title,
    subtitle: it.subtitle,
    icon: it.icon,
    keywords: it.keywords,
    action: () => router.push({ path: '/chat', query: { c: it.refId } }),
  }))
})

/** 技能搜索: 命中名称/描述/触发词;动作先直达技能管理页(执行入口在页内)。 */
const skillCommands = computed<CommandItem[]>(() => {
  const q = query.value.trim()
  if (!q) return []
  return buildSkillItems(skillIndex.value, { query: q, limit: 6 }).map((it) => ({
    id: it.id,
    kind: 'skill' as const,
    title: it.title,
    subtitle: it.subtitle,
    icon: it.icon,
    keywords: it.keywords,
    badge: it.badge,
    action: () => router.push('/skills'),
  }))
})

/** inc-410: 设置域检索 —— 页签直达或基础设置分区直达(深链 ?tab=&sec=)。
 *  inc-411: 行级索引加入 —— 搜某条具体设置(如「开机自启」)直达那一行(深链 ?tab=&sec=&row=),
 *  「设置项」组独立展示,与页签/分区共用同一打分口径与动作构造。 */
const settingsCommands = computed<CommandItem[]>(() => {
  const q = query.value.trim()
  if (!q) return []
  const sources = [...buildSettingsItems({ query: q, limit: 8, tr: t }), ...buildSettingsRowItems({ query: q, limit: 6, tr: t })]
  return sources.map((it) => ({
    id: it.id,
    kind: it.kind,
    title: it.title,
    subtitle: it.subtitle,
    icon: it.icon,
    keywords: it.keywords,
    action: () => router.push({ path: '/settings', query: { ...it.query } }),
  }))
})

/** 【inc-430】回退/分叉命令组: 仅搜索命中时出现(不进默认视图,防默认面板拥挤)。
 *  回退统一走 store.requestRewind(确认框由 Chat.vue 层渲染);面板条目先路由到 /chat
 *  再调用,保证确认框/toast 有挂载面(store 侧注释约定)。
 *  防御读取: checkpoints / currentConversation 在单测 store mock 中可能缺席。 */
const rewindCommands = computed<CommandItem[]>(() => {
  const cps = (chatStore.checkpoints ?? []).filter((c) => !!c.anchorMessageId)
  const toast = (text: string): void => {
    window.dispatchEvent(new CustomEvent('cmd:toast', { detail: { type: 'info', text } }))
  }
  if (cps.length === 0) {
    return [{
      id: 'action-rewind-none', kind: 'action',
      title: t('palette.rewind.noCheckpoints'),
      icon: 'Memo',
      keywords: ['回退', '分叉', '检查点', '撤销', '折叠', 'rewind', 'fork', 'checkpoint', 'undo'],
      action: () => toast(t('palette.rewind.noCheckpoints')),
    }]
  }
  const last = cps[cps.length - 1]
  if (!last) return []
  // 已在 /chat 时直接 resolve —— router.push 到当前路由会 reject NavigationDuplicated,
  // 后续 .then() 不执行(commitItem 虽兜底关面板,但回退动作会丢)
  const goChat = (): Promise<unknown> => {
    const path = router.currentRoute?.value?.path ?? ''
    return path === '/chat' ? Promise.resolve() : router.push('/chat')
  }
  const isRewound = !!chatStore.currentConversation?.rewindTo
  return [
    {
      id: 'action-rewind-prev', kind: 'action',
      title: t('palette.rewind.prevTitle'), subtitle: t('palette.rewind.prevSub'), icon: 'Refresh',
      keywords: ['回退', '分叉', '检查点', '撤销', '折叠', 'rewind', 'fork', 'checkpoint', 'undo'],
      action: () => goChat().then(() => chatStore.requestRewind(last)),
    },
    {
      id: 'action-rewind-fork', kind: 'action',
      title: t('palette.rewind.forkTitle'), subtitle: t('palette.rewind.forkSub'), icon: 'Connection',
      keywords: ['回退', '分叉', '检查点', '撤销', '折叠', 'rewind', 'fork', 'checkpoint', 'undo'],
      action: () => goChat().then(() => chatStore.forkFromCheckpoint(last)),
    },
    {
      id: 'action-rewind-history', kind: 'action',
      title: t('palette.rewind.historyTitle'), subtitle: t('palette.rewind.historySub'), icon: 'Memo',
      keywords: ['回退', '分叉', '检查点', '撤销', '折叠', 'rewind', 'fork', 'checkpoint', 'undo', '历史', 'history'],
      action: () => goChat().then(() => chatStore.openCheckpointHistory()),
    },
    {
      id: 'action-rewind-restore', kind: 'action',
      title: t('palette.rewind.restoreTitle'),
      subtitle: isRewound ? t('palette.rewind.restoreSub') : t('palette.rewind.restoreDisabled'),
      icon: 'Back',
      keywords: ['回退', '分叉', '检查点', '撤销', '折叠', 'rewind', 'fork', 'checkpoint', 'undo', '恢复', 'restore'],
      action: () => {
        // CommandItem 无 disabled 字段 —— 未回退时降级为提示,不执行空操作
        if (!isRewound) {
          toast(t('palette.rewind.restoreDisabled'))
          return
        }
        return goChat().then(() => chatStore.undoRewind())
      },
    },
  ]
})

const navigationCommands = computed<CommandItem[]>(() => {
  const items: CommandItem[] = [
    {
      id: 'nav-chat', kind: 'nav', title: t('palette.nav.chat.title'), subtitle: t('palette.nav.chat.subtitle'), icon: 'ChatDotRound',
      keywords: ['chat', '对话', '聊天', 'ai', 'home', '首页'],
      action: () => router.push('/chat'),
    },
    {
      id: 'nav-chat-new', kind: 'nav', title: t('palette.nav.chatNew.title'), subtitle: t('palette.nav.chatNew.subtitle'), icon: 'EditPen',
      keywords: ['new', '新', '创建'],
      action: () => router.push('/chat').then(() => window.dispatchEvent(new CustomEvent('cmd:new-chat'))),
    },
    {
      id: 'nav-skills', kind: 'nav', title: t('palette.nav.skills.title'), subtitle: t('palette.nav.skills.subtitle'), icon: 'Tools',
      keywords: ['skills', '技能'],
      action: () => router.push('/skills'),
    },
    {
      id: 'nav-clawhub', kind: 'nav', title: t('palette.nav.clawhub.title'), subtitle: t('palette.nav.clawhub.subtitle'), icon: 'Box',
      keywords: ['clawhub', 'registry', '仓库', '私有'],
      action: () => router.push('/clawhub'),
    },
    {
      id: 'nav-models', kind: 'nav', title: t('palette.nav.models.title'), subtitle: t('palette.nav.models.subtitle'), icon: 'MagicStick',
      keywords: ['models', '模型', 'llm'],
      action: () => router.push('/models'),
    },
    {
      id: 'nav-im', kind: 'nav', title: t('palette.nav.im.title'), subtitle: t('palette.nav.im.subtitle'), icon: 'Message',
      keywords: ['im', 'feishu', 'telegram', 'discord', '钉钉', '飞书'],
      action: () => router.push('/im-management'),
    },
    {
      id: 'nav-schedule', kind: 'nav', title: t('palette.nav.schedule.title'), subtitle: t('palette.nav.schedule.subtitle'), icon: 'Clock',
      keywords: ['schedule', 'tasks', 'cron', '定时', '计划', '任务'],
      action: () => router.push('/schedule'),
    },
    {
      id: 'nav-permissions', kind: 'nav', title: t('palette.nav.permissions.title'), subtitle: t('palette.nav.permissions.subtitle'), icon: 'Lock',
      keywords: ['permission', '权限', 'rbac'],
      action: () => router.push('/permissions'),
    },
    {
      id: 'nav-settings', kind: 'nav', title: t('palette.nav.settings.title'), subtitle: t('palette.nav.settings.subtitle'), icon: 'Setting',
      keywords: ['settings', '设置', 'preferences', '偏好'],
      action: () => router.push('/settings'),
    },
    // v4.6 侧栏精简后，以下低频页面不再常驻 rail，命令面板必须能搜到它们
    {
      id: 'nav-voice', kind: 'nav', title: t('palette.nav.voice.title'), subtitle: t('palette.nav.voice.subtitle'), icon: 'Microphone',
      keywords: ['voice', '语音', 'tts', '朗读'],
      action: () => router.push('/voice'),
    },
    {
      id: 'nav-im-accounts', kind: 'nav', title: t('palette.nav.imAccounts.title'), subtitle: t('palette.nav.imAccounts.subtitle'), icon: 'User',
      keywords: ['im accounts', '账号', '绑定'],
      action: () => router.push('/settings/im-accounts'),
    },
  ]
  return items
})

const actionCommands = computed<CommandItem[]>(() => {
  const isDark = appStore.currentTheme === 'dark'
  return [
    {
      id: 'action-toggle-theme', kind: 'action', title: isDark ? t('palette.action.themeToLight') : t('palette.action.themeToDark'),
      subtitle: t('palette.action.themeSub'), icon: isDark ? 'Sunny' : 'Moon',
      action: () => appStore.toggleTheme(),
    },
    {
      id: 'action-reload', kind: 'action', title: t('palette.action.reload'), subtitle: t('palette.action.reloadSub'), icon: 'Refresh',
      action: () => window.location.reload(),
    },
    {
      id: 'action-devtools', kind: 'action', title: t('palette.action.devtools'), subtitle: t('palette.action.devtoolsSub'), icon: 'Tools',
      action: () => (window as any).electronAPI?.window?.openDevTools?.(),
    },
    {
      id: 'action-clear-cache', kind: 'action', title: t('palette.action.clearCache'), subtitle: t('palette.action.clearCacheSub'), icon: 'Delete',
      action: async () => {
        localStorage.clear()
        sessionStorage.clear()
        // 通知用户
        window.dispatchEvent(new CustomEvent('cmd:toast', { detail: { type: 'success', text: t('palette.action.cacheCleared') } }))
      },
    },
  ]
})

const promptTemplates = computed<CommandItem[]>(() => [
  {
    id: 'prompt-translate', kind: 'prompt', title: t('palette.prompt.translate.title'), subtitle: t('palette.prompt.translate.subtitle'), icon: 'Connection',
    action: () => router.push('/chat').then(() => fillInput(t('palette.prompt.translate.body'))),
  },
  {
    id: 'prompt-code-review', kind: 'prompt', title: t('palette.prompt.codeReview.title'), subtitle: t('palette.prompt.codeReview.subtitle'), icon: 'Search',
    action: () => router.push('/chat').then(() => fillInput(t('palette.prompt.codeReview.body'))),
  },
  {
    id: 'prompt-daily', kind: 'prompt', title: t('palette.prompt.daily.title'), subtitle: t('palette.prompt.daily.subtitle'), icon: 'Document',
    action: () => router.push('/chat').then(() => fillInput(t('palette.prompt.daily.body'))),
  },
  {
    id: 'prompt-bug', kind: 'prompt', title: t('palette.prompt.bug.title'), subtitle: t('palette.prompt.bug.subtitle'), icon: 'Warning',
    action: () => router.push('/chat').then(() => fillInput(t('palette.prompt.bug.body'))),
  },
  {
    id: 'prompt-idea', kind: 'prompt', title: t('palette.prompt.idea.title'), subtitle: t('palette.prompt.idea.subtitle'), icon: 'MagicStick',
    action: () => router.push('/chat').then(() => fillInput(t('palette.prompt.idea.body'))),
  },
])

const allCommands = computed<CommandItem[]>(() => [
  ...promptTemplates.value,
  ...actionCommands.value,
  ...conversationCommands.value,
  ...skillCommands.value,
  ...settingsCommands.value,
  ...rewindCommands.value,
  ...navigationCommands.value,
  ...recentConversations.value,
])

// ====== 过滤 & 排序 ======

// fuzzyMatch 已迁移至 ./palette-sources (inc-408, 纯函数可单测), 顶部导入

function scoreItem(item: CommandItem, q: string): number {
  if (!q) return 1
  const fields = [item.title, item.subtitle || '', ...(item.keywords || [])]
  let best = 0
  for (const f of fields) best = Math.max(best, fuzzyMatch(q, f))
  // 【M4-N 修】优先级加权**只在真的匹配上**才加 ——
  // 原来无论匹不匹配都加,于是 best=0 的条目(纯 prompt / recent)也变成 0.3/0.5
  // → 过滤条件 `score > 0` 形同虚设 → 搜「切换主题」时**所有 prompt 模板都还在**
  //   (实测:输完查询仍列出 5 个模板 + 1 个动作,搜索没起到过滤作用)
  // 现在:匹配不上的条目 best=0 → 被过滤掉。
  if (best > 0) {
    // recent / prompt 优先级高; inc-408: 会话命中高于技能(用户搜词大多想找对话)
    if (item.kind === 'recent') best += 0.5
    if (item.kind === 'prompt') best += 0.3
    if (item.kind === 'conversation') best += 0.6
    if (item.kind === 'skill') best += 0.2
    if (item.kind === 'settings-tab' || item.kind === 'settings-section' || item.kind === 'settings-row') best += 0.4
  }
  return best
}

const filteredCommands = computed<CommandItem[]>(() => {
  const q = query.value.trim()
  if (!q) {
    // 默认:prompts 优先,其余按原始顺序
    return [
      ...promptTemplates.value,
      ...actionCommands.value,
      ...navigationCommands.value.slice(0, 6),
      ...recentConversations.value,
    ]
  }
  return allCommands.value
    .map((it) => ({ it, score: scoreItem(it, q) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 30)
    .map((x) => x.it)
})

const groupedResults = computed(() => {
  const groups: Record<string, { key: string; label: string; items: CommandItem[] }> = {
    recent: { key: 'recent', label: t('palette.group.recent'), items: [] },
    conversation: { key: 'conversation', label: t('palette.group.conversation'), items: [] },
    skill: { key: 'skill', label: t('palette.group.skill'), items: [] },
    'settings-tab': { key: 'settings-tab', label: t('palette.group.settingsTab'), items: [] },
    'settings-section': { key: 'settings-section', label: t('palette.group.settingsSection'), items: [] },
    'settings-row': { key: 'settings-row', label: t('palette.group.settingsRow'), items: [] },
    prompt: { key: 'prompt', label: t('palette.group.prompt'), items: [] },
    action: { key: 'action', label: t('palette.group.action'), items: [] },
    nav: { key: 'nav', label: t('palette.group.nav'), items: [] },
  }
  for (const it of filteredCommands.value) {
    groups[it.kind].items.push(it)
  }
  return Object.values(groups).filter((g) => g.items.length > 0)
})

// ====== 选中态 ======

function isActive(gi: number, ii: number): boolean {
  return activeGroupIdx.value === gi && activeItemIdx.value === ii
}

function setActive(gi: number, ii: number): void {
  activeGroupIdx.value = gi
  activeItemIdx.value = ii
}

function flatIndex(gi: number, ii: number): number {
  let n = 0
  for (let i = 0; i < gi; i++) n += groupedResults.value[i].items.length
  return n + ii
}

function moveSelection(delta: number): void {
  const total = groupedResults.value.reduce((sum, g) => sum + g.items.length, 0)
  if (total === 0) return
  const cur = flatIndex(activeGroupIdx.value, activeItemIdx.value)
  const next = (cur + delta + total) % total
  let n = next
  for (let gi = 0; gi < groupedResults.value.length; gi++) {
    if (n < groupedResults.value[gi].items.length) {
      activeGroupIdx.value = gi
      activeItemIdx.value = n
      // 滚到可见
      nextTick(() => {
        const el = resultsRef.value?.querySelector('.palette-item.active') as HTMLElement | null
        el?.scrollIntoView({ block: 'nearest' })
      })
      return
    }
    n -= groupedResults.value[gi].items.length
  }
}

function commit(): void {
  const groups = groupedResults.value
  if (!groups.length) return
  // 【M4-N】越界兜底:即使选中态因为某些原因落在结果集之外,
  // 也不该让 Enter 变成"什么都没发生" —— 夹到有效范围内。
  const gi = Math.max(0, Math.min(activeGroupIdx.value, groups.length - 1))
  const giItems = groups[gi]?.items ?? []
  if (!giItems.length) return
  const ii = Math.max(0, Math.min(activeItemIdx.value, giItems.length - 1))
  const item = giItems[ii]
  if (item) commitItem(item)
}

async function commitItem(item: CommandItem): Promise<void> {
  // 记录最近使用
  if (item.kind === 'nav' || item.kind === 'prompt') {
    try {
      const history = JSON.parse(localStorage.getItem('nw_recent_commands') || '[]') as Array<{
        id: string
        title: string
        ts: number
      }>
      const filtered = history.filter((h) => h.id !== item.id)
      filtered.unshift({ id: item.id, title: item.title, ts: Date.now() })
      localStorage.setItem('nw_recent_commands', JSON.stringify(filtered.slice(0, 20)))
    } catch {
      // ignore
    }
  }
  // 【M4-N 修】动作失败**也要关面板**。
  // 原来 `await item.action()` 抛出会直接跳出 → `close()` 永远不执行 →
  // 面板留在屏幕上,用户只能按 Esc。
  // 典型触发:prompt 模板的 action 是 `router.push('/chat')`,
  // 而当前已经在 /chat → vue-router 4 抛 NavigationDuplicated(是**拒绝**不是 resolve)
  // → 面板关不掉(实测 KS4 单独跑必挂、且是在当前路由上执行的模板)。
  try {
    await item.action()
  } catch (err) {
    // 动作失败不该把用户困在面板里;记一笔便于排查
    console.warn('[CommandPalette] 命令执行失败:', err)
  } finally {
    close()
  }
}

function fillInput(text: string): void {
  // 等 Chat.vue 加载完成,触发 input 事件
  if (fillInputTimer) clearTimeout(fillInputTimer)
  fillInputTimer = setTimeout(() => {
    fillInputTimer = null
    if (typeof window === 'undefined') return
    window.dispatchEvent(new CustomEvent('cmd:fill-chat', { detail: { text } }))
  }, 200)
}

// ====== 打开/关闭 ======

function openPalette(): void {
  open.value = true
  query.value = ''
  void ensureSkillIndex()
  activeGroupIdx.value = 0
  activeItemIdx.value = 0
  nextTick(() => {
    inputRef.value?.focus()
  })
}

function close(): void {
  open.value = false
}

function onKeyDown(e: KeyboardEvent): void {
  // Cmd+K (mac) or Ctrl+K (其他)
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    if (open.value) close()
    else openPalette()
    return
  }
  // `/` 快捷键(仅非输入框)
  if (e.key === '/' && !open.value) {
    const tag = (e.target as HTMLElement)?.tagName
    if (tag !== 'INPUT' && tag !== 'TEXTAREA' && !(e.target as HTMLElement)?.isContentEditable) {
      e.preventDefault()
      openPalette()
    }
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeyDown)
  // 暴露全局方法,其他组件可调用
  ;(window as any).__openCommandPalette = openPalette
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeyDown)
  if (fillInputTimer) {
    clearTimeout(fillInputTimer)
    fillInputTimer = null
  }
})

// 暴露 openPalette 方法给外部触发
defineExpose({ openPalette, close })

// 监听外部"打开"事件
const onExternalOpen = (): void => openPalette()
onMounted(() => window.addEventListener('cmd:open-palette', onExternalOpen))
onUnmounted(() => window.removeEventListener('cmd:open-palette', onExternalOpen))

// active 自动滚到可见
/**
 * 【M4-N 修】查询一变,选中态必须跟着重置。
 *
 * 原来:过滤后 `groupedResults` 变短了,但 `activeGroupIdx`/`activeItemIdx`
 * 还指着**旧列表里的位置** → 结果:
 *   · 高亮消失(没有一项带 .active)—— 用户不知道 Enter 会执行什么
 *   · `commit()` 取到 undefined → `if (item)` 不成立 → **Enter 什么都不发生**
 *     (实测:输完「切换主题」按 Enter,命令面板纹丝不动)
 */
watch(query, () => {
  activeGroupIdx.value = 0
  activeItemIdx.value = 0
})

watch([activeGroupIdx, activeItemIdx], () => {
  nextTick(() => {
    const el = resultsRef.value?.querySelector('.palette-item.active') as HTMLElement | null
    el?.scrollIntoView({ block: 'nearest' })
  })
})
</script>

<style lang="scss" scoped>

.palette-backdrop {
  position: fixed;
  inset: 0;
  /* inc-460: 面板遮罩走专用层级令牌, 旧值 --z-modal(1000) 低于 EP 弹层族 2000+,
     导致模型箱等 popper 浮于面板遮罩之上(用户实测截图复现) */
  z-index: var(--z-command-palette);
  background: var(--el-overlay-color);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: 12vh;
}

.palette {
  width: 640px;
  max-width: 92vw;
  max-height: 70vh;
  background: var(--bg-elevated);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xl);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  font-family: var(--font-family-system);
}

.palette-input-wrap {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  padding: var(--space-md) var(--space-lg);
  border-bottom: 1px solid var(--border-base);
  background: var(--bg-elevated);
}

.palette-search-icon {
  font-size: var(--icon-size-md);
  color: var(--fg-tertiary);
  flex-shrink: 0;
}

.palette-input {
  flex: 1;
  border: none;
  outline: none;
  background: transparent;
  color: var(--fg-primary);
  font-size: var(--font-size-body);
  font-family: inherit;
  &::placeholder {
    color: var(--fg-tertiary);
  }
}

.palette-hint {
  font-family: var(--font-family-mono);
  font-size: var(--font-size-caption-2);
  color: var(--fg-tertiary);
  background: var(--bg-base);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-sm);
  padding: 2px 6px;
}

.palette-results {
  flex: 1;
  overflow-y: auto;
  padding: var(--space-sm) 0;
  min-height: 200px;
}

.palette-group {
  display: flex;
  flex-direction: column;
}

.palette-group-label {
  padding: var(--space-sm) var(--space-lg) var(--space-xs);
  font-size: var(--font-size-caption-2);
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--fg-tertiary);
}

.palette-item {
  display: flex;
  align-items: center;
  gap: var(--space-md);
  padding: var(--space-sm) var(--space-lg);
  background: transparent;
  border: none;
  width: 100%;
  text-align: left;
  cursor: pointer;
  color: var(--fg-primary);
  font-size: var(--font-size-body);
  transition: background-color var(--duration-fast) var(--ease-standard);

  &.active {
    background: var(--accent-soft);
  }

  &--recent {
    .palette-item-icon {
      color: var(--fg-tertiary);
    }
  }
}

.palette-item-icon {
  font-size: var(--font-size-title-3);
  color: var(--fg-secondary);
  flex-shrink: 0;
  width: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.palette-item-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.palette-item-title {
  font-size: var(--font-size-body);
  font-weight: 500;
  color: var(--fg-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.palette-item-subtitle {
  font-size: var(--font-size-caption-1);
  color: var(--fg-tertiary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.palette-item-badge {
  font-size: var(--font-size-caption-2);
  font-weight: 600;
  padding: 2px 6px;
  border-radius: var(--radius-pill);
  background: var(--accent-soft);
  color: var(--accent-base);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  flex-shrink: 0;
}

.palette-item-kbd {
  font-family: var(--font-family-mono);
  font-size: var(--font-size-caption-2);
  color: var(--fg-tertiary);
  background: var(--bg-base);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-sm);
  padding: 1px 5px;
  flex-shrink: 0;
}

.palette-empty {
  padding: var(--space-2xl) var(--space-lg);
  text-align: center;
  color: var(--fg-tertiary);
  font-size: var(--font-size-callout);

  p {
    margin: var(--space-sm) 0 0;
    font-size: var(--font-size-caption-1);
    opacity: 0.7;
  }
}

.palette-footer {
  display: flex;
  align-items: center;
  gap: var(--space-md);
  padding: var(--space-sm) var(--space-lg);
  border-top: 1px solid var(--border-base);
  background: var(--bg-elevated);
  font-size: var(--font-size-caption-2);
  color: var(--fg-tertiary);

  kbd {
    font-family: var(--font-family-mono);
    font-size: var(--font-size-caption-2);
    background: var(--bg-base);
    border: 1px solid var(--border-base);
    border-radius: var(--radius-sm);
    padding: 1px 4px;
    margin-right: 4px;
  }
}

.palette-footer-spacer {
  flex: 1;
}

.palette-footer-tip {
  opacity: 0.5;
  font-size: var(--font-size-caption-2);
}

.palette-fade-enter-active,
.palette-fade-leave-active {
  transition: opacity var(--duration-base) var(--ease-standard);
}

.palette-fade-enter-active .palette,
.palette-fade-leave-active .palette {
  transition: transform var(--duration-base) var(--ease-spring),
    opacity var(--duration-base) var(--ease-standard);
}

.palette-fade-enter-from,
.palette-fade-leave-to {
  opacity: 0;
}

.palette-fade-enter-from .palette,
.palette-fade-leave-to .palette {
  opacity: 0;
  transform: scale(0.96) translateY(-8px);
}

@media (max-width: 640px) {
  .palette-backdrop {
    padding-top: 4vh;
  }
  .palette {
    max-height: 90vh;
  }
}
</style>
