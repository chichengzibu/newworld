/**
 * New World - 插件清单校验(纯函数,fail-closed)
 *
 * plugin.json 是插件的唯一声明入口。任何字段不合法都直接拒绝,
 * 不进入宿主。与技能包校验同构:有界、路径安全、拒绝原型污染键。
 * 本文件不做任何 IO —— 读盘与解析由 PluginHost 负责,这里只收
 * 已解析的 unknown 值,便于纯单测。
 */
import type { PluginHookContribution, PluginManifest, PluginToolContribution } from './PluginTypes'
import { normalizeHookRuleInput } from '../hooks/HookTypes'

const ID_PATTERN = /^[a-z0-9][a-z0-9.-]*$/
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/
const TOOL_NAME_PATTERN = /^[A-Za-z0-9_-]+$/
const MAX_MANIFEST_BYTES = 64 * 1024
const MAX_TOOLS = 64
const MAX_PERMISSIONS = 32
const MAX_NAME_LEN = 64
const MAX_DESCRIPTION_LEN = 2000
/** 单插件声明 hooks 上限 (inc-428;与工具/权限上限同量级,防清单膨胀) */
const MAX_HOOKS = 32
const BLOCKED_KEYS = new Set(['__proto__', 'prototype', 'constructor'])

export interface ManifestParseResult {
  ok: boolean
  manifest?: PluginManifest
  error?: string
}

function assertNoBlockedKeys(value: unknown, label: string): void {
  if (!value || typeof value !== 'object') return
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertNoBlockedKeys(v, `${label}[${i}]`))
    return
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (BLOCKED_KEYS.has(key)) {
      throw new Error(`清单包含不安全字段: ${label}.${key}`)
    }
    assertNoBlockedKeys((value as Record<string, unknown>)[key], `${label}.${key}`)
  }
}

