/**
 * New World — 侧栏信息架构契约测试 (v5 · inc-471)
 * ═══════════════════════════════════════════════════════════════
 * v5 的 rail 对齐已审批原型(.tmp-build-logs/ui-prototype-2026-12-25/
 * 的 buildRail/MODULES),自上而下三段式:
 *
 *   · 主组 PRIMARY_NAV:对话 / 模型 / 技能 / 定时任务 / 设置 五项,
 *     第一项必须是对话;模型管理允许上轨(v4.7「配置页不占一级导航」
 *     的约束自 inc-471 起退役,原型审批轮用户点名要求)
 *   · 弹性 spacer 分隔主组与次组;次组 MIDDLE_NAV:语音 / 私有仓库
 *   · 底部主题按钮由 SideNav 接线 appStore.toggleTheme(),不消费路由,
 *     不计入覆盖清单;分隔线与「更多」抽屉机制均已退役(不得回潮)
 *   · 主组 + 次组 + 配置容器路径加起来恰好覆盖全部生产路由,无重复
 *   · 覆盖清单与 router/index.ts 真实声明一致
 *   · 每个入口的 i18n key 在中英文案里都存在
 */
import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

import * as navConfig from '../../src/components/layout/nav-config'
import {
  PRIMARY_NAV, MIDDLE_NAV, INPUT_TOOLS, SETTINGS_LINKS, SETTINGS_EMBEDDED_PATHS,
  SETTINGS_PATH, PRODUCTION_ROUTES, ALL_NAV_PATHS,
} from '../../src/components/layout/nav-config'
import zhCN from '../../src/locales/zh-CN'
import enUS from '../../src/locales/en-US'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

function flatten(obj: unknown, prefix = ''): Set<string> {
  const out = new Set<string>()
  for (const [k, v] of Object.entries((obj ?? {}) as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, key).forEach((x) => out.add(x))
    else out.add(key)
  }
  return out
}

/** 从 router/index.ts 解析「生产可用路由」,跳过 redirect、devOnly 与参数化兜底路由 */
function productionRoutesFromRouter(): string[] {
  const src = fs.readFileSync(path.join(ROOT, 'src/router/index.ts'), 'utf-8')
  // 每个顶层路由以 "\n  {\n" 开始(兼容 CRLF;{2} 避免 no-regex-spaces)
  const blocks = src.split(/\r?\n {2}\{\r?\n/).slice(1)
  const out: string[] = []
  for (const block of blocks) {
    const m = block.match(/path:\s*'(\/[^']*)'/)
    if (!m) continue
    if (/\bredirect\s*:/.test(block)) continue
    if (/\bdevOnly\s*:\s*true/.test(block)) continue
    // inc-462 的 catch-all 404(/:pathMatch(.*)*)是未知地址兜底页,不是导航
    // 可达的生产页面 —— 与 PRODUCTION_ROUTES 的口径一致,不计入
    if (m[1].startsWith('/:')) continue
    out.push(m[1])
  }
  return out
}

