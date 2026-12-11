// @vitest-environment node
/**
 * 攻击面盘点目录完整性守卫(inc-146)
 * ═══════════════════════════════════════════════════════════════
 * 公测门槛「执行安全」要求「完整攻击集」;docs/release/attack-surface-catalog-2026-12-10.md
 * 是它的地基盘点工件。本守卫把目录与当前代码钉死在四个支点上,目录不得静默过期:
 *
 *   1. 目录文件存在且内容充实;
 *   2. 16 个表面小节完整(冻结清单),每节含「入口点/信任边界/防御机制/测试证据/缺口」五字段;
 *   3. 表面 1 的「工具面清单」表与 BUILTIN_TOOLS 的 metadata.name 双向 1:1——
 *      新增内置工具不更新目录会红;目录列出并不存在的工具(幻影行)也红;重复行红;
 *   4. 目录引用的全部 tests/electron/src/scripts 仓内路径指针必须真实存在(测试文件
 *      改名/移动不同步目录会红);缺口总账的三个诚实锚点(独立安全评审/完整攻击集/web_fetch)
 *      必须在——条目关闭须以如实关闭记录替换,不得静默删除(与事件面守卫「清单双向如实」同精神)。
 *
 * 变异自检:加幻影工具行 → 红;删 Read 行 → 红;改坏一个证据指针 → 红;
 * 删一个表面小节标题 → 红;删缺口锚点 → 红;还原后全绿。
 */
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BUILTIN_TOOLS } from '../../electron/agent/tools'

const REPO_ROOT = join(__dirname, '..', '..')
const CATALOG_REL = join('docs', 'release', 'attack-surface-catalog-2026-12-10.md')
const CATALOG_PATH = join(REPO_ROOT, CATALOG_REL)

/** 冻结:16 个表面小节标题。增删表面必须同批更新本守卫与目录。 */
const SURFACE_HEADINGS = [
  '## 表面 1:Agent 工具环(模型可调用面)',
  '## 表面 2:文件路径面',
  '## 表面 3:命令执行面',
  '## 表面 4:MCP 面',
  '## 表面 5:插件面',
  '## 表面 6:技能面',
  '## 表面 7:IM 入站面',
  '## 表面 8:Gateway HTTP 面',
  '## 表面 9:浏览器/CDP/屏幕隐私面',
  '## 表面 10:Computer Use 面',
  '## 表面 11:网络策略面',
  '## 表面 12:连接器面',
  '## 表面 13:配置与记忆面',
  '## 表面 14:渲染端面',
  '## 表面 15:备份与更新面',
  '## 表面 16:IPC 与 preload 面',
]

/** 每个表面小节必含的五字段标记。 */
const FIVE_FIELDS = ['入口点', '信任边界', '防御机制', '测试证据', '缺口']

/** 缺口总账诚实锚点:对应缺口关闭后仍须在场(以关闭记录替换,不得静默删除)。 */
const GAP_ANCHORS = ['独立安全评审', '完整攻击集', 'web_fetch']

/** 目录引用的仓内路径指针(tests/electron/src/scripts 前缀),守卫逐一校验存在性。 */
const PATH_REF_RE = /(?:tests|electron|src|scripts)\/[A-Za-z0-9_.\-/]+\.(?:test\.ts|spec\.ts|ts|mjs|vue)/g

function loadCatalog(): string {
  return readFileSync(CATALOG_PATH, 'utf-8')
}

/** 收集「工具面清单」表列出的工具名(跳过表头行与分隔行)。 */
function extractToolTableNames(text: string): string[] {
  const start = text.indexOf('### 工具面清单')
  if (start < 0) throw new Error('目录缺少「### 工具面清单」小节')
  const rest = text.slice(start)
  const next = rest.indexOf('\n## ')
  const section = next >= 0 ? rest.slice(0, next) : rest
  const names: string[] = []
  for (const line of section.split('\n')) {
    const t = line.trim()
    if (!t.startsWith('|')) continue
    const first = t.split('|')[1]?.trim() ?? ''
    if (!first || first === '工具名' || /^-{2,}$/.test(first)) continue
    names.push(first)
  }
  return names
}

describe('攻击面盘点目录完整性守卫', () => {
  it('目录文件存在且内容充实', () => {
    expect(existsSync(CATALOG_PATH), `缺少目录文件: ${CATALOG_REL}`).toBe(true)
    expect(loadCatalog().length).toBeGreaterThan(5000)
  })

  it('16 个表面小节完整且各含五字段', () => {
    const text = loadCatalog()
    expect(SURFACE_HEADINGS.length).toBe(16)
    for (const heading of SURFACE_HEADINGS) {
      expect(text.includes(heading), `缺少表面小节: ${heading}`).toBe(true)
    }
    const ledgerAt = text.indexOf('## 缺口总账')
    expect(ledgerAt).toBeGreaterThan(0)
    for (let i = 0; i < SURFACE_HEADINGS.length; i++) {
      const start = text.indexOf(SURFACE_HEADINGS[i])
      const end = i + 1 < SURFACE_HEADINGS.length ? text.indexOf(SURFACE_HEADINGS[i + 1]) : ledgerAt
      expect(end, `小节 ${i + 1} 无结束边界`).toBeGreaterThan(start)
      const section = text.slice(start, end)
      for (const field of FIVE_FIELDS) {
        expect(section.includes(field), `表面 ${i + 1} 缺少「${field}」字段`).toBe(true)
      }
    }
  })

  it('工具面清单与 BUILTIN_TOOLS 双向 1:1(无漏、无幻影、无重复)', () => {
    const registryNames = BUILTIN_TOOLS.map((t) => t.metadata.name)
    expect(new Set(registryNames).size, '工具注册表重名').toBe(registryNames.length)
    const tableNames = extractToolTableNames(loadCatalog())
    expect(new Set(tableNames).size, '工具面清单重复行').toBe(tableNames.length)
    const regSet = new Set(registryNames)
    const tblSet = new Set(tableNames)
    expect(registryNames.filter((n) => !tblSet.has(n)), '目录漏登记的工具').toEqual([])
    expect(tableNames.filter((n) => !regSet.has(n)), '目录幻影工具').toEqual([])
  })

  it('目录引用的仓内路径指针全部真实存在', () => {
    const text = loadCatalog()
    const refs = Array.from(new Set(text.match(PATH_REF_RE) ?? []))
    expect(refs.length, '目录应引用实质证据指针').toBeGreaterThan(20)
    const missing = refs.filter((r) => !existsSync(join(REPO_ROOT, r)))
    expect(missing, '目录引用的路径指针不存在').toEqual([])
  })

  it('缺口总账三个诚实锚点在位', () => {
    const text = loadCatalog()
    const ledgerAt = text.indexOf('## 缺口总账')
    expect(ledgerAt).toBeGreaterThan(0)
    const rest = text.slice(ledgerAt)
    const nextSection = rest.indexOf('\n## ')
    const ledger = nextSection >= 0 ? rest.slice(0, nextSection) : rest
    for (const anchor of GAP_ANCHORS) {
      expect(ledger.includes(anchor), `缺口总账缺少诚实锚点: ${anchor}`).toBe(true)
    }
  })
})