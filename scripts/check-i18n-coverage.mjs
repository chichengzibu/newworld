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
 * 门禁失败 exit 1 并逐行报告。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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

if (fails.length) {
  console.error(`i18n coverage gate FAILED (${fails.length}):`)
  for (const f of fails) console.error('  ' + f)
  process.exit(1)
}
console.log('i18n coverage gate OK')
