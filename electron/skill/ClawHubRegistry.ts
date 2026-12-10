/**
 * New World - ClawHub 远程仓库 (registry) 拉取 + 验签 + 安装
 *
 * 这是把"作者推送技能 / 用户检查更新一键装"做实的最后一公里:
 *  - 之前 ClawHubManager 是纯本地模拟云端, fetchRegistry 为零, 用户装不进任何第三方技能。
 *  - 现在 ClawHubRegistry 真去拉一个 registry（GitHub Release / raw / 任意 CDN 目录都行）,
 *    拿到 index.json（技能清单）, 下载签名后的 .zip, 用 Ed25519 公钥验签, 再调 importSkillFromZip。
 *
 * 信任链:
 *  - 作者用 Ed25519 私钥对 zip 字节签名。私钥不入仓,开发私钥外置在
 *    C:\Users\<user>\.newworld-secrets\clawhub-dev-ed25519.key,通过环境变量
 *    NW_CLAWHUB_KEY 指向(见 scripts/build-registry.mjs 的查找链)。生产请换自己的私钥。
 *  - App 端用内置/配置的 Ed25519 公钥验签。公钥优先级:
 *      1. 环境变量 NW_CLAWHUB_PUBKEY
 *      2. userData/clawhub-pubkey.txt
 *      3. 未打包开发态下使用 DEV_PUBLIC_KEY (与上述外置开发私钥配对)
 *  - 打包态三处都没有公钥 -> 拒绝安装, 绝不跳过验签。
 *
 * registry 基址优先级:
 *      1. 环境变量 NW_CLAWHUB_REGISTRY
 *      2. userData/clawhub-registry.txt
 *  - 未配置时明确返回 not_configured, 不请求占位域名。
 *
 * index.json 规范见 scripts/build-registry.mjs 产物格式。
 */

import { LogManager } from '../core/LogManager'
import { getHost } from '../platform/runtime'
import { SkillLoader } from './SkillLoader'
import { SkillVersioning } from './SkillVersioning'

import * as fs from 'node:fs'
import * as path from 'node:path'
import * as https from 'node:https'
import { URL } from 'node:url'
import { createPublicKey, verify as cryptoVerify } from 'node:crypto'

/** 开发用内置公钥 (SPKI DER, hex) — 仅未打包态可用, 发布包必须配置自有公钥。 */
const DEV_PUBLIC_KEY =
  '302a300506032b65700321001204d8cad802577773f194d0a1e6577496a81d1116e1f027136729a34a7b0c2c'

const MAX_INDEX_BYTES = 2 * 1024 * 1024
const MAX_ZIP_BYTES = 64 * 1024 * 1024
const MAX_REGISTRY_ENTRIES = 5_000

/**
 * 【inc-193】条目 id 安全形态 —— 与发布端 scripts/build-registry.mjs 的 ID_PATTERN 同口径。
 * 条目 id 是 registry 可控数据,install() 会把它拼进临时文件名(userData/clawhub-tmp/<id>-<ts>.zip):
 * 含路径分隔符或前导点的 id 能借路径遍历逃出临时目录,把已验签的 zip 落到任意相对路径。
 * 客户端在归一层 fail-closed 拒绝整份索引;首字符必须字母数字,天然排除 . 与 .. 两种目录段形态。
 */
const REGISTRY_ENTRY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export type ClawHubRegistryErrorCode =
  | 'registry_not_configured'
  | 'invalid_registry_url'
  | 'https_required'
  | 'response_too_large'
  | 'invalid_index'
  | 'network_error'

export interface ClawHubRegistryEntry {
  id: string
  name: string
  description: string
  version: string
  author: string
  category: string
  tags: string[]
  /** 指向 .zip 的绝对 http(s) 地址 */
  zipUrl: string
  /** 对 zip 原始字节做 Ed25519 签名后的 hex 串 */
  signature: string
  changelog?: string
  /**
   * 【inc-85】已被作者/运营方撤销 —— 客户端拒绝安装/更新该条目(fail-closed)。
   *
   * 信任模型说明:index.json 本身不带签名(只有 zip 带),所以撤销是与索引
   * 同信任级的可用性/信任元数据信号,不是密码学保证 —— 与索引已承载的
   * 版本号/下载地址/签名值同一信任级;完全控制索引的托管方本就能忽略它,
   * 这也是 registry 托管必须 HTTPS 且访问受控的原因。
   */
  revoked?: boolean
  /** 撤销原因(UI 与拒绝提示展示) */
  revokedReason?: string
  /** 撤销时间(epoch ms,可选) */
  revokedAt?: number
}

