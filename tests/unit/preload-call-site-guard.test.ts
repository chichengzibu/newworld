/**
 * preload 调用点解析守卫(inc-143,P1-10 家族第五腿)。
 *
 * 分工:contract-guard 管请求/响应面(ipcRenderer.invoke ↔ ipcMain.handle),
 * channel-registry 管通道元数据,d.ts 投影守卫管类型面,事件面守卫管事件桥接,
 * 本守卫管渲染端调用点↔preload 方法面的静态解析——src/ 里每个 electronAPI.ns.method
 * 链都必须解析到真实 preload 成员。
 *
 * 背景:渲染端审计(inc-143)发现三处「调用了 preload 面不存在的方法」的陈旧调用点,
 * 全部靠 (window as any) 转换绕开类型检查而长期未被发现:
 *   · CommandPalette 的 window.openDevTools(本批修复:preload window 补 openDevTools 发送端)
 *   · FeedbackModal 的 taskLog.crashCount(本批修复:陈旧命名空间,真实面是 task.crashCount)
 *   · useShortcutConfig 的 shortcut.get/set(UI+composable+单测照着一个从未接线的 API 建,
 *     Settings.test.ts 以 mock 给了假信心;完整接线涉及新增 IPC 通道与 registry 域)
 * 三处均已修复(第三处 inc-157:preload shortcut 命名空间补 get/set,新增
 * electron/ipc/shortcut.ts 域桥接主进程 GlobalShortcut)。清单双向如实:条目一旦可解析
 * (调用点修复或方法补齐),守卫同样报错——不允许静默过期(与事件面守卫同一纪律)。
 *
 * 扫描口径:
 *   · preload 面:electron/preload/api/*.ts 导出对象字面量 + preload.ts 暴露清单交叉核对
 *   · 消费面:src/ 全部 .ts/.vue(.d.ts 为类型投影非消费者,排除),识别 window.electronAPI
 *     直连、(window as any) 转换、别名变量(const x = window.electronAPI as any)、可选链;
 *     .vue 仅取 script 块(模板区零引用,已审计);仅记录链末梢节点,避免内层重复计数
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import * as ts from 'typescript'

const root = resolve(__dirname, '../..')
const apiDir = join(root, 'electron', 'preload', 'api')
const srcDir = join(root, 'src')

/** 冻结清单:已知陈旧调用点(ns.method),待决策(完整接线 / config 部分修复 / 移除 UI 集群)。修复任一处必须同步移除对应条目。
 *  (shortcut.get / shortcut.set 曾在此列:inc-157 完整接线——preload shortcut 命名空间补
 *   get/set + 新增 electron/ipc/shortcut.ts 域桥接主进程 GlobalShortcut,缺口消失,按双向如实纪律从清单移除) */
const KNOWN_STALE_CALL_SITES: string[] = []

function parseTs(name: string, text: string): ts.SourceFile {
  return ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
}

function unwrap(node: ts.Node): ts.Node {
  let cur = node
  for (;;) {
    if (!cur) return cur
    if (
      ts.isAsExpression(cur) ||
      ts.isParenthesizedExpression(cur) ||
      ts.isNonNullExpression(cur) ||
      ts.isSatisfiesExpression(cur)
    ) {
      cur = cur.expression
      continue
    }
    return cur
  }
}

// ---------- preload 方法面 ----------

function collectSurface(): Map<string, string[]> {
  const surface = new Map<string, string[]>()
  for (const f of readdirSync(apiDir).sort()) {
    if (!f.endsWith('.ts')) continue
    const sf = parseTs(f, readFileSync(join(apiDir, f), 'utf8'))
    const visit = (node: ts.Node): void => {
      if (ts.isVariableStatement(node)) {
        const hasExport = (node.modifiers || []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
        if (hasExport) {
          for (const decl of node.declarationList.declarations) {
            if (ts.isIdentifier(decl.name) && decl.initializer && ts.isObjectLiteralExpression(decl.initializer)) {
              const members: string[] = []
              for (const prop of decl.initializer.properties) {
                if (ts.isSpreadAssignment(prop) || !prop.name) continue
                if (ts.isIdentifier(prop.name)) members.push(prop.name.text)
                else if (ts.isComputedPropertyName(prop)) members.push('<computed>')
                else if (ts.isStringLiteral(prop.name)) members.push(prop.name.text)
              }
              surface.set(decl.name.text, members)
            }
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    ts.forEachChild(sf, visit)
  }
  return surface
}

function collectExposedOrder(): string[] {
  const sf = parseTs('preload.ts', readFileSync(join(root, 'electron', 'preload.ts'), 'utf8'))
  const order: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        if (
          ts.isIdentifier(decl.name) &&
          decl.name.text === 'electronAPI' &&
          decl.initializer &&
          ts.isObjectLiteralExpression(decl.initializer)
        ) {
          for (const prop of decl.initializer.properties) {
            if (ts.isShorthandPropertyAssignment(prop) && ts.isIdentifier(prop.name)) order.push(prop.name.text)
            else if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name)) order.push(prop.name.text)
          }
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  ts.forEachChild(sf, visit)
  return order
}

// ---------- src/ 消费扫描 ----------

function collectSrcFiles(): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, ent.name)
      if (ent.isDirectory()) {
        walk(p)
        continue
      }
      if (!/\.(ts|tsx|js|vue)$/.test(ent.name)) continue
      if (ent.name.endsWith('.d.ts')) continue
      out.push(p)
    }
  }
  walk(srcDir)
  return out
}

