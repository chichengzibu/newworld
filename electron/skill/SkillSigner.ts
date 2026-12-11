import { LogManager } from '../core/LogManager'
import { getHost } from '../platform/runtime'
import { EventBus } from '../runtime/bridge/EventBus'
import { readVersionedJson, writeVersionedJson } from '../core/persistedJson'
import { writeFileAtomic } from '../core/atomicWrite'
import { createHash, createHmac, randomBytes } from 'node:crypto'
import {safeStorage} from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export interface SkillSignature {
  skillName: string
  hash: string
  signature: string
  signedAt: number
  signer: string
}

interface KeyRecord {
  /** hex 编码的 256-bit HMAC 密钥 */
  key: string
  generatedAt: number
  algorithm: 'HMAC-SHA256'
}

const SIGNER_KEY_FILE = 'skill-signer-key.json'
const SIGNATURES_FILE = 'skill-signatures.json'
const SIGNATURES_SCHEMA_VERSION = 1
const MAX_SIGNATURES = 10_000

interface LoadedKey {
  key: string
  persistent: boolean
}

/**
 * 从 userData 加载或生成 HMAC 密钥。
 * - 启动时若文件不存在: randomBytes(32) 生成 256-bit 密钥 → safeStorage 加密 → 写盘
 * - safeStorage 不可用时 (Linux 无 keyring): base64 编码明文 + warn
 * - 文件存在但解密失败: 重新生成 (旧签名全部失效,慎用)
 */
function loadOrCreateKey(log: ReturnType<typeof LogManager.getInstance>): LoadedKey {
  const keyPath = join(getHost().getPath('userData'), SIGNER_KEY_FILE)
  // 1. 尝试读取已有 key
  try {
    if (existsSync(keyPath)) {
      const raw = readFileSync(keyPath, 'utf-8')
      const parsed = parseKeyRecord(raw)
      if (parsed) {
        return { key: parsed.key, persistent: true }
      }
    }
  } catch (e) {
    log.warn('[SkillSigner] 读取 key 文件失败,重新生成', e)
  }
  // 2. 生成新 key
  const newKey = randomBytes(32).toString('hex')
  const record: KeyRecord = { key: newKey, generatedAt: Date.now(), algorithm: 'HMAC-SHA256' }
  try {
    const plain = JSON.stringify(record)
    const encrypted = safeStorage.isEncryptionAvailable()
    const buf = encrypted
      ? safeStorage.encryptString(plain)
      : Buffer.from(plain, 'utf-8')
    if (!encrypted) {
      log.warn('[SkillSigner] safeStorage 不可用，HMAC key 将以 base64 明文持久化')
    }
    writeFileAtomic(keyPath, Buffer.from(buf).toString('base64'))
    log.info('[SkillSigner] 生成新 HMAC key 并持久化', { keyPath, encrypted })
    return { key: newKey, persistent: true }
  } catch (e) {
    log.error('[SkillSigner] key 持久化失败，拒绝产生不可跨重启验证的签名', e)
    return { key: newKey, persistent: false }
  }
}

function parseKeyRecord(raw: string): KeyRecord | undefined {
  const candidates: string[] = []
  if (safeStorage.isEncryptionAvailable()) {
    try {
      candidates.push(safeStorage.decryptString(Buffer.from(raw, 'base64')))
    } catch {
      // Old files may be plaintext or base64 plaintext when keyring was absent.
    }
  }
  candidates.push(Buffer.from(raw, 'base64').toString('utf-8'), raw)

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as KeyRecord
      if (
        parsed?.key
        && /^[a-f0-9]{64}$/.test(parsed.key)
        && parsed.algorithm === 'HMAC-SHA256'
      ) {
        return parsed
      }
    } catch {
      // Try the next storage representation.
    }
  }
  return undefined
}

/**
 * SkillSigner: 给技能签名 (W6 强化版)
 *
 * 历史: 之前硬编码 `newworld-local-stub-key-W6-do-not-use-in-prod` 在源码里,
 * 任何拿到包的人都能伪造任意 skill 签名。ClawHub 导入第三方 skill 时
 * 信任链等于崩塌。
 *
 * 现状 (v4.4.1): HMAC 密钥从 userData/skill-signer-key.json 加载,
 * safeStorage 加密 (Win Credential Manager / macOS Keychain / Linux libsecret)。
 * Linux 无 keyring 时降级 base64 + warn,但 key 仍每次启动随机生成。
 *
 * W7+ 计划: Ed25519 公私钥分离,私钥走 OS keychain,导入第三方 skill 时强制 verify。
 */
