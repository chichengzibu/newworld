import { LogManager } from '../core/LogManager'
import { EventBus } from '../runtime/bridge/EventBus'
import { getHost } from '../platform/runtime'
import { readVersionedJson, writeVersionedJson } from '../core/persistedJson'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

export interface SkillVersionInfo {
  skillName: string
  version: string
  hash: string
  createdAt: number
  changelog?: string
}

const VERSIONS_FILE = 'skill-versions.json'
const VERSIONS_SCHEMA_VERSION = 1
const MAX_HISTORY_PER_SKILL = 200

/**
 * SkillVersioning: 持久化技能版本号与内容 hash。
 * 它是版本索引，不是文件回滚实现；实际 SKILL.md 快照和恢复由 SkillEvolver 负责。
 */
export class SkillVersioning {
  private static instance: SkillVersioning
  private log = LogManager.getInstance()
  private bus = EventBus.getInstance()
  private versions: Map<string, SkillVersionInfo[]> = new Map()
  private storePath: string
  private writesBlocked = false

  private constructor() {
    this.storePath = join(getHost().getPath('userData'), VERSIONS_FILE)
    this.loadVersions()
  }

  public static getInstance(): SkillVersioning {
    if (!SkillVersioning.instance) SkillVersioning.instance = new SkillVersioning()
    return SkillVersioning.instance
  }

  public static resetInstance(): void {
    SkillVersioning.instance = new SkillVersioning()
  }

  record(skillName: string, content: string, version?: string, changelog?: string): SkillVersionInfo {
    if (this.writesBlocked) {
      throw new Error('技能版本文件来自更高版本，当前版本拒绝覆盖')
    }
    const existing = this.versions.get(skillName) ?? []
    const hash = createHash('sha256').update(content).digest('hex').slice(0, 16)
    const nextVersion = version ?? this.bumpVersion(existing)
    const info: SkillVersionInfo = { skillName, version: nextVersion, hash, createdAt: Date.now(), changelog }
    const next = [...existing, info].slice(-MAX_HISTORY_PER_SKILL)
    this.versions.set(skillName, next)
    try {
      this.persistVersions()
    } catch (e) {
      if (existing.length > 0) this.versions.set(skillName, existing)
      else this.versions.delete(skillName)
      throw new Error(`技能版本无法持久化: ${String(e)}`)
    }
    this.log.info(`SkillVersioning: ${skillName} ${nextVersion} (${hash})`)
    void this.bus.publish('skill:versioned', { skillName, version: nextVersion, hash })
    return info
  }

  history(skillName: string): SkillVersionInfo[] {
    return [...(this.versions.get(skillName) ?? [])]
  }

  latest(skillName: string): SkillVersionInfo | undefined {
    const h = this.versions.get(skillName)
    return h?.[h.length - 1]
  }

  private bumpVersion(existing: SkillVersionInfo[]): string {
    if (existing.length === 0) return '1.0.0'
    const latest = existing[existing.length - 1].version
    const m = latest.match(/^(\d+)\.(\d+)\.(\d+)$/)
    if (!m) return '1.0.0'
    return `${m[1]}.${m[2]}.${parseInt(m[3]) + 1}`
  }

  private loadVersions(): void {
    const read = readVersionedJson(this.storePath, VERSIONS_SCHEMA_VERSION)
    if (read.kind === 'future-schema') {
      this.writesBlocked = true
      this.log.error('[SkillVersioning] 版本文件来自更高 schema，禁止覆盖', {
        path: this.storePath,
        sourceSchemaVersion: read.sourceSchemaVersion,
        preservedPath: read.preservedPath,
      })
      return
    }
    if (read.kind === 'corrupt') {
      this.log.warn('[SkillVersioning] 版本文件损坏，已保留诊断副本并按空记录启动', {
        path: this.storePath,
        preservedPath: read.preservedPath,
        error: read.error,
      })
      return
    }

    const record = read.value?.versions
    if (!record || typeof record !== 'object' || Array.isArray(record)) return
    for (const [skillName, entries] of Object.entries(record)) {
      if (!skillName.trim() || !Array.isArray(entries)) continue
      const valid = entries.filter(isSkillVersionInfo).slice(-MAX_HISTORY_PER_SKILL)
      if (valid.length > 0) this.versions.set(skillName, valid)
    }
  }

  private persistVersions(): void {
    if (this.writesBlocked) {
      throw new Error('versions file is protected by a newer schema')
    }
    writeVersionedJson(this.storePath, VERSIONS_SCHEMA_VERSION, {
      versions: Object.fromEntries(this.versions),
    })
  }
}

function isSkillVersionInfo(value: unknown): value is SkillVersionInfo {
  if (!value || typeof value !== 'object') return false
  const record = value as Partial<SkillVersionInfo>
  return typeof record.skillName === 'string'
    && record.skillName.trim().length > 0
    && typeof record.version === 'string'
    && /^\d+\.\d+\.\d+$/.test(record.version)
    && typeof record.hash === 'string'
    && /^[a-f0-9]{16}$/.test(record.hash)
    && typeof record.createdAt === 'number'
    && Number.isFinite(record.createdAt)
    && record.createdAt > 0
    && (record.changelog === undefined || typeof record.changelog === 'string')
}