export interface ClawHubRegistryIndex {
  registry: string
  version: number
  updatedAt: number
  skills: ClawHubRegistryEntry[]
}

export interface ClawHubRegistryItem extends ClawHubRegistryEntry {
  /** 本地已装版本, 未装为 null */
  installedVersion: string | null
  /** 是否已装且可更新 */
  hasUpdate: boolean
}

export interface ClawHubRegistryListResult {
  success: boolean
  items: ClawHubRegistryItem[]
  registry?: string
  error?: string
  code?: ClawHubRegistryErrorCode
}

type IndexFetchResult =
  | { success: true; index: ClawHubRegistryIndex; registry: string }
  | { success: false; error: string; code: ClawHubRegistryErrorCode }

export class ClawHubRegistry {
  private static instance: ClawHubRegistry
  private log = LogManager.getInstance()

  private constructor() {}

  public static getInstance(): ClawHubRegistry {
    if (!ClawHubRegistry.instance) ClawHubRegistry.instance = new ClawHubRegistry()
    return ClawHubRegistry.instance
  }

  /** 解析 registry 基址；返回 null 表示用户尚未配置。 */
  private resolveBaseUrl(): string | null {
    const env = process.env.NW_CLAWHUB_REGISTRY
    if (env && env.trim()) return env.trim()
    try {
      const file = path.join(getHost().getPath('userData'), 'clawhub-registry.txt')
      if (fs.existsSync(file)) {
        const v = fs.readFileSync(file, 'utf-8').trim()
        if (v) return v
      }
    } catch {
      /* ignore */
    }
    return null
  }

  /** 解析验签公钥 (hex) */
  private resolvePublicKey(): string | null {
    const env = process.env.NW_CLAWHUB_PUBKEY
    if (env && env.trim()) return env.trim()
    try {
      const file = path.join(getHost().getPath('userData'), 'clawhub-pubkey.txt')
      if (fs.existsSync(file)) {
        const v = fs.readFileSync(file, 'utf-8').trim()
        if (v) return v
      }
    } catch {
      /* ignore */
    }
    try {
      return getHost().isPackaged() ? null : DEV_PUBLIC_KEY
    } catch {
      return null
    }
  }

