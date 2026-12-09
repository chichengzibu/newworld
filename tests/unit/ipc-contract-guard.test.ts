/**
 * Full IPC contract guard.
 *
 * The older split guard scans only electron/ipc and IpcServer.ts with a
 * regex. This guard walks the entire electron/ source tree with the
 * TypeScript AST and resolves static channel constants before comparing both
 * sides of the bridge.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { extname, join, relative, resolve } from 'node:path'
import * as ts from 'typescript'

const root = resolve(__dirname, '../..')
const electronRoot = join(root, 'electron')

interface SourceFile {
  path: string
  rel: string
  text: string
  ast: ts.SourceFile
}

interface ChannelUse {
  channel: string
  where: string
}

function sourceFiles(dir: string): SourceFile[] {
  const files: SourceFile[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    const stat = statSync(path)
    if (stat.isDirectory()) {
      files.push(...sourceFiles(path))
      continue
    }
    if (extname(name) !== '.ts' || name.endsWith('.d.ts')) continue
    const text = readFileSync(path, 'utf8')
    files.push({
      path,
      rel: relative(root, path).replaceAll('\\', '/'),
      text,
      ast: ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS),
    })
  }
  return files
}

function unwrapExpression(expression: ts.Expression): ts.Expression {
  let current = expression
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression
  }
  return current
}

function propertyKey(node: ts.PropertyName | ts.PropertyAssignment['name']): string | null {
  if (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNumericLiteral(node)) {
    return node.text
  }
  return null
}

const files = sourceFiles(electronRoot)
const stringConstants = new Map<string, string>()
const objectConstants = new Map<string, Map<string, string>>()

for (const file of files) {
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const initializer = unwrapExpression(node.initializer)
      if (ts.isStringLiteral(initializer) || ts.isNoSubstitutionTemplateLiteral(initializer)) {
        stringConstants.set(node.name.text, initializer.text)
      } else if (ts.isObjectLiteralExpression(initializer)) {
        const entries = new Map<string, string>()
        for (const property of initializer.properties) {
          if (!ts.isPropertyAssignment(property)) continue
          const key = propertyKey(property.name)
          if (!key) continue
          const value = unwrapExpression(property.initializer)
          if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) {
            entries.set(key, value.text)
          }
        }
        objectConstants.set(node.name.text, entries)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file.ast)
}

function resolveChannel(expression: ts.Expression): string | undefined {
  const current = unwrapExpression(expression)
  if (ts.isStringLiteral(current) || ts.isNoSubstitutionTemplateLiteral(current)) {
    return current.text
  }
  if (ts.isIdentifier(current)) return stringConstants.get(current.text)
  if (ts.isPropertyAccessExpression(current) && ts.isIdentifier(current.expression)) {
    return objectConstants.get(current.expression.text)?.get(current.name.text)
  }
  if (
    ts.isElementAccessExpression(current) &&
    ts.isIdentifier(current.expression) &&
    current.argumentExpression &&
    ts.isStringLiteral(current.argumentExpression)
  ) {
    return objectConstants.get(current.expression.text)?.get(current.argumentExpression.text)
  }
  return undefined
}

function calleeName(expression: ts.Expression): { object: string; method: string } | null {
  if (
    ts.isPropertyAccessExpression(expression) &&
    ts.isIdentifier(expression.expression)
  ) {
    return { object: expression.expression.text, method: expression.name.text }
  }
  return null
}

const handlerUses: ChannelUse[] = []
const preloadUses: ChannelUse[] = []
const unresolvedHandlers: Array<{ where: string; raw: string }> = []
const unresolvedPreloads: Array<{ where: string; raw: string }> = []

for (const file of files) {
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = calleeName(node.expression)
      const firstArg = node.arguments[0]
      if (callee && firstArg) {
        if (callee.object === 'ipcMain' && callee.method === 'handle') {
          const channel = resolveChannel(firstArg)
          if (channel) handlerUses.push({ channel, where: file.rel })
          else unresolvedHandlers.push({ where: file.rel, raw: firstArg.getText(file.ast) })
        } else if (callee.object === 'ipcRenderer' && callee.method === 'invoke') {
          const channel = resolveChannel(firstArg)
          if (channel) preloadUses.push({ channel, where: file.rel })
          else unresolvedPreloads.push({ where: file.rel, raw: firstArg.getText(file.ast) })
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file.ast)
}

function duplicates(uses: ChannelUse[]): string[] {
  const locations = new Map<string, string[]>()
  for (const use of uses) {
    const list = locations.get(use.channel) ?? []
    list.push(use.where)
    locations.set(use.channel, list)
  }
  return [...locations.entries()]
    .filter(([, where]) => where.length > 1)
    .map(([channel, where]) => `${channel}: ${where.join(', ')}`)
}

describe('IPC bridge contract', () => {
  it('resolves every static handler and preload invoke channel', () => {
    expect(unresolvedPreloads, `无法静态解析的 preload.invoke：${JSON.stringify(unresolvedPreloads)}`)
      .toEqual([])

    // IpcServer.register(channel, handler) is the single intentional dynamic
    // registration. Business handlers must stay statically auditable.
    expect(unresolvedHandlers).toEqual([
      { where: 'electron/core/IpcServer.ts', raw: 'channel' },
    ])
  })

  it('has no duplicate handler registrations', () => {
    expect(duplicates(handlerUses)).toEqual([])
  })

  it('every preload invoke reaches a registered handler', () => {
    const handlers = new Set(handlerUses.map((use) => use.channel))
    const missing = [...new Set(preloadUses.map((use) => use.channel))]
      .filter((channel) => !handlers.has(channel))
    expect(missing, `preload.invoke 无对应 handler：${missing.join(', ')}`).toEqual([])
  })

  it('every handler has a preload consumer', () => {
    const preloadChannels = new Set(preloadUses.map((use) => use.channel))
    const handlerOnly = [...new Set(handlerUses.map((use) => use.channel))]
      .filter((channel) => !preloadChannels.has(channel))
      .sort()
    expect(
      handlerOnly,
      '以下 handler 没有可审计的渲染端调用者：\n' + handlerOnly.join('\n'),
    ).toEqual([])
  })

  it('keeps the bridge surface large enough to catch a broken scanner', () => {
    expect(new Set(handlerUses.map((use) => use.channel)).size).toBeGreaterThan(200)
    expect(new Set(preloadUses.map((use) => use.channel)).size).toBeGreaterThan(200)
  })
})