function asString(v: unknown, field: string, maxLen: number): string {
  if (typeof v !== 'string') throw new Error(`清单字段 ${field} 必须是字符串`)
  const s = v.trim()
  if (!s) throw new Error(`清单字段 ${field} 不能为空`)
  if (s.length > maxLen) throw new Error(`清单字段 ${field} 过长(最多 ${maxLen} 字符)`)
  return s
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function parseToolContribution(raw: unknown, index: number): PluginToolContribution {
  if (!isPlainObject(raw)) {
    throw new Error(`contributes.tools[${index}] 必须是对象`)
  }
  assertNoBlockedKeys(raw, `contributes.tools[${index}]`)
  const name = asString(raw.name, `contributes.tools[${index}].name`, MAX_NAME_LEN)
  if (!TOOL_NAME_PATTERN.test(name)) {
    throw new Error(`工具名 ${name} 只能包含字母、数字、下划线与连字符`)
  }
  const description = asString(
    raw.description,
    `contributes.tools[${index}].description`,
    MAX_DESCRIPTION_LEN,
  )
  const out: PluginToolContribution = { name, description }
  if (raw.parameters !== undefined) {
    if (!isPlainObject(raw.parameters)) {
      throw new Error(`contributes.tools[${index}].parameters 必须是对象`)
    }
    assertNoBlockedKeys(raw.parameters, `contributes.tools[${index}].parameters`)
    out.parameters = raw.parameters
  }
  if (raw.requiresPermission !== undefined) out.requiresPermission = Boolean(raw.requiresPermission)
  if (raw.sideEffect !== undefined) out.sideEffect = Boolean(raw.sideEffect)
  return out
}

function safeMainPath(main: string): boolean {
  if (main.includes('\0')) return false
  if (main.startsWith('/') || /^[a-zA-Z]:/.test(main)) return false
  return !main.split('/').includes('..')
}

/**
 * contributes.hooks[i] 校验 (inc-428,fail-closed:非法即整包拒绝,与工具同纪律)。
 * 字段校验复用用户 hooks 同一纯函数 (HookTypes.normalizeHookRuleInput):
 * event 白名单 / matcher 非空有界无控制字符 / command 同 / timeoutMs 夹到 [1s,120s]。
 * 插件 hooks 无 enabled 面 —— 停用插件即停用其全部 hooks (PluginManager 注销)。
 */
function parseHookContribution(raw: unknown, index: number): PluginHookContribution {
  if (!isPlainObject(raw)) {
    throw new Error(`contributes.hooks[${index}] 必须是对象`)
  }
  assertNoBlockedKeys(raw, `contributes.hooks[${index}]`)
  const normalized = normalizeHookRuleInput({
    event: raw.event,
    matcher: raw.matcher,
    command: raw.command,
    timeoutMs: raw.timeoutMs,
    enabled: true,
  })
  if (!normalized.ok) {
    throw new Error(`contributes.hooks[${index}] 校验失败: ${normalized.error}`)
  }
  return {
    event: normalized.rule.event,
    matcher: normalized.rule.matcher,
    command: normalized.rule.command,
    timeoutMs: normalized.rule.timeoutMs,
  }
}

export function parsePluginManifest(
  raw: unknown,
  sourceLabel = 'plugin.json',
): ManifestParseResult {
  try {
    let byteLength = 0
    try {
      byteLength = Buffer.byteLength(JSON.stringify(raw ?? null), 'utf8')
    } catch {
      return { ok: false, error: `${sourceLabel} 无法序列化` }
    }
    if (byteLength > MAX_MANIFEST_BYTES) {
      return { ok: false, error: `${sourceLabel} 过大(最多 ${MAX_MANIFEST_BYTES} 字节)` }
    }
    if (!isPlainObject(raw)) {
      return { ok: false, error: `${sourceLabel} 必须是 JSON 对象` }
    }
    assertNoBlockedKeys(raw, sourceLabel)

    const id = asString(raw.id, 'id', MAX_NAME_LEN)
    if (!ID_PATTERN.test(id)) {
      return {
        ok: false,
        error: `id ${id} 不合法:只能小写字母/数字开头,可含 . 与 -,且不超过 ${MAX_NAME_LEN} 字符`,
      }
    }
    const name = asString(raw.name, 'name', MAX_NAME_LEN)
    const version = asString(raw.version, 'version', 32)
    if (!SEMVER_PATTERN.test(version)) {
      return { ok: false, error: `version ${version} 不符合 semver(x.y.z)` }
    }
    const description = asString(raw.description, 'description', MAX_DESCRIPTION_LEN)
    const main = asString(raw.main, 'main', 256)
    if (!safeMainPath(main)) {
      return { ok: false, error: `main ${main} 不合法:必须是插件目录内的相对路径` }
    }

    const manifest: PluginManifest = { id, name, version, description, main }
    if (typeof raw.author === 'string' && raw.author.trim()) {
      manifest.author = raw.author.trim().slice(0, 200)
    }
    if (typeof raw.license === 'string' && raw.license.trim()) {
      manifest.license = raw.license.trim().slice(0, 64)
    }

    if (raw.permissions !== undefined) {
      if (!Array.isArray(raw.permissions)) {
        return { ok: false, error: 'permissions 必须是数组' }
      }
      const perms: string[] = []
      for (const p of raw.permissions) {
        if (typeof p !== 'string') return { ok: false, error: 'permissions 条目必须是字符串' }
        const token = p.trim()
        if (!token) continue
        if (perms.length >= MAX_PERMISSIONS) {
          return { ok: false, error: `permissions 过多(最多 ${MAX_PERMISSIONS} 个)` }
        }
        perms.push(token.slice(0, 64))
      }
      if (perms.length > 0) manifest.permissions = perms
    }

    if (raw.contributes !== undefined) {
      if (!isPlainObject(raw.contributes)) {
        return { ok: false, error: 'contributes 必须是对象' }
      }
      assertNoBlockedKeys(raw.contributes, 'contributes')
      const contributes: NonNullable<PluginManifest['contributes']> = {}
      const toolsRaw = raw.contributes.tools
      if (toolsRaw !== undefined) {
        if (!Array.isArray(toolsRaw)) {
          return { ok: false, error: 'contributes.tools 必须是数组' }
        }
        if (toolsRaw.length > MAX_TOOLS) {
          return { ok: false, error: `贡献工具过多(最多 ${MAX_TOOLS} 个)` }
        }
        const seen = new Set<string>()
        const tools: PluginToolContribution[] = []
        for (let i = 0; i < toolsRaw.length; i++) {
          const tool = parseToolContribution(toolsRaw[i], i)
          if (seen.has(tool.name)) throw new Error(`重复的工具名 ${tool.name}`)
          seen.add(tool.name)
          tools.push(tool)
        }
        if (tools.length > 0) contributes.tools = tools
      }
      const hooksRaw = raw.contributes.hooks
      if (hooksRaw !== undefined) {
        if (!Array.isArray(hooksRaw)) {
          return { ok: false, error: 'contributes.hooks 必须是数组' }
        }
        if (hooksRaw.length > MAX_HOOKS) {
          return { ok: false, error: `贡献 hooks 过多(最多 ${MAX_HOOKS} 个)` }
        }
        const hooks: PluginHookContribution[] = []
        for (let i = 0; i < hooksRaw.length; i++) {
          hooks.push(parseHookContribution(hooksRaw[i], i))
        }
        if (hooks.length > 0) contributes.hooks = hooks
      }
      if (contributes.tools || contributes.hooks) manifest.contributes = contributes
    }

    return { ok: true, manifest }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