describe('侧栏信息架构契约 (v5 · inc-471)', () => {
  it('主组五项且第一项是对话,模型管理允许上轨', () => {
    expect(PRIMARY_NAV).toHaveLength(5)
    expect(PRIMARY_NAV.map((i) => i.path)).toEqual([
      '/chat', '/models', '/skills', '/schedule', '/settings',
    ])
    // inc-471:原型审批轮用户点名「模型管理」回一级导航 —— v4.7 的
    // 「配置页不得占 rail」约束对 /models 正式退役
    expect(PRIMARY_NAV.map((i) => i.path)).toContain('/models')
    // 设置项必须在主组(不再固定轨底单独渲染),titleKey 用既有 nav.settings
    const settingsItem = PRIMARY_NAV.find((i) => i.path === SETTINGS_PATH)
    expect(settingsItem, '主组必须包含设置项').toBeDefined()
    expect(settingsItem?.titleKey).toBe('nav.settings')
    // 定时任务角标语义保留(inc-429)
    const scheduleItem = PRIMARY_NAV.find((i) => i.path === '/schedule')
    expect(scheduleItem?.badge).toBe('scheduleFail')
  })

  it('次组两项:语音朗读 + 私有仓库', () => {
    expect(MIDDLE_NAV.map((i) => i.path)).toEqual(['/voice', '/clawhub'])
    expect(MIDDLE_NAV.map((i) => i.titleKey)).toEqual(['nav.voice', 'nav.clawhub'])
  })

  it('分隔线与「更多」抽屉机制退役,导出不得回潮', () => {
    // 原型 rail 无分隔线:PRIMARY_DIVIDER_AFTER 常量与 SideNav 分隔线一并移除
    expect('PRIMARY_DIVIDER_AFTER' in navConfig).toBe(false)
    // v4.8 的浏览层已并入 MIDDLE_NAV,BROWSE_NAV 导出删除(唯一引用方 SideNav 就地清理)
    expect('BROWSE_NAV' in navConfig).toBe(false)
  })

  it('配置容器归位:设置页配置中心 3 项,/models 不再计入内嵌清单', () => {
    expect(SETTINGS_PATH).toBe('/settings')
    expect(ALL_NAV_PATHS).toContain(SETTINGS_PATH)
    expect(SETTINGS_LINKS.map((i) => i.path)).toEqual([
      '/im-management', '/permissions', '/settings/im-accounts',
    ])
    // inc-471:/models 上轨后由 PRIMARY_NAV 承载可达性,内嵌清单移除之
    // (设置页的「模型管理」tab 由 settingsCatalog 独立维护,与本常量解耦)
    expect(SETTINGS_EMBEDDED_PATHS).not.toContain('/models')
    expect(SETTINGS_LINKS.map((i) => i.path)).not.toContain('/models')
    // INPUT_TOOLS 保留给 ChatInput 工具条(inc-471:/voice 同时上 rail 次组),
    // 但不计入覆盖清单 —— /voice 的可达性由 MIDDLE_NAV 承载,不得重复计数
    expect(INPUT_TOOLS.map((i) => i.path)).toEqual(['/voice'])
    expect(ALL_NAV_PATHS.filter((p) => p === '/voice')).toHaveLength(1)
  })

  it('三段路径唯一,且恰好覆盖全部生产路由', () => {
    expect(new Set(ALL_NAV_PATHS).size, '入口 path 不得重复').toBe(ALL_NAV_PATHS.length)
    expect([...ALL_NAV_PATHS].sort()).toEqual([...PRODUCTION_ROUTES].sort())
  })

  it('覆盖清单与 router/index.ts 的实际声明一致', () => {
    const fromRouter = productionRoutesFromRouter().sort()
    // inc-439:/search 退役后生产路由 11 → 10;inc-471 IA 重排不增减路由,下限不动
    expect(fromRouter.length, 'router 解析结果为空,检查解析正则是否失效').toBeGreaterThanOrEqual(10)
    expect([...PRODUCTION_ROUTES].sort()).toEqual(fromRouter)
  })

  it('已下线路由不得回潮', () => {
    // v4.9:模型对比 / 帮助中心已按用户要求下线
    // inc-173:远程控制剧场页已下架,真实远程控制能力由 /im-management 承载
    // inc-439:独立搜索页退役,联网搜索收敛为 ChatInput 工具条开关
    const retired = ['/dashboard', '/tasks', '/plugin-market', '/settings/llm-config', '/model-compare', '/help', '/remote-control', '/search']
    for (const p of retired) {
      expect(ALL_NAV_PATHS, `${p} 已下线,不应再出现在导航里`).not.toContain(p)
    }
  })

  it('每个入口的 i18n key 在 zh / en 都存在(界面不会显示原始 key)', () => {
    const zh = flatten(zhCN)
    const en = flatten(enUS)
    const keys = [
      ...PRIMARY_NAV.map((i) => i.titleKey),
      ...MIDDLE_NAV.flatMap((i) => [i.titleKey, i.descKey]),
      ...SETTINGS_LINKS.flatMap((i) => [i.titleKey, i.descKey]),
      'nav.settings', 'settings.configNavTitle',
      // SideNav 实际渲染用到的固定文案:定时任务角标 + 主题切换按钮(inc-470: 主题键收进 nav 命名空间)
      'schedule.notify.badge',
      'nav.themeToLight', 'nav.themeToDark',
    ]
    for (const k of keys) {
      expect(zh.has(k), `zh-CN 缺 ${k}`).toBe(true)
      expect(en.has(k), `en-US 缺 ${k}`).toBe(true)
    }
  })
})