export class SkillSigner {
  private static instance: SkillSigner
  private log = LogManager.getInstance()
  private bus = EventBus.getInstance()
  private signatures: Map<string, SkillSignature> = new Map()
  private localKey: string
  private keyPersistent: boolean
  private storePath: string
  private writesBlocked = false

  private constructor() {
    const loadedKey = loadOrCreateKey(this.log)
    this.localKey = loadedKey.key
    this.keyPersistent = loadedKey.persistent
    this.storePath = join(getHost().getPath('userData'), SIGNATURES_FILE)
    this.loadSignatures()
  }

  public static getInstance(): SkillSigner {
    if (!SkillSigner.instance) SkillSigner.instance = new SkillSigner()
    return SkillSigner.instance
  }

  public static resetInstance(): void {
    SkillSigner.instance = new SkillSigner()
  }

  sign(skillName: string, content: string): SkillSignature {
    if (!this.keyPersistent) {
      throw new Error('技能签名密钥未能持久化，拒绝生成重启后无法验证的签名')
    }
    if (this.writesBlocked) {
      throw new Error('技能签名文件来自更高版本，当前版本拒绝覆盖')
    }
    const hash = createHash('sha256').update(content).digest('hex')
    const signature = createHmac('sha256', this.localKey).update(content).digest('hex')
    const sig: SkillSignature = {
      skillName,
      hash,
      signature,
      signedAt: Date.now(),
      signer: 'local-hmac',
    }
    const previous = this.signatures.get(skillName)
    this.signatures.set(skillName, sig)
    try {
      this.persistSignatures()
    } catch (e) {
      if (previous) this.signatures.set(skillName, previous)
      else this.signatures.delete(skillName)
      throw new Error(`技能签名无法持久化: ${String(e)}`)
    }
    void this.bus.publish('skill:signed', { skillName, hash: hash.slice(0, 16) })
    return sig
  }

  verify(skillName: string, content: string): boolean {
    const sig = this.signatures.get(skillName)
    if (!sig) return false
    const hash = createHash('sha256').update(content).digest('hex')
    if (hash !== sig.hash) return false
    const expected = createHmac('sha256', this.localKey).update(content).digest('hex')
    return signatureEquals(expected, sig.signature)
  }

  getSignature(skillName: string): SkillSignature | undefined {
    return this.signatures.get(skillName)
  }

  list(): SkillSignature[] {
    return [...this.signatures.values()]
  }

  private loadSignatures(): void {
    const read = readVersionedJson(this.storePath, SIGNATURES_SCHEMA_VERSION)
    if (read.kind === 'future-schema') {
      this.writesBlocked = true
      this.log.error('[SkillSigner] 签名文件来自更高 schema，禁止覆盖', {
        path: this.storePath,
        sourceSchemaVersion: read.sourceSchemaVersion,
        preservedPath: read.preservedPath,
      })
      return
    }
    if (read.kind === 'corrupt') {
      this.log.warn('[SkillSigner] 签名文件损坏，已保留诊断副本并按空记录启动', {
        path: this.storePath,
        preservedPath: read.preservedPath,
        error: read.error,
      })
      return
    }

    const records = read.value?.signatures
    if (!Array.isArray(records)) return
    for (const record of records.slice(0, MAX_SIGNATURES)) {
      if (!isSkillSignature(record)) continue
      this.signatures.set(record.skillName, record)
    }
  }

  private persistSignatures(): void {
    if (this.writesBlocked) {
      throw new Error('signatures file is protected by a newer schema')
    }
    writeVersionedJson(this.storePath, SIGNATURES_SCHEMA_VERSION, {
      signatures: this.list(),
    })
  }
}

function isSkillSignature(value: unknown): value is SkillSignature {
  if (!value || typeof value !== 'object') return false
  const record = value as Partial<SkillSignature>
  return typeof record.skillName === 'string'
    && record.skillName.trim().length > 0
    && typeof record.hash === 'string'
    && /^[a-f0-9]{64}$/.test(record.hash)
    && typeof record.signature === 'string'
    && /^[a-f0-9]{64}$/.test(record.signature)
    && typeof record.signedAt === 'number'
    && Number.isFinite(record.signedAt)
    && record.signedAt > 0
    && typeof record.signer === 'string'
    && record.signer.length > 0
}

function signatureEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}
