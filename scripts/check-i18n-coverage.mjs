/**
 * inc-423 i18n 覆盖门禁
 *
 * 钉四件事:
 *  1) CommandPalette.vue 在注释与 keywords 检索词之外零可见中文
 *     (keywords 是双语检索提示, 有意保留中文; 注释是仓库 house style);
 *  2) settingsCatalog.ts 全部目录条目带 titleKey, 两个 builder 接受 tr
 *     (zh title 保留为调用方未传 tr 时的回退, 属设计而非债务);
 *  3) router/index.ts 生产路由(非 devOnly)的 meta 带 titleKey(单行与多行 meta 都扫),
 *     document.title 经 i18n.global.t 解析;
 *  4) SkillsView.vue / ClawHub.vue 及 inc-425 设置面板簇在注释与 console 开发者日志之外零可见中文
 *     (inc-424 i18n 二期; inc-425 追加设置面板簇; ImManagement/IMWebhook 在 inc-426 追加)。
 *  5) inc-427 聊天面 + 剩余组件簇(47 文件)在注释与 console 开发者日志之外零可见中文;
 *     有意保留项按文件登记(palette-sources 检索词/useMessageActions 持久化标记/
 *     useVisionSettings+models 品牌名/hermesMemory 模型面向记忆段标记/
 *     modelRouting 功能性正则/Models.vue 供应商数据键), 登记须持续命中, 过期即失败。
 *  6) inc-448: zh/en 叶子级对称 —— 语言包只许同生同灭 (vitest i18n.test 同款契约的门禁侧副本);
 *  7) inc-448: 孤儿键门禁 —— src 零消费的叶子即孤儿, exit 1 逐行报告。
 *     消费判定 = 去注释源码词元化 (t 字面量/三元/*Key 属性/数据驱动 map 一网打尽)
 *     + 动态模板前缀保守记活 (任意 `prefix.${x}` 模板, 不限 t() 内, orb.ts 键构造同款)。
 *     豁免登记: nova.boot.* (splash.html 双语 I18N 表取值基准 + M4+ BootDirector.labelFor 预留)
 *     与 nova.voice.asr.* (ASR 未实施, 预留未来周期) —— 豁免有效须同时满足:
 *     预留注释在 zh/en 两语言包仍命中, 且前缀下仍有孤儿键; 任一失效即门禁失败 (防豁免静默过期)。
 * 门禁失败 exit 1 并逐行报告。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const fails = []

function stripComments(src) {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`\w])\/\/[^\n]*/g, '$1')
}

// 1) 命令面板可见中文清零
const palette = fs.readFileSync(path.join(root, 'src/components/common/CommandPalette.vue'), 'utf-8')
stripComments(palette).split('\n').forEach((ln, i) => {
  if (/keywords:/.test(ln)) return
  if (/console\.(warn|error|log|info|debug)/.test(ln)) return // 开发者日志有意中文
  if (/[\u4e00-\u9fa5]/.test(ln)) fails.push(`palette L${i + 1}: ${ln.trim().slice(0, 70)}`)
})

