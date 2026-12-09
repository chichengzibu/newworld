/**
 * New World - 本地备份 / 恢复（无服务器方案的落点）
 *
 * 【为什么存在】
 * 用户没有服务器，账号云同步不成立。换机 / 重装 / 配置改坏时仍需要一条退路：
 * 把「配置 + 权限 + 聊天设置 + 模型配置 + 技能」打成一个本地 zip，随时恢复。
 *
 * 【红线】
 * 1. 不含会话历史 —— 备份的是配置与技能，不是聊天记录；恢复不会覆盖对话。
 * 2. API Key 默认脱敏（__NW_REDACTED__），导入时不覆盖本机现有密钥。
 * 3. 恢复前先做一份保护性备份；只写当前状态，不删任何历史备份（沙箱 safe-delete）。
 * 4. 技能是合并而非替换：备份里没有的技能不会被删掉。
 * 5. zip 条目路径逐个校验，拒绝 .. / 绝对路径，防 zip-slip。
 * 6. manifest 格式/版本不符就整体拒绝，不写半个字。
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import JSZip from 'jszip'
import { getHost } from '../platform/runtime'
import { LogManager } from './LogManager'
import { ConfigStore, CONFIG_SCHEMA_VERSION } from './ConfigStore'
import { PermissionConfig, PERMISSION_SCHEMA_VERSION } from '../permissions/PermissionConfig'
import { ChatConfig, CHAT_SCHEMA_VERSION } from '../chat/ChatConfig'
import { LlmConfigStore, BACKUP_REDACTED_KEY } from '../llm/LlmConfigStore'
import { SkillManager } from '../skill/SkillManager'
import { SkillLoader } from '../skill/SkillLoader'
import { writeFileAtomic } from './atomicWrite'
import { SECURE_STORE_SCHEMA_VERSION } from './secureJsonStore'
import { isPlainRecord } from './persistedJson'
import { readZipDeclaredSizes } from './zipDirectory'

const FORMAT = 'nw-local-backup'
const VERSION = 2
const MIN_SUPPORTED_VERSION = 1
const SKILLS_PREFIX = 'skills/'
const INCLUDES = ['config', 'permissions', 'chatSettings', 'llmConfig', 'skills'] as const
const CURRENT_SCHEMA_VERSIONS = {
  config: CONFIG_SCHEMA_VERSION,
  permissions: PERMISSION_SCHEMA_VERSION,
  chatSettings: CHAT_SCHEMA_VERSION,
  llmConfig: SECURE_STORE_SCHEMA_VERSION,
} as const
const MIB = 1024 * 1024

export const DEFAULT_BACKUP_LIMITS = {
  maxArchiveBytes: 256 * MIB,
  maxEntries: 10_000,
  maxEntryBytes: 64 * MIB,
  maxTotalUncompressedBytes: 512 * MIB,
} as const

export interface BackupEntryBudget {
  name: string
  dir: boolean
  uncompressedSize: number | null
}

export function assertBackupArchiveBudget(
  archiveBytes: number,
  entries: BackupEntryBudget[],
  limits: typeof DEFAULT_BACKUP_LIMITS = DEFAULT_BACKUP_LIMITS,
): void {
  if (!Number.isSafeInteger(archiveBytes) || archiveBytes < 0) {
    throw new Error('备份文件大小非法')
  }
  if (archiveBytes > limits.maxArchiveBytes) {
    throw new Error(`备份文件超过上限：${archiveBytes} bytes > ${limits.maxArchiveBytes} bytes`)
  }
  if (entries.length > limits.maxEntries) {
    throw new Error(`备份条目过多：${entries.length} > ${limits.maxEntries}`)
  }

  let total = 0
  for (const entry of entries) {
    if (entry.dir) continue
    if (
      entry.uncompressedSize === null ||
      !Number.isSafeInteger(entry.uncompressedSize) ||
      entry.uncompressedSize < 0
    ) {
      throw new Error(`备份条目无法确认解压大小：${entry.name}`)
    }
    if (entry.uncompressedSize > limits.maxEntryBytes) {
      throw new Error(
        `备份条目超过上限：${entry.name} ${entry.uncompressedSize} bytes > ${limits.maxEntryBytes} bytes`,
      )
    }
    total += entry.uncompressedSize
    if (total > limits.maxTotalUncompressedBytes) {
      throw new Error(
        `备份解压总量超过上限：${total} bytes > ${limits.maxTotalUncompressedBytes} bytes`,
      )
    }
  }
}

export interface BackupManifest {
  format: typeof FORMAT
  version: number
  createdAt: number
  appVersion: string
  includes: string[]
  apiKeysIncluded: boolean
  skillCount: number
  schemaVersions?: Record<string, number>
}

export interface BackupCreateOptions {
  /** 默认 false：API Key 写成占位符，不在备份文件里留明文 */
  includeApiKeys?: boolean
}