  /**
   * 拉取并校验 index.json。
   *
   * 网络错误、HTTPS/索引格式错误和“未配置”都保留为结构化失败，调用方不能
   * 再把它们折叠成“成功但空列表”。
   */
  private async fetchIndexResult(baseUrl?: string): Promise<IndexFetchResult> {
    const rawBase = String(baseUrl ?? '').trim() || this.resolveBaseUrl()
    if (!rawBase) {
      return {
        success: false,
        code: 'registry_not_configured',
        error: '未配置私有技能仓库地址',
      }
    }
    const base = normalizeRegistryBaseUrl(rawBase)
    if (!base) {
      return {
        success: false,
        code: 'invalid_registry_url',
        error: '仓库地址无效，必须是 HTTPS URL',
      }
    }

    const url = `${base}/index.json`
    try {
      this.log.info(`[ClawHubRegistry] 拉取 registry: ${url}`)
      const raw = (await this.httpGet(url, false, MAX_INDEX_BYTES)) as string
      const parsed = normalizeRegistryIndex(raw, base)
      if (!parsed.success) return parsed
      return { success: true, index: parsed.index, registry: base }
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e)
      this.log.warn(`[ClawHubRegistry] 拉取 registry 失败: ${url}`, e)
      return {
        success: false,
        code: classifyFetchError(error),
        error,
      }
    }
  }

  /** 列出远程技能，并把未配置/离线/索引损坏与实际空仓库区分开。 */
  public async listResult(baseUrl?: string): Promise<ClawHubRegistryListResult> {
    const fetched = await this.fetchIndexResult(baseUrl)
    if (!fetched.success) {
      return {
        success: false,
        items: [],
        error: fetched.error,
        code: fetched.code,
      }
    }
    const installed = this.installedByName()
    const items = fetched.index.skills.map((s) => {
      const iv = installed.get(s.name.toLowerCase()) ?? null
      return {
        ...s,
        installedVersion: iv,
        hasUpdate: iv !== null && this.isNewer(s.version, iv),
      }
    })
    return {
      success: true,
      items,
      registry: fetched.registry,
    }
  }

  /** 安装/更新某个 registry 技能: 下载 zip -> 验签 -> importSkillFromZip */
  public async install(
    entryId: string,
    baseUrl?: string,
  ): Promise<{ success: boolean; error?: string; skillId?: string }> {
    const fetched = await this.fetchIndexResult(baseUrl)
    if (!fetched.success) return { success: false, error: fetched.error }
    const entry = fetched.index.skills.find((s) => s.id === entryId)
    if (!entry) return { success: false, error: `registry 中找不到技能 ${entryId}` }

    // 【inc-85】已撤销条目 fail-closed:下载与验签之前就拒绝,并把原因说清。
    if (entry.revoked) {
      this.log.warn(`[ClawHubRegistry] 技能已被撤销, 拒绝安装: ${entry.name}`)
      return {
        success: false,
        error: `该技能已被作者撤销${entry.revokedReason ? `：${entry.revokedReason}` : ''}，拒绝安装`,
      }
    }

    try {
      this.log.info(`[ClawHubRegistry] 下载技能包: ${entry.zipUrl}`)
      const zipBuf = (await this.httpGet(entry.zipUrl, true, MAX_ZIP_BYTES)) as Buffer

      // 验签
      const pub = this.resolvePublicKey()
      if (!pub) {
        this.log.warn('[ClawHubRegistry] 未配置签名公钥, 拒绝安装')
        return {
          success: false,
          error: '未配置私有技能仓库签名公钥，已拒绝安装',
        }
      }
      const ok = verifyEd25519(zipBuf, entry.signature, pub)
      if (!ok) {
        this.log.warn(`[ClawHubRegistry] 验签失败, 拒绝安装: ${entry.name}`)
        return { success: false, error: '技能包签名校验失败,已拒绝安装（可能被篡改）' }
      }
      this.log.info(`[ClawHubRegistry] 验签通过: ${entry.name}@${entry.version}`)

      // 落临时文件后走统一导入 (复用双格式解析 + 资源拷贝)
      const tmp = path.join(
        getHost().getPath('userData'),
        'clawhub-tmp',
        `${entry.id}-${Date.now()}.zip`,
      )
      fs.mkdirSync(path.dirname(tmp), { recursive: true })
      fs.writeFileSync(tmp, zipBuf)

      const skillLoader = SkillLoader.getInstance()
      const result = await skillLoader.importSkillFromZip(tmp)
      fs.rmSync(tmp, { force: true })
      if (!result.success) return result
      return { success: true, skillId: result.skillId }
    } catch (e: any) {
      this.log.error('[ClawHubRegistry] 安装失败', e)
      return { success: false, error: e.message || '安装失败' }
    }
  }

  // ============ 内部工具 ============

  /** 本地已装技能: name(小写) -> version。version 取自 SkillVersioning 历史; 取不到时用 null。 */
  private installedByName(): Map<string, string | null> {
    const map = new Map<string, string | null>()
    try {
      const all = SkillLoader.getInstance().getAllSkills()
      for (const s of all) {
        const name = (s.name || '').toLowerCase()
        if (name) {
          map.set(
            name,
            SkillVersioning.getInstance().latest(s.name)?.version
              ?? (s as any).version
              ?? null,
          )
        }
      }
    } catch {
      /* ignore */
    }
    return map
  }

  private isNewer(a: string, b: string): boolean {
    const pa = a.split('.').map((x) => parseInt(x, 10) || 0)
    const pb = b.split('.').map((x) => parseInt(x, 10) || 0)
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const x = pa[i] || 0
      const y = pb[i] || 0
      if (x > y) return true
      if (x < y) return false
    }
    return false
  }

  /** HTTPS GET, 支持有限跳转和字节预算。 */
  private httpGet(target: string, asBuffer: boolean, maxBytes: number, redirects = 5): Promise<Buffer | string> {
    return new Promise((resolve, reject) => {
      let settled = false
      const fail = (error: unknown): void => {
        if (settled) return
        settled = true
        reject(error)
      }
      const request = (urlStr: string, depth: number) => {
        if (depth <= 0) return fail(new Error('重定向次数过多'))
        let u: URL
        try {
          u = new URL(urlStr)
        } catch (e) {
          return fail(e)
        }
        if (u.protocol !== 'https:') {
          return fail(Object.assign(new Error(`仅允许 HTTPS: ${u.protocol}`), { code: 'https_required' }))
        }
        const req = https.request(
          urlStr,
          { method: 'GET', headers: { 'User-Agent': 'New World-ClawHub/1.0' } },
          (res) => {
            const code = res.statusCode ?? 0
            if (code >= 300 && code < 400 && res.headers.location) {
              res.resume()
              let next: URL
              try {
                next = new URL(res.headers.location, u)
              } catch (e) {
                return fail(e)
              }
              if (next.protocol !== 'https:') {
                return fail(Object.assign(
                  new Error(`拒绝 HTTPS 降级重定向: ${next.toString()}`),
                  { code: 'https_required' },
                ))
              }
              return request(next.toString(), depth - 1)
            }
            if (code >= 400) {
              res.resume()
              return fail(new Error(`HTTP ${code} (${urlStr})`))
            }
            const contentLength = Number(res.headers['content-length'] ?? 0)
            if (Number.isFinite(contentLength) && contentLength > maxBytes) {
              res.resume()
              return fail(Object.assign(
                new Error(`响应超过 ${maxBytes} bytes`),
                { code: 'response_too_large' },
              ))
            }
            const chunks: Buffer[] = []
            let total = 0
            res.on('data', (c) => {
              if (settled) return
              const chunk = Buffer.from(c)
              total += chunk.length
              if (total > maxBytes) {
                fail(Object.assign(
                  new Error(`响应超过 ${maxBytes} bytes`),
                  { code: 'response_too_large' },
                ))
                res.destroy()
                return
              }
              chunks.push(chunk)
            })
            res.on('end', () => {
              if (settled) return
              settled = true
              const buf = Buffer.concat(chunks)
              resolve(asBuffer ? buf : buf.toString('utf-8'))
            })
            res.on('error', fail)
          },
        )
        req.on('error', fail)
        req.setTimeout(15000, () => {
          req.destroy()
          fail(new Error('请求超时'))
        })
        req.end()
      }
      request(target, redirects)
    })
  }
}