// 2) 设置目录结构契约
const cat = fs.readFileSync(path.join(root, 'src/utils/settingsCatalog.ts'), 'utf-8')
const titleKeys = (cat.match(/titleKey: 'catalog\./g) || []).length
if (titleKeys < 41) fails.push(`catalog titleKey 数量 ${titleKeys} < 41`)
if (!/tr\?: \(key: string/.test(cat)) fails.push('catalog builder 缺少 tr 选项')

// 3) 生产路由 meta titleKey(单行与多行 meta 都扫; devOnly 演示路由保留中文)
const routerSrc = fs.readFileSync(path.join(root, 'src/router/index.ts'), 'utf-8')
const routerLines = routerSrc.split('\n')
routerLines.forEach((ln, i) => {
  if (!/title: '/.test(ln) || /titleKey:/.test(ln)) return
  const window3 = routerLines.slice(i, i + 3).join(' ')
  if (/titleKey:/.test(window3) || /devOnly/.test(window3)) return
  fails.push(`router L${i + 1} meta 缺 titleKey: ${ln.trim().slice(0, 60)}`)
})

// 4) inc-424/425/426: 已收口视图 + 全局壳(TitleBar/App)可见中文清零(console 开发者日志有意保留中文)
for (const rel of [
  'src/views/SkillsView.vue',
  'src/views/ClawHub.vue',
  'src/views/Settings.vue',
  'src/components/settings/ShortcutRecorder.vue',
  'src/components/settings/PluginPanel.vue',
  'src/components/settings/McpServerCard.vue',
  'src/components/settings/NwMcpServerPanel.vue',
  'src/components/settings/McpToolsDialog.vue',
  'src/components/settings/McpServerFormDialog.vue',
  'src/components/settings/OfficeTemplatePanel.vue',
  'src/components/settings/HookPanel.vue',
  'src/components/settings/InsightsDashboard.vue',
  'src/views/ImManagement.vue',
  'src/views/ImAccounts.vue',
  'src/components/channel/IMWebhookPanel.vue',
  'src/components/layout/TitleBar.vue',
  'src/App.vue',
]) {
  const viewSrc = fs.readFileSync(path.join(root, rel), 'utf-8')
  stripComments(viewSrc).split('\n').forEach((ln, i) => {
    if (/console\.(warn|error|log|info|debug)/.test(ln)) return
    if (/[\u4e00-\u9fa5]/.test(ln)) fails.push(`${rel} L${i + 1}: ${ln.trim().slice(0, 70)}`)
  })
}

// 5) inc-427: 聊天面 + 剩余组件收口 —— 可见中文清零(console 开发者日志有意保留中文)
const inc427Scope = [
  'src/components/browser/BrowserPanel.vue',
  'src/components/chat/ArtifactPanel.vue',
  'src/components/chat/ChatInput.vue',
  'src/components/chat/ChatSidebar.vue',
  'src/components/chat/ContextMeter.vue',
  'src/components/chat/ExecutionModeSwitch.vue',
  'src/components/chat/FilePreview.vue',
  'src/components/chat/HermesMemoryDrawer.vue',
  'src/components/chat/SubtaskPanel.vue',
  'src/components/chat/TaskResultCard.vue',
  'src/components/chat/ThinkingBlock.vue',
  'src/components/chat/ToolCallCard.vue',
  'src/components/common/CommandConfirmDialog.vue',
  'src/components/common/FeedbackModal.vue',
  'src/components/common/McpElicitationDialog.vue',
  'src/components/common/Skeleton.vue',
  'src/components/common/UpdateBanner.vue',
  'src/components/nova/NovaOrb.vue',
  'src/components/skills/SkillCard.vue',
  'src/components/skills/SkillEvolutionDialog.vue',
  'src/components/skills/SkillImportDialog.vue',
  'src/composables/hubInstallGate.ts',
  'src/composables/useAudioSettings.ts',
  'src/composables/useBackupManager.ts',
  'src/composables/useChatAttachments.ts',
  'src/composables/useChatPresentation.ts',
  'src/composables/useConversationActions.ts',
  'src/composables/useCrashReports.ts',
  'src/composables/useEmbeddingConfig.ts',
  'src/composables/useFeedbackSubmit.ts',
  'src/composables/useMcpServers.ts',
  'src/composables/useModelSelection.ts',
  'src/composables/useSkillHub.ts',
  'src/composables/useWebFetchNetworkPolicy.ts',
  'src/stores/app.ts',
  'src/stores/browser.ts',
  'src/stores/chat.ts',
  'src/stores/executionMode.ts',
  'src/stores/gateway.ts',
  'src/stores/modelRouter.ts',
  'src/stores/permissions.ts',
  'src/utils/dispatchTerminalDisplay.ts',
  'src/utils/humanizeError.ts',
  'src/utils/inboundMediaDisplay.ts',
  'src/utils/routingEstimate.ts',
  'src/views/Chat.vue',
  'src/views/Permissions.vue'
]
for (const rel of inc427Scope) {
  const viewSrc = fs.readFileSync(path.join(root, rel), 'utf-8')
  stripComments(viewSrc).split('\n').forEach((ln, i) => {
    if (/console\.(warn|error|log|info|debug)/.test(ln)) return
    if (/[\u4e00-\u9fa5]/.test(ln)) fails.push(`${rel} L${i + 1}: ${ln.trim().slice(0, 70)}`)
  })
}

// inc-427 keep 登记: 有意保留的中文(品牌名/模型面向/持久化标记/功能性正则/检索词/数据键)。
// 每条登记须在本批文件内至少命中一行 —— 收口推进后登记过期即门禁失败, 防豁免静默失效。
const inc427Keeps = {
  'src/components/common/palette-sources.ts': [/keywords:/],
  'src/composables/useMessageActions.ts': [/用户点击了「重新生成」/],
  'src/composables/useVisionSettings.ts': [/智谱 GLM/],
  'src/stores/hermesMemory.ts': [/【(核心|经验|对话)记忆】/],
  'src/stores/models.ts': [/火山引擎/],
  'src/utils/modelRouting.ts': [/(?:代码|函数|接口)/, /(?:分析|推理)/],
  'src/views/Models.vue': [/'(智谱 AI|月之暗面|零一万物|百川智能|阿里百炼|硅基流动|火山引擎)'/],
}
for (const [rel, patterns] of Object.entries(inc427Keeps)) {
  const viewSrc = fs.readFileSync(path.join(root, rel), 'utf-8')
  const hit = new Array(patterns.length).fill(0)
  stripComments(viewSrc).split('\n').forEach((ln, i) => {
    if (/console\.(warn|error|log|info|debug)/.test(ln)) return
    if (!/[\u4e00-\u9fa5]/.test(ln)) return
    if (!patterns.some((p) => p.test(ln))) fails.push(`${rel} L${i + 1}: ${ln.trim().slice(0, 70)}`)
    patterns.forEach((p, pi) => { if (p.test(ln)) hit[pi] += 1 })
  })
  patterns.forEach((p, pi) => { if (hit[pi] === 0) fails.push(`${rel}: keep 登记失效(零命中), 请移除: ${p}`) })
}

// 6)+7) inc-448: 语言包叶子对称 + 孤儿键门禁
function localeLeaves(rel) {
  const text = fs.readFileSync(path.join(root, rel), 'utf-8')
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const leaves = new Map() // keyPath -> 行号
  let obj = null
  const visit = (node, prefix) => {
    for (const el of node.properties) {
      if (!ts.isPropertyAssignment(el)) continue
      const name = el.name
      if (!(ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name))) continue
      const key = name.text
      const kp = prefix ? `${prefix}.${key}` : key
      if (ts.isStringLiteral(el.initializer)) {
        leaves.set(kp, sf.getLineAndCharacterOfPosition(el.getStart(sf)).line + 1)
      } else if (ts.isObjectLiteralExpression(el.initializer)) {
        visit(el.initializer, kp)
      }
    }
  }
  sf.forEachChild((n) => { if (ts.isExportAssignment(n) && !n.isExportEquals) obj = n.expression })
  if (!obj) {
    fails.push(`${rel}: 未找到 export default 对象字面量`)
    return { text, leaves }
  }
  visit(obj, '')
  return { text, leaves }
}

const zhLocale = localeLeaves('src/locales/zh-CN.ts')
const enLocale = localeLeaves('src/locales/en-US.ts')
const zhKeys = new Set(zhLocale.leaves.keys())
const enKeys = new Set(enLocale.leaves.keys())

// 6) 对称: 只许同生同灭
for (const k of zhKeys) if (!enKeys.has(k)) fails.push(`i18n 不对称: en-US 缺 ${k}`)
for (const k of enKeys) if (!zhKeys.has(k)) fails.push(`i18n 不对称: zh-CN 缺 ${k}`)

// 7) 孤儿判定 —— 消费面 = src 词元 + 动态模板前缀 (locales 目录自身除外)
const usedKeys = new Set()
const templatePrefixes = new Set()
const walkSrcForKeys = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (full.includes(`${path.sep}locales${path.sep}`) || full.endsWith(`${path.sep}locales`)) continue
      walkSrcForKeys(full)
      continue
    }
    if (!/\.(vue|ts|js)$/.test(entry.name)) continue
    const src = stripComments(fs.readFileSync(full, 'utf-8'))
    for (const m of src.matchAll(/[A-Za-z][A-Za-z0-9_.$-]*/g)) {
      if (zhKeys.has(m[0])) usedKeys.add(m[0])
    }
    for (const m of src.matchAll(/`([^`]*)`/g)) {
      const body = m[1]
      const cut = body.indexOf('${')
      if (cut <= 0) continue
      const prefix = body.slice(0, cut)
      if (prefix.endsWith('.')) templatePrefixes.add(prefix)
    }
  }
}
walkSrcForKeys(path.join(root, 'src'))

// 动态前缀仅在实际覆盖叶子时记活 (空覆盖前缀视为惰性噪音)
const livePrefixes = []
for (const p of templatePrefixes) {
  for (const k of zhKeys) {
    if (k.startsWith(p)) { livePrefixes.push(p); break }
  }
}

// 豁免登记: 前缀 + 理由 + 预留注释模式 (zh/en 双语文案均须命中同一模式)
const orphanExemptions = [
  {
    prefix: 'nova.boot.',
    reason: 'splash.html 双语 I18N 表取值基准 + M4+ BootDirector.labelFor 预留',
    comment: /BootDirector\.labelFor/,
  },
  {
    prefix: 'nova.voice.asr.',
    reason: 'ASR 未实施, 预留未来周期 (NOVA #005-B)',
    // zh 注释 "ASR 4 键 reserved" / en 注释 "ASR 4 keys" 双语文案均可命中
    comment: /ASR 4 [键k]/,
  },
]

const orphans = []
const exemptHits = new Map(orphanExemptions.map((ex) => [ex.prefix, 0]))
for (const k of zhKeys) {
  if (usedKeys.has(k)) continue
  if (livePrefixes.some((p) => k.startsWith(p))) continue
  const ex = orphanExemptions.find((e) => k.startsWith(e.prefix))
  if (ex) { exemptHits.set(ex.prefix, exemptHits.get(ex.prefix) + 1); continue }
  orphans.push(`${k} (zh-CN L${zhLocale.leaves.get(k)})`)
}
if (orphans.length) {
  fails.push(`i18n 孤儿键 ${orphans.length} 个 (src 零消费, 请删除或接线):`)
  for (const o of orphans) fails.push(`  孤儿: ${o}`)
}
// 豁免有效性: 预留注释须仍在 zh/en 命中, 且前缀下仍有孤儿键; 任一失效即失败
for (const ex of orphanExemptions) {
  if (!ex.comment.test(zhLocale.text) || !ex.comment.test(enLocale.text)) {
    fails.push(`i18n 豁免过期 (${ex.prefix} ${ex.reason}): 预留注释在 zh/en 语言包缺失, 请复核豁免去留`)
  }
  if (exemptHits.get(ex.prefix) === 0) {
    fails.push(`i18n 豁免过期 (${ex.prefix} ${ex.reason}): 前缀下已无孤儿键(已接线或已删除), 请移除豁免登记`)
  }
}

if (fails.length) {
  console.error(`i18n coverage gate FAILED (${fails.length}):`)
  for (const f of fails) console.error('  ' + f)
  process.exit(1)
}
console.log('i18n coverage gate OK')