/**
 * 扫描 src/ 全部 electronAPI 调用链。
 * violations:未解析到 preload 面的调用点(ns.method 或未知 ns),key 去重、值收集调用点位置;
 * dynamic:动态下标访问点(会成为审计盲区)。
 */
function scanCallSites(surface: Map<string, string[]>) {
  const violations = new Map<string, string[]>()
  const dynamic: string[] = []

  for (const file of collectSrcFiles()) {
    const raw = readFileSync(file, 'utf8')
    const blocks: Array<{ text: string; offsetLine: number }> = []
    if (file.endsWith('.vue')) {
      const re = /<script\b[^>]*>([\s\S]*?)<\/script>/g
      let m: RegExpExecArray | null
      while ((m = re.exec(raw))) {
        blocks.push({ text: m[1], offsetLine: raw.slice(0, m.index).split('\n').length })
      }
    } else {
      blocks.push({ text: raw, offsetLine: 1 })
    }
    if (blocks.length === 0) continue
    const rel = relative(root, file)

    for (const { text, offsetLine } of blocks) {
      const sf = parseTs(rel + '.script', text)
      // 别名变量:初始化为 window.electronAPI(含解构兜底)
      const aliases = new Set<string>()
      const visitAliases = (node: ts.Node): void => {
        if (ts.isVariableDeclaration(node) && node.initializer) {
          const init = unwrap(node.initializer)
          if (ts.isPropertyAccessExpression(init)) {
            const e = unwrap(init.expression)
            if (ts.isIdentifier(e) && e.text === 'window' && init.name.text === 'electronAPI') {
              if (ts.isIdentifier(node.name)) aliases.add(node.name.text)
              else if (ts.isObjectBindingPattern(node.name) || ts.isArrayBindingPattern(node.name)) {
                for (const el of node.name.elements) if (ts.isIdentifier(el.name)) aliases.add(el.name.text)
              }
            }
          }
        }
        ts.forEachChild(node, visitAliases)
      }
      ts.forEachChild(sf, visitAliases)

      const lineOf = (pos: number): string => {
        const { line } = sf.getLineAndCharacterOfPosition(pos)
        return rel + ':' + (offsetLine + line)
      }

      // 从根(window.electronAPI 或别名标识符)向下收集属性链
      const getRoot = (node: ts.Node): string[] | null => {
        let cur = node
        const chain: string[] = []
        for (;;) {
          const u = unwrap(cur)
          if (ts.isPropertyAccessExpression(u)) {
            chain.unshift(u.name.text)
            cur = u.expression
            continue
          }
          const base = unwrap(cur)
          if (ts.isIdentifier(base)) {
            if (base.text === 'window' && chain.length >= 1 && chain[0] === 'electronAPI') return chain.slice(1)
            if (aliases.has(base.text)) return chain
          }
          return null
        }
      }

      // 仅记录链末梢:父节点是「以本节点为表达式」的属性访问时属内层,跳过
      const isInner = (node: ts.Node): boolean => {
        const p = node.parent
        if (!p) return false
        const pu = unwrap(p)
        return ts.isPropertyAccessExpression(pu) && pu.expression === node
      }

      const record = (chain: string[], pos: number): void => {
        const where = lineOf(pos)
        if (chain.length === 0) return // window.electronAPI 整体作为值引用,非调用点
        const ns = chain[0]
        if (chain.length === 1) {
          if (!surface.has(ns)) {
            if (!violations.has(ns)) violations.set(ns, [])
            violations.get(ns)!.push(where)
          }
          return
        }
        const method = chain[1]
        const key = ns + '.' + method
        if (!surface.has(ns) || !surface.get(ns)!.includes(method)) {
          if (!violations.has(key)) violations.set(key, [])
          violations.get(key)!.push(where)
        }
      }

      const visit = (node: ts.Node): void => {
        if (ts.isPropertyAccessExpression(node)) {
          if (!isInner(node)) {
            const chain = getRoot(node)
            if (chain) record(chain, node.pos)
          }
        } else if (ts.isElementAccessExpression(node)) {
          if (getRoot(unwrap(node.expression))) dynamic.push(lineOf(node.pos))
        }
        ts.forEachChild(node, visit)
      }
      ts.forEachChild(sf, visit)
    }
  }
  return { violations, dynamic }
}

describe('preload 调用点解析守卫(inc-143)', () => {
  it('preload 面静态可收集:39 命名空间且与 preload.ts 暴露清单一致', () => {
    const surface = collectSurface()
    const exposed = collectExposedOrder()
    expect(surface.size).toBe(39)
    expect(exposed.length).toBe(39)
    expect([...surface.keys()].sort()).toEqual([...exposed].sort())
  })

  it('src/ 全部 electronAPI.ns.method 调用点解析到真实 preload 成员(冻结清单双向如实)', () => {
    const surface = collectSurface()
    const { violations } = scanCallSites(surface)
    const detail = [...violations].map(([k, v]) => k + ' @ ' + v.join(', ')).join(' | ')
    expect([...violations.keys()].sort(), '陈旧调用点(须修复或按双向如实纪律更新冻结清单): ' + detail).toEqual(
      [...KNOWN_STALE_CALL_SITES].sort()
    )
  })

  it('渲染端无动态下标访问 electronAPI(动态面会成为调用点审计盲区,出现即须显式处置)', () => {
    const surface = collectSurface()
    const { dynamic } = scanCallSites(surface)
    expect(dynamic).toEqual([])
  })
})