export interface BackupInfo {
  fileName: string
  filePath: string
  createdAt: number
  size: number
  appVersion: string
  apiKeysIncluded: boolean
  version: number
}

export interface BackupCreated {
  filePath: string
  size: number
  manifest: BackupManifest
}

export interface BackupRestoreResult {
  manifest: BackupManifest
  /** 恢复前自动生成的保护性备份 —— 出问题可以从这里退回去 */
  safetyBackupPath: string
  restored: string[]
  redactedKeys: number
  skillCount: number
}

interface SkillFile {
  zipPath: string
  absPath: string
}

interface SkillRestoreEntry {
  name: string
  target: string
  data: Buffer
  previous: Buffer | null
}

export class BackupManager {
  private static instance: BackupManager
  private log = LogManager.getInstance()

  public static getInstance(): BackupManager {
    if (!BackupManager.instance) BackupManager.instance = new BackupManager()
    return BackupManager.instance
  }

  /** 备份固定落在 userData/backups；不删历史，用户自己清理 */
  private backupDir(): string {
    return path.join(getHost().getPath('userData'), 'backups')
  }

  private timestamp(fileNameSeed: number): string {
    const d = new Date(fileNameSeed)
    const p = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  }

  /** 递归收集技能目录，zip 路径一律用正斜杠 */
  private collectSkillFiles(root: string, rel = ''): SkillFile[] {
    const out: SkillFile[] = []
    const dir = rel ? path.join(root, rel) : root
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return out
    }
    for (const e of entries) {
      const childRel = rel ? `${rel}/${e.name}` : e.name
      const abs = path.join(root, childRel)
      if (e.isDirectory()) out.push(...this.collectSkillFiles(root, childRel))
      else if (e.isFile()) out.push({ zipPath: `${SKILLS_PREFIX}${childRel}`, absPath: abs })
    }
    return out
  }

  /** zip-slip 防线：条目名必须是干净的相对路径 */
  private isSafeEntry(name: string): boolean {
    if (!name || name.startsWith('/') || /^[a-zA-Z]:/.test(name) || path.isAbsolute(name)) return false
    return name.split(/[\\/]/).every(seg => seg !== '' && seg !== '.' && seg !== '..')
  }

  private manifestOf(manifest: BackupManifest, skillCount: number): BackupManifest {
    return { ...manifest, skillCount }
  }

  private budgetEntries(zip: JSZip, sizes: Map<string, number | null>): BackupEntryBudget[] {
    return Object.entries(zip.files).map(([name, entry]) => {
      if (entry.dir) return { name, dir: true, uncompressedSize: 0 }
      // 声明的未解压大小直接解析 ZIP 中央目录(zipDirectory),不再读取
      // JSZip 私有 _data 字段;确认不了(缺条目 / null)即给 null,
      // 由 assertBackupArchiveBudget 整包拒绝,而不是信任无界流。
      return { name, dir: false, uncompressedSize: sizes.get(name) ?? null }
    })
  }

  private normalizeManifest(raw: unknown): BackupManifest {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('备份 manifest 格式错误')
    }
    const manifest = raw as Partial<BackupManifest>
    if (manifest.format !== FORMAT) {
      throw new Error(`备份格式不兼容（format=${String(manifest.format)}）`)
    }
    if (
      typeof manifest.version !== 'number' ||
      !Number.isInteger(manifest.version) ||
      manifest.version < MIN_SUPPORTED_VERSION ||
      manifest.version > VERSION
    ) {
      throw new Error(`备份版本不兼容（version=${String(manifest.version)}）`)
    }
    if (typeof manifest.createdAt !== 'number' || !Number.isFinite(manifest.createdAt)) {
      throw new Error('备份 manifest.createdAt 非法')
    }
    let schemaVersions: Record<string, number> | undefined
    if (manifest.schemaVersions !== undefined) {
      if (!isPlainRecord(manifest.schemaVersions)) {
        throw new Error('备份 manifest.schemaVersions 必须是 JSON 对象')
      }
      schemaVersions = { ...manifest.schemaVersions } as Record<string, number>
    }

    return {
      format: FORMAT,
      version: manifest.version,
      createdAt: manifest.createdAt,
      appVersion: typeof manifest.appVersion === 'string' ? manifest.appVersion : 'unknown',
      includes: Array.isArray(manifest.includes)
        ? manifest.includes.filter((item): item is string => typeof item === 'string')
        : [],
      apiKeysIncluded: manifest.apiKeysIncluded === true,
      skillCount: typeof manifest.skillCount === 'number' && manifest.skillCount >= 0
        ? manifest.skillCount
        : 0,
      schemaVersions,
    }
  }

  private assertSupportedManifestSchemas(manifest: BackupManifest): void {
    const versions = manifest.schemaVersions
    if (!versions) return
    for (const [key, current] of Object.entries(CURRENT_SCHEMA_VERSIONS)) {
      const source = versions[key]
      if (source === undefined) continue
      if (typeof source !== 'number' || !Number.isInteger(source) || source < 1) {
        throw new Error(`备份中的 ${key} schemaVersion 非法：${String(source)}`)
      }
      if (source > current) {
        throw new Error(`备份中的 ${key} schemaVersion=${source} 高于当前支持的 ${current}`)
      }
    }
  }

  private assertSupportedDocumentSchema(value: unknown, current: number, label: string): void {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return
    const source = (value as Record<string, unknown>).schemaVersion
    if (source === undefined) return
    if (typeof source !== 'number' || !Number.isInteger(source) || source < 1) {
      throw new Error(`备份中的 ${label} schemaVersion 非法：${String(source)}`)
    }
    if (source > current) {
      throw new Error(`备份中的 ${label} schemaVersion=${source} 高于当前支持的 ${current}`)
    }
  }

  private async buildZip(options: BackupCreateOptions): Promise<{ buffer: Buffer; manifest: BackupManifest }> {
    const includeApiKeys = options.includeApiKeys === true
    const skillFiles = this.collectSkillFiles(SkillManager.getSkillsDir())
    const skillIds = new Set(skillFiles.map(f => f.zipPath.split('/')[1]).filter(Boolean))

    const manifest: BackupManifest = this.manifestOf({
      format: FORMAT,
      version: VERSION,
      createdAt: Date.now(),
      appVersion: getHost().getVersion(),
      includes: [...INCLUDES],
      apiKeysIncluded: includeApiKeys,
      skillCount: skillIds.size,
      schemaVersions: { ...CURRENT_SCHEMA_VERSIONS },
    }, skillIds.size)

    const llmConfigs = LlmConfigStore.getInstance().list().map(c => ({
      ...c,
      apiKey: includeApiKeys ? c.apiKey : (c.apiKey ? BACKUP_REDACTED_KEY : ''),
    }))

    const zip = new JSZip()
    zip.file('manifest.json', JSON.stringify(manifest, null, 2))
    zip.file('config.json', JSON.stringify(ConfigStore.getInstance().getAll(), null, 2))
    zip.file('permissions.json', JSON.stringify(PermissionConfig.getInstance().exportSnapshot(), null, 2))
    zip.file('chat-settings.json', JSON.stringify(ChatConfig.getInstance().exportSnapshot(), null, 2))
    zip.file('llm-config.json', JSON.stringify(llmConfigs, null, 2))
    for (const f of skillFiles) zip.file(f.zipPath, fs.readFileSync(f.absPath))

    const buffer = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    })
    return { buffer, manifest }
  }

  /** 创建本地备份（默认不含明文 API Key） */
  async create(options: BackupCreateOptions = {}): Promise<BackupCreated> {
    const { buffer, manifest } = await this.buildZip(options)
    const dir = this.backupDir()
    fs.mkdirSync(dir, { recursive: true })
    // 同一秒内连按两次「创建备份」不能互相覆盖 —— 历史备份一律保留
    const stamp = this.timestamp(manifest.createdAt)
    let filePath = path.join(dir, `nw-backup-${stamp}.zip`)
    let seq = 2
    while (fs.existsSync(filePath)) {
      filePath = path.join(dir, `nw-backup-${stamp}-${seq}.zip`)
      seq++
    }
    writeFileAtomic(filePath, buffer)
    this.log.info(`[BackupManager] 备份已创建 ${filePath} (${buffer.length} bytes, skills=${manifest.skillCount})`)
    return { filePath, size: buffer.length, manifest }
  }

  /** 导出到用户指定路径（弹窗由 IPC 层负责） */
  async exportToFile(targetPath: string, options: BackupCreateOptions = {}): Promise<BackupCreated> {
    if (typeof targetPath !== 'string' || !targetPath.trim()) throw new Error('导出路径不能为空')
    const created = await this.create(options)
    fs.mkdirSync(path.dirname(targetPath), { recursive: true })
    writeFileAtomic(targetPath, fs.readFileSync(created.filePath))
    return { ...created, filePath: targetPath, size: fs.statSync(targetPath).size }
  }

  /** 只导出技能（给技能页用） */
  async exportSkills(targetPath: string): Promise<{ filePath: string; size: number; skillCount: number }> {
    if (typeof targetPath !== 'string' || !targetPath.trim()) throw new Error('导出路径不能为空')
    const skillFiles = this.collectSkillFiles(SkillManager.getSkillsDir())
    const skillIds = new Set(skillFiles.map(f => f.zipPath.split('/')[1]).filter(Boolean))
    const zip = new JSZip()
    zip.file('manifest.json', JSON.stringify({
      format: FORMAT,
      version: VERSION,
      createdAt: Date.now(),
      appVersion: getHost().getVersion(),
      includes: ['skills'],
      apiKeysIncluded: false,
      skillCount: skillIds.size,
      schemaVersions: { skills: VERSION },
    } satisfies BackupManifest, null, 2))
    for (const f of skillFiles) zip.file(f.zipPath, fs.readFileSync(f.absPath))
    const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
    fs.mkdirSync(path.dirname(targetPath), { recursive: true })
    writeFileAtomic(targetPath, buffer)
    return { filePath: targetPath, size: buffer.length, skillCount: skillIds.size }
  }

  /** 列出本地备份；损坏文件跳过但不删除，也不谎报 */
  async list(): Promise<BackupInfo[]> {
    const dir = this.backupDir()
    if (!fs.existsSync(dir)) return []
    const out: BackupInfo[] = []
    for (const fileName of fs.readdirSync(dir).filter(f => /^nw-backup-.*\.zip$/i.test(f))) {
      const filePath = path.join(dir, fileName)
      try {
        const archiveBytes = fs.statSync(filePath).size
        assertBackupArchiveBudget(archiveBytes, [])
        const buf = fs.readFileSync(filePath)
        const zip = await JSZip.loadAsync(buf)
        assertBackupArchiveBudget(archiveBytes, this.budgetEntries(zip, readZipDeclaredSizes(buf)))
        const mf = zip.file('manifest.json')
        if (!mf) continue
        const manifest = JSON.parse(await mf.async('string'))
        const normalized = this.normalizeManifest(manifest)
        out.push({
          fileName,
          filePath,
          createdAt: normalized.createdAt,
          size: fs.statSync(filePath).size,
          appVersion: normalized.appVersion,
          apiKeysIncluded: normalized.apiKeysIncluded === true,
          version: normalized.version,
        })
      } catch {
        // 坏包不进列表；不删 —— 沙箱 safe-delete 限制，也避免用户数据丢失
      }
    }
    return out.sort((a, b) => b.createdAt - a.createdAt)
  }

  /** 从备份恢复。任何校验失败都在写入之前抛出，绝不写半个状态。 */
  async restore(filePath: string): Promise<BackupRestoreResult> {
    if (typeof filePath !== 'string' || !filePath.trim()) throw new Error('备份路径不能为空')
    const archiveBytes = fs.statSync(filePath).size
    assertBackupArchiveBudget(archiveBytes, [])
    const buf = fs.readFileSync(filePath)
    const zip = await JSZip.loadAsync(buf)
    assertBackupArchiveBudget(archiveBytes, this.budgetEntries(zip, readZipDeclaredSizes(buf)))

    // ① 全量路径校验（zip-slip）必须先于任何写入。
    //    JSZip 会为 "skills/demo/x" 隐式生成目录条目 "skills/"，先去掉尾斜杠再判。
    for (const name of Object.keys(zip.files)) {
      const normalized = zip.files[name].dir ? name.replace(/\/+$/, '') : name
      if (!this.isSafeEntry(normalized)) throw new Error(`备份包含不安全路径，已拒绝：${name}`)
    }

    // ② manifest 校验
    const mf = zip.file('manifest.json')
    if (!mf) throw new Error('备份缺少 manifest.json，无法确认格式')
    let rawManifest: unknown
    try {
      rawManifest = JSON.parse(await mf.async('string'))
    } catch {
      throw new Error('备份 manifest.json 不是合法 JSON')
    }
    const manifest = this.normalizeManifest(rawManifest)
    this.assertSupportedManifestSchemas(manifest)

    const readJson = async (name: string): Promise<unknown> => {
      const f = zip.file(name)
      if (!f) return undefined
      try {
        return JSON.parse(await f.async('string'))
      } catch {
        throw new Error(`备份 ${name} 不是合法 JSON`)
      }
    }

    // ③ 先把待恢复内容全部解析出来，解析失败同样不写入
    const configData = await readJson('config.json')
    const permissionsData = await readJson('permissions.json')
    const chatData = await readJson('chat-settings.json')
    const llmData = await readJson('llm-config.json')
    const skillEntries = Object.keys(zip.files).filter(n => n.startsWith(SKILLS_PREFIX) && !zip.files[n].dir)

    this.assertSupportedDocumentSchema(configData, CURRENT_SCHEMA_VERSIONS.config, 'config.json')
    this.assertSupportedDocumentSchema(permissionsData, CURRENT_SCHEMA_VERSIONS.permissions, 'permissions.json')
    this.assertSupportedDocumentSchema(chatData, CURRENT_SCHEMA_VERSIONS.chatSettings, 'chat-settings.json')

    const configCandidate = configData === undefined
      ? undefined
      : ConfigStore.getInstance().normalizeSnapshot(configData)
    const permissionsCandidate = permissionsData === undefined
      ? undefined
      : PermissionConfig.getInstance().normalizeSnapshot(permissionsData)
    const chatCandidate = chatData === undefined
      ? undefined
      : ChatConfig.getInstance().normalizeSnapshot(chatData)
    const llmCandidate = llmData === undefined
      ? undefined
      : LlmConfigStore.getInstance().normalizeImport(llmData)

    const skillsDir = path.resolve(SkillManager.getSkillsDir())
    const skillRestoreEntries: SkillRestoreEntry[] = []
    for (const name of skillEntries) {
      const rel = name.slice(SKILLS_PREFIX.length)
      if (!this.isSafeEntry(rel)) throw new Error(`备份技能路径不安全，已拒绝：${name}`)
      const target = path.resolve(skillsDir, rel)
      const relativeTarget = path.relative(skillsDir, target)
      if (
        !relativeTarget ||
        relativeTarget.startsWith('..') ||
        path.isAbsolute(relativeTarget)
      ) {
        throw new Error(`备份技能路径越界，已拒绝：${name}`)
      }
      this.assertNoSymlinkParents(skillsDir, target)
      skillRestoreEntries.push({
        name,
        target,
        data: await zip.files[name].async('nodebuffer'),
        previous: fs.existsSync(target) ? fs.readFileSync(target) : null,
      })
    }

    // ④ 保护性备份（不是可选项 —— 恢复覆盖前必须有退路）
    const safety = await this.create({ includeApiKeys: false })

    const before = {
      config: ConfigStore.getInstance().getAll(),
      permissions: PermissionConfig.getInstance().exportSnapshot(),
      chat: ChatConfig.getInstance().exportSnapshot(),
      llm: LlmConfigStore.getInstance().snapshot(),
    }

    // ⑤ 逐项写回；任何一项失败都回滚已经执行的内存与磁盘改动。
    const restored: string[] = []
    const touchedSkills: SkillRestoreEntry[] = []
    const touchedStores: Array<'config' | 'permissions' | 'chatSettings' | 'llmConfig'> = []
    let redactedKeys = 0
    try {
      if (configCandidate !== undefined) {
        touchedStores.push('config')
        ConfigStore.getInstance().importAll(configCandidate)
        restored.push('config')
      }
      if (permissionsCandidate !== undefined) {
        touchedStores.push('permissions')
        PermissionConfig.getInstance().importSnapshot(permissionsCandidate)
        restored.push('permissions')
      }
      if (chatCandidate !== undefined) {
        touchedStores.push('chatSettings')
        ChatConfig.getInstance().importSnapshot(chatCandidate)
        restored.push('chatSettings')
      }
      if (llmCandidate !== undefined) {
        touchedStores.push('llmConfig')
        const r = LlmConfigStore.getInstance().importAll(llmCandidate, true)
        redactedKeys = r.redacted
        restored.push('llmConfig')
      }

      // ⑥ 技能合并写入：备份里没有的技能不动
      for (const entry of skillRestoreEntries) {
        touchedSkills.push(entry)
        fs.mkdirSync(path.dirname(entry.target), { recursive: true })
        writeFileAtomic(entry.target, entry.data)
      }
      if (skillRestoreEntries.length > 0) {
        SkillLoader.getInstance().reloadSkills()
        restored.push('skills')
      }
    } catch (error) {
      const rollbackErrors: string[] = []
      for (const entry of touchedSkills.reverse()) {
        try {
          if (entry.previous === null) {
            fs.rmSync(entry.target, { force: true })
            this.removeEmptyParents(path.dirname(entry.target), skillsDir)
          } else {
            writeFileAtomic(entry.target, entry.previous)
          }
        } catch (rollbackError) {
          rollbackErrors.push(`${entry.name}: ${String(rollbackError)}`)
        }
      }

      for (const storeName of touchedStores.reverse()) {
        try {
          if (storeName === 'config') ConfigStore.getInstance().importAll(before.config)
          if (storeName === 'permissions') PermissionConfig.getInstance().importSnapshot(before.permissions)
          if (storeName === 'chatSettings') ChatConfig.getInstance().importSnapshot(before.chat)
          if (storeName === 'llmConfig') LlmConfigStore.getInstance().restoreSnapshot(before.llm)
        } catch (rollbackError) {
          rollbackErrors.push(`${storeName}: ${String(rollbackError)}`)
        }
      }

      if (touchedSkills.length > 0) {
        try {
          SkillLoader.getInstance().reloadSkills()
        } catch (reloadError) {
          rollbackErrors.push(`skills reload: ${String(reloadError)}`)
        }
      }

      const rollbackNote = rollbackErrors.length > 0
        ? `；回滚异常：${rollbackErrors.join(' | ')}`
        : '；已回滚本次改动'
      throw new Error(
        `备份恢复失败${rollbackNote}。保护性备份：${safety.filePath}。原因：${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }

    this.log.info(`[BackupManager] 恢复完成：${restored.join(', ')}；保护性备份 ${safety.filePath}`)
    return {
      manifest,
      safetyBackupPath: safety.filePath,
      restored,
      redactedKeys,
      skillCount: new Set(skillEntries.map(n => n.split('/')[1]).filter(Boolean)).size,
    }
  }

  private removeEmptyParents(dir: string, root: string): void {
    let current = path.resolve(dir)
    while (current !== root && current.startsWith(`${root}${path.sep}`)) {
      try {
        if (fs.readdirSync(current).length > 0) return
        fs.rmdirSync(current)
        current = path.dirname(current)
      } catch {
        return
      }
    }
  }

  private assertNoSymlinkParents(root: string, target: string): void {
    const parts = path.relative(root, target).split(path.sep).filter(Boolean)
    let current = root
    for (const part of parts) {
      current = path.join(current, part)
      try {
        if (fs.lstatSync(current).isSymbolicLink()) {
          throw new Error(`备份技能目标包含符号链接，已拒绝：${current}`)
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        throw error
      }
    }
  }
}
