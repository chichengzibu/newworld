/**
 * preload API d.ts 投影守卫(P1-10 家族最后一个未覆盖表面)。
 *
 * src/types/electron-api.d.ts 是 preload API 面的渲染端手工维护投影,历史上同步只靠
 * PR 模板提醒("preload.ts 改签名时同步本文件"),零自动化守卫。本守卫用 TypeScript AST
 * 做每命名空间单向子集断言:d.ts 命名空间里声明的每个方法/属性名,必须在
 * electron/preload 对应导出对象中真实存在——最坏的漂移是 d.ts 承诺了运行期不存在的方法。
 * 反方向(preload 有而 d.ts 没有)是合法的:d.ts 是刻意的部分投影,未收编的命名空间
 * 由接口尾部索引签名兜底。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import * as ts from 'typescript'

const root = resolve(__dirname, '../..')

function parseTs(file: string): ts.SourceFile {
  return ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
}

function memberName(name: ts.PropertyName | undefined): string | null {
  if (!name) return null
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text
  return null
}

function findInterface(sf: ts.SourceFile, name: string): ts.InterfaceDeclaration | undefined {
  let found: ts.InterfaceDeclaration | undefined
  const visit = (node: ts.Node): void => {
    if (found) return
    if (ts.isInterfaceDeclaration(node) && node.name.text === name) {
      found = node
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return found
}

// ---------- d.ts 侧:NWElectronAPI 命名空间 -> 成员名列表 ----------

const dtsPath = join(root, 'src', 'types', 'electron-api.d.ts')
const dtsAst = parseTs(dtsPath)
const apiInterface = findInterface(dtsAst, 'NWElectronAPI')

const dtsNamespaces = new Map<string, string[]>()
const dtsNonLiteralMembers: string[] = []

if (apiInterface) {
  for (const member of apiInterface.members) {
    if (!ts.isPropertySignature(member)) continue // 接口自身的索引签名([key: string]: unknown)直接跳过
    const nsName = memberName(member.name)
    if (!nsName) continue
    if (member.type && ts.isTypeLiteralNode(member.type)) {
      const names: string[] = []
      for (const inner of member.type.members) {
        if (ts.isIndexSignatureDeclaration(inner)) continue
        if (ts.isMethodSignature(inner) || ts.isPropertySignature(inner)) {
          const n = memberName(inner.name)
          if (n) names.push(n)
        }
      }
      dtsNamespaces.set(nsName, names)
    } else {
      dtsNonLiteralMembers.push(nsName)
    }
  }
}

// ---------- preload.ts 侧:命名空间 -> api 模块导入映射 ----------

const preloadPath = join(root, 'electron', 'preload.ts')
const preloadAst = parseTs(preloadPath)

const importMap = new Map<string, string>() // 本地标识符 -> api 模块文件
for (const stmt of preloadAst.statements) {
  if (!ts.isImportDeclaration(stmt)) continue
  const specifier = stmt.moduleSpecifier
  if (!ts.isStringLiteral(specifier) || !specifier.text.startsWith('./preload/api/')) continue
  const bindings = stmt.importClause?.namedBindings
  if (!bindings || !ts.isNamedImports(bindings)) continue
  const moduleFile = resolve(dirname(preloadPath), `${specifier.text}.ts`)
  for (const el of bindings.elements) {
    importMap.set(el.name.text, moduleFile)
  }
}

let electronApiObject: ts.ObjectLiteralExpression | undefined
const visitPreload = (node: ts.Node): void => {
  if (
    ts.isVariableDeclaration(node) &&
    ts.isIdentifier(node.name) &&
    node.name.text === 'electronAPI' &&
    node.initializer &&
    ts.isObjectLiteralExpression(node.initializer)
  ) {
    electronApiObject = node.initializer
  }
  ts.forEachChild(node, visitPreload)
}
visitPreload(preloadAst)

const preloadNamespaces = new Map<string, string>() // 命名空间 -> 本地标识符
if (electronApiObject) {
  for (const prop of electronApiObject.properties) {
    // preload.ts 的命名空间全部为 shorthand 形式(dialog, / window, ...),须单独处理
    if (ts.isShorthandPropertyAssignment(prop)) {
      const nsName = memberName(prop.name)
      if (nsName) preloadNamespaces.set(nsName, nsName)
    } else if (ts.isPropertyAssignment(prop)) {
      const nsName = memberName(prop.name)
      if (nsName && ts.isIdentifier(prop.initializer)) {
        preloadNamespaces.set(nsName, prop.initializer.text)
      }
    }
  }
}

// ---------- api 模块侧:export 对象键集 ----------

const exportKeys = new Map<string, Set<string>>() // `${moduleFile}::${exportName}` -> 键集
const nonStaticExports: string[] = []

function collectExports(moduleFile: string): void {
  const sf = parseTs(moduleFile)
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue
    if (!stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer || !ts.isObjectLiteralExpression(decl.initializer)) continue
      const keys = new Set<string>()
      for (const prop of decl.initializer.properties) {
        if (
          ts.isPropertyAssignment(prop) ||
          ts.isMethodDeclaration(prop) ||
          ts.isShorthandPropertyAssignment(prop)
        ) {
          const n = memberName(prop.name)
          if (n) keys.add(n)
          else nonStaticExports.push(`${moduleFile}::${decl.name.text}`)
        } else {
          // SpreadAssignment / ComputedPropertyName 等:无法静态收集,守卫报错提醒扩展
          nonStaticExports.push(`${moduleFile}::${decl.name.text}`)
        }
      }
      exportKeys.set(`${moduleFile}::${decl.name.text}`, keys)
    }
  }
}

const moduleFiles = new Set(importMap.values())
for (const moduleFile of moduleFiles) collectExports(moduleFile)

// ---------- 断言 ----------

describe('preload API d.ts 投影守卫', () => {
  it('d.ts 声明的每个命名空间都存在于 preload electronAPI 对象', () => {
    const missing = [...dtsNamespaces.keys()].filter((ns) => !preloadNamespaces.has(ns))
    expect(missing).toEqual([])
  })

  it('d.ts 命名空间的每个方法/属性名都在对应 preload 导出中真实存在(单向子集)', () => {
    const drift: string[] = []
    for (const [nsName, members] of dtsNamespaces) {
      const localName = preloadNamespaces.get(nsName)
      if (!localName) continue // 上一条用例已报
      const moduleFile = importMap.get(localName)
      if (!moduleFile) {
        drift.push(`${nsName}: preload.ts 未从 ./preload/api/* 导入 ${localName}`)
        continue
      }
      const keys = exportKeys.get(`${moduleFile}::${localName}`)
      if (!keys) {
        drift.push(`${nsName}: 在 ${moduleFile} 中未找到 ${localName} 的导出对象`)
        continue
      }
      for (const m of members) {
        if (!keys.has(m)) drift.push(`${nsName}.${m} 在 preload 导出中不存在`)
      }
    }
    expect(drift).toEqual([])
  })

  it('NWElectronAPI 接口的全部成员都是内联类型字面量(出现非字面量类型时如实处理并更新本守卫)', () => {
    expect(dtsNonLiteralMembers).toEqual([])
  })

  it('preload api 导出对象全部可静态收集(无 spread / 计算属性)', () => {
    expect(nonStaticExports).toEqual([])
  })

  it('投影部分性状态(信息性:d.ts 是刻意部分投影,未收编命名空间由索引签名兜底)', () => {
    console.info(
      `[preload-api-dts-guard] preload 命名空间 ${preloadNamespaces.size} 个,d.ts 已收编 ${dtsNamespaces.size} 个,` +
        `api 模块 ${moduleFiles.size} 个,导出对象 ${exportKeys.size} 个`,
    )
    expect(dtsNamespaces.size).toBeGreaterThan(0)
    expect(preloadNamespaces.size).toBeGreaterThanOrEqual(dtsNamespaces.size)
  })
})