/**
 * Ed25519 验签: 对 zip 原始字节签名, 公钥 hex(SPKI DER)。
 * 返回 true 表示签名有效。
 */
export function verifyEd25519(content: Buffer, signatureHex: string, publicKeyHex: string): boolean {
  try {
    const pub = createPublicKey({ key: Buffer.from(publicKeyHex, 'hex'), format: 'der', type: 'spki' })
    const sig = Buffer.from(signatureHex, 'hex')
    return cryptoVerify(null, content, pub, sig)
  } catch (e) {
    LogManager.getInstance().warn('[ClawHubRegistry] 验签异常', e)
    return false
  }
}

/** 规范化 registry 基址；只接受无凭据的 HTTPS URL。 */
export function normalizeRegistryBaseUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    const u = new URL(value.trim())
    if (u.protocol !== 'https:' || u.username || u.password) return null
    u.hash = ''
    u.search = ''
    return u.toString().replace(/\/+$/, '')
  } catch {
    return null
  }
}

/**
 * 校验并归一化 registry 索引。
 *
 * `build-registry.mjs` 默认写相对 zipUrl，因此这里统一相对 index.json 解析成
 * HTTPS 绝对地址；未知字段忽略，但关键字段、重复 id、签名和下载协议必须合法。
 */
export function normalizeRegistryIndex(
  raw: unknown,
  registryBaseUrl: string,
): { success: true; index: ClawHubRegistryIndex } | { success: false; error: string; code: 'invalid_index' } {
  const base = normalizeRegistryBaseUrl(registryBaseUrl)
  if (!base) {
    return { success: false, code: 'invalid_index', error: 'registry 基址不是有效 HTTPS URL' }
  }

  let parsed: unknown = raw
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw)
    } catch {
      return { success: false, code: 'invalid_index', error: 'index.json 不是合法 JSON' }
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { success: false, code: 'invalid_index', error: 'index.json 根节点必须是对象' }
  }

  const obj = parsed as Record<string, unknown>
  if (!Array.isArray(obj.skills)) {
    return { success: false, code: 'invalid_index', error: 'index.json 缺少 skills 数组' }
  }
  if (obj.skills.length > MAX_REGISTRY_ENTRIES) {
    return {
      success: false,
      code: 'invalid_index',
      error: `index.json 条目超过上限 ${MAX_REGISTRY_ENTRIES}`,
    }
  }

  const ids = new Set<string>()
  const skills: ClawHubRegistryEntry[] = []
  for (const [index, value] of obj.skills.entries()) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { success: false, code: 'invalid_index', error: `skills[${index}] 必须是对象` }
    }
    const item = value as Record<string, unknown>
    const id = requiredText(item.id)
    const name = requiredText(item.name)
    const version = requiredText(item.version)
    if (!id || !name || !version) {
      return {
        success: false,
        code: 'invalid_index',
        error: `skills[${index}] 缺少 id/name/version`,
      }
    }
    // 【inc-193】id 会拼进安装临时文件名:拒绝安全模式之外的不安全形态,堵住路径遍历面
    if (!REGISTRY_ENTRY_ID_PATTERN.test(id)) {
      return {
        success: false,
        code: 'invalid_index',
        error: `技能 id 不安全: ${JSON.stringify(id)} —— 只允许字母/数字开头 + 字母/数字/._-, 长度 ≤64`,
      }
    }
    if (ids.has(id)) {
      return { success: false, code: 'invalid_index', error: `技能 id 重复: ${id}` }
    }
    ids.add(id)

    const signature = requiredText(item.signature)
    if (!signature || !/^[a-f0-9]{128}$/i.test(signature)) {
      return {
        success: false,
        code: 'invalid_index',
        error: `技能 ${id} 的签名必须是 128 位十六进制`,
      }
    }

    const zipUrl = resolveHttpsUrl(item.zipUrl, `${base}/index.json`)
    if (!zipUrl) {
      return {
        success: false,
        code: 'invalid_index',
        error: `技能 ${id} 的 zipUrl 不是 HTTPS 地址`,
      }
    }

    const tags = Array.isArray(item.tags)
      ? item.tags.map(t => String(t).trim()).filter(Boolean).slice(0, 100)
      : []
    // 【inc-85】撤销标志:只认真正的 true(畸形值按未撤销处理,不因此拒整份索引);
    // 原因/时间透传给 UI 与拒绝提示。未撤销的条目不带 revoked 键,保持索引形态干净。
    const revoked = item.revoked === true
    const revokedReason = optionalText(item.revokedReason)
    const revokedAt =
      typeof item.revokedAt === 'number' && Number.isFinite(item.revokedAt) ? item.revokedAt : undefined
    skills.push({
      id,
      name,
      version,
      signature,
      zipUrl,
      description: optionalText(item.description),
      author: optionalText(item.author),
      category: optionalText(item.category),
      tags,
      ...(optionalText(item.changelog) ? { changelog: optionalText(item.changelog) } : {}),
      ...(revoked
        ? { revoked: true, ...(revokedReason ? { revokedReason } : {}), ...(revokedAt !== undefined ? { revokedAt } : {}) }
        : {}),
    })
  }

  return {
    success: true,
    index: {
      registry: optionalText(obj.registry) || 'nw-clawhub',
      version: typeof obj.version === 'number' && Number.isFinite(obj.version) ? obj.version : 1,
      updatedAt: typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)
        ? obj.updatedAt
        : 0,
      skills,
    },
  }
}

function requiredText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function optionalText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function resolveHttpsUrl(value: unknown, baseUrl: string): string | null {
  const raw = requiredText(value)
  if (!raw) return null
  try {
    const u = new URL(raw, baseUrl)
    if (u.protocol !== 'https:' || u.username || u.password) return null
    return u.toString()
  } catch {
    return null
  }
}

function classifyFetchError(error: string): ClawHubRegistryErrorCode {
  if (/HTTPS/i.test(error)) return 'https_required'
  if (/超过 .*bytes/i.test(error)) return 'response_too_large'
  return 'network_error'
}
