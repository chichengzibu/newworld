// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import JSZip from 'jszip'
import { TEST_USER_DATA } from './test-host'
import { ConfigStore } from '../../electron/core/ConfigStore'
import { PermissionConfig } from '../../electron/permissions/PermissionConfig'
import { ChatConfig } from '../../electron/chat/ChatConfig'
import {
  assertBackupArchiveBudget,
  BackupManager,
  DEFAULT_BACKUP_LIMITS,
} from '../../electron/core/BackupManager'

function resetSingletons(): void {
  ;(ConfigStore as unknown as { instance: ConfigStore | null }).instance = null
  ;(PermissionConfig as unknown as { instance: PermissionConfig | null }).instance = null
  ;(ChatConfig as unknown as { instance: ChatConfig | null }).instance = null
  ;(BackupManager as unknown as { instance: BackupManager | null }).instance = null
}

function writeJson(name: string, value: unknown): string {
  const filePath = path.join(TEST_USER_DATA, name)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf-8')
  return filePath
}

describe('数据 schema 与备份恢复 P0', () => {
  beforeEach(() => {
    resetSingletons()
    fs.rmSync(TEST_USER_DATA, { recursive: true, force: true })
    fs.mkdirSync(TEST_USER_DATA, { recursive: true })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    resetSingletons()
  })

  // 【inc-450 隔离卫生】TEST_USER_DATA 按 pid 命名、跨进程/跨运行存活; 本文件写出的
  // permissions.json(含 activeSetId=preset_permissive 的用例)若残留, 下一个拿到复用
  // pid 的进程在文件级 beforeAll(先于每用例清目录)里会读到污染权限基线。收工自清,
  // 后续文件的 setup beforeEach 会按需重建目录。
  afterAll(() => {
    resetSingletons()
    fs.rmSync(TEST_USER_DATA, { recursive: true, force: true })
  })

  it('旧 config 深度补齐默认值、保留未知字段并留下迁移前快照', () => {
    writeJson('config.json', {
      app: { theme: 'light', customFlag: true },
      futureSection: { keep: 'yes' },
      version: '4.4.0',
    })

    const store = ConfigStore.getInstance()
    expect(store.get('app.theme')).toBe('light')
    expect(store.get('app.customFlag')).toBe(true)
    expect(store.get('futureSection.keep')).toBe('yes')
    expect(store.get('window.width')).toBe(1280)
    expect(store.getAll().schemaVersion).toBe(2)
    expect(store.getPersistenceHealth()?.status).toBe('migrated')

    const persisted = JSON.parse(fs.readFileSync(path.join(TEST_USER_DATA, 'config.json'), 'utf-8'))
    expect(persisted.schemaVersion).toBe(2)
    expect(fs.readdirSync(TEST_USER_DATA).some(name => name.includes('pre-migration'))).toBe(true)
  })

  it('损坏 config 被隔离，默认配置可继续写入', () => {
    const configPath = path.join(TEST_USER_DATA, 'config.json')
    fs.writeFileSync(configPath, '{"app":', 'utf-8')

    const store = ConfigStore.getInstance()
    // inc-435: 默认主题契约随 ConfigStore 默认值改 light
    expect(store.get('app.theme')).toBe('light')
    expect(store.getPersistenceHealth()?.status).toBe('recovered')
    expect(fs.readdirSync(TEST_USER_DATA).some(name => name.includes('corrupt'))).toBe(true)

    store.set('app.theme', 'light')
    expect(JSON.parse(fs.readFileSync(configPath, 'utf-8')).app.theme).toBe('light')
  })

  it('未来版本 config 只读保护，当前版本不覆盖原文件', () => {
    const configPath = writeJson('config.json', {
      schemaVersion: 99,
      app: { theme: 'light' },
      futureOnly: true,
    })
    const original = fs.readFileSync(configPath)

    const store = ConfigStore.getInstance()
    expect(store.getPersistenceHealth()?.status).toBe('protected')
    expect(() => store.set('app.theme', 'dark')).toThrow('更高版本')
    expect(fs.readFileSync(configPath)).toEqual(original)
    expect(fs.readdirSync(TEST_USER_DATA).some(name => name.includes('future-v99'))).toBe(true)
  })

  it('配置读写删统一拒绝原型链键', () => {
    const store = ConfigStore.getInstance()

    expect(() => store.get('__proto__.polluted')).toThrow('配置键非法')
    expect(() => store.set('constructor.name', 'pwned')).toThrow('配置键非法')
    expect(() => store.delete('prototype.value')).toThrow('配置键非法')
  })

  it('备份预算拒绝超大文件、条目数和解压总量', () => {
    expect(() => assertBackupArchiveBudget(
      DEFAULT_BACKUP_LIMITS.maxArchiveBytes + 1,
      [],
    )).toThrow('备份文件超过上限')

    expect(() => assertBackupArchiveBudget(
      1,
      Array.from(
        { length: DEFAULT_BACKUP_LIMITS.maxEntries + 1 },
        (_, index) => ({ name: `f-${index}`, dir: false, uncompressedSize: 0 }),
      ),
    )).toThrow('备份条目过多')

    expect(() => assertBackupArchiveBudget(
      1,
      [{ name: 'huge.bin', dir: false, uncompressedSize: DEFAULT_BACKUP_LIMITS.maxEntryBytes + 1 }],
    )).toThrow('备份条目超过上限')

    expect(() => assertBackupArchiveBudget(
      1,
      Array.from(
        { length: 9 },
        (_, index) => ({
          name: `total-${index}.bin`,
          dir: false,
          uncompressedSize: DEFAULT_BACKUP_LIMITS.maxEntryBytes,
        }),
      ),
    )).toThrow('备份解压总量超过上限')

    expect(() => assertBackupArchiveBudget(
      1,
      [{ name: 'unknown.bin', dir: false, uncompressedSize: null }],
    )).toThrow('无法确认解压大小')
  })

  it('旧 permissions 与损坏 chat 都有稳定 schema 和恢复诊断', () => {
    writeJson('permissions.json', {
      version: '0.0.0-test',
      permissionSets: [{
        id: 'preset_safe',
        name: '安全模式',
        template: 'safe',
        description: '',
        rules: [],
        createdAt: 1,
        updatedAt: 1,
      }],
      activeSetId: 'preset_safe',
    })
    fs.writeFileSync(path.join(TEST_USER_DATA, 'chat.json'), '{bad json', 'utf-8')

    const permissions = PermissionConfig.getInstance()
    const chat = ChatConfig.getInstance()

    expect(permissions.getActiveSetId()).toBe('preset_safe')
    expect(permissions.getPersistenceHealth()?.status).toBe('migrated')
    expect(JSON.parse(fs.readFileSync(path.join(TEST_USER_DATA, 'permissions.json'), 'utf-8')).schemaVersion).toBe(2)
    expect(chat.getPersistenceHealth()?.status).toBe('recovered')
    expect(chat.getAllConversations()).toEqual([])
  })

  it('用户显式选择 permissive 后重启仍保留该选择', () => {
    const permissions = PermissionConfig.getInstance()
    expect(permissions.getActiveSetId()).toBe('preset_safe')
    expect(permissions.setActivePermissionSet('preset_permissive')).toBe(true)

    const persisted = JSON.parse(fs.readFileSync(path.join(TEST_USER_DATA, 'permissions.json'), 'utf-8'))
    expect(persisted.activeSetId).toBe('preset_permissive')
    expect(persisted.activeSetOrigin).toBe('user')

    ;(PermissionConfig as unknown as { instance: PermissionConfig | null }).instance = null
    const reloaded = PermissionConfig.getInstance()
    expect(reloaded.getActiveSetId()).toBe('preset_permissive')
    expect(reloaded.getActivePermissionSet()?.template).toBe('permissive')
  })

  it('仅旧 schema 的 permissive 默认值迁移为 safe，v2 配置不按版本号误迁移', () => {
    const sets = [
      {
        id: 'preset_safe',
        name: '安全模式',
        template: 'safe',
        description: '',
        rules: [],
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'preset_permissive',
        name: '无限制模式',
        template: 'permissive',
        description: '',
        rules: [],
        createdAt: 1,
        updatedAt: 1,
      },
    ]
    writeJson('permissions.json', {
      version: '4.4.0',
      permissionSets: sets,
      activeSetId: 'preset_permissive',
    })

    const migrated = PermissionConfig.getInstance()
    expect(migrated.getActiveSetId()).toBe('preset_safe')
    expect(migrated.getPersistenceHealth()?.status).toBe('migrated')

    ;(PermissionConfig as unknown as { instance: PermissionConfig | null }).instance = null
    writeJson('permissions.json', {
      schemaVersion: 2,
      version: '4.4.0',
      permissionSets: sets,
      activeSetId: 'preset_permissive',
    })

    const currentSchema = PermissionConfig.getInstance()
    expect(currentSchema.getActiveSetId()).toBe('preset_permissive')
  })

  it('兼容 v1 备份并在恢复时迁移旧文档', async () => {
    const zip = new JSZip()
    zip.file('manifest.json', JSON.stringify({
      format: 'nw-local-backup',
      version: 1,
      createdAt: Date.now(),
      appVersion: '4.4.0',
      includes: ['config'],
      apiKeysIncluded: false,
      skillCount: 0,
    }))
    zip.file('config.json', JSON.stringify({
      app: { theme: 'light' },
      backupMarker: 'legacy-v1',
    }))
    const backupPath = path.join(TEST_USER_DATA, 'legacy-v1.zip')
    fs.writeFileSync(backupPath, await zip.generateAsync({ type: 'nodebuffer' }))

    const result = await BackupManager.getInstance().restore(backupPath)
    expect(result.manifest.version).toBe(1)
    expect(ConfigStore.getInstance().get('backupMarker')).toBe('legacy-v1')
    expect(ConfigStore.getInstance().getAll().schemaVersion).toBe(2)
  })

  it('未来备份版本在写入前整体拒绝', async () => {
    const zip = new JSZip()
    zip.file('manifest.json', JSON.stringify({
      format: 'nw-local-backup',
      version: 99,
      createdAt: Date.now(),
      appVersion: 'future',
      includes: [],
      apiKeysIncluded: false,
      skillCount: 0,
    }))
    const backupPath = path.join(TEST_USER_DATA, 'future.zip')
    fs.writeFileSync(backupPath, await zip.generateAsync({ type: 'nodebuffer' }))

    await expect(BackupManager.getInstance().restore(backupPath)).rejects.toThrow('版本不兼容')
    expect(fs.existsSync(path.join(TEST_USER_DATA, 'backups'))).toBe(false)
  })

  it('伪造当前 manifest 但文档 schema 非法时仍在写入前拒绝', async () => {
    for (const [name, schemaVersion] of [
      ['future-document', 99],
      ['malformed-document', '99'],
      ['zero-document', 0],
    ] as const) {
      const zip = new JSZip()
      zip.file('manifest.json', JSON.stringify({
        format: 'nw-local-backup',
        version: 2,
        createdAt: Date.now(),
        appVersion: 'current',
        includes: ['config'],
        apiKeysIncluded: false,
        skillCount: 0,
        schemaVersions: {
          config: 2,
          permissions: 2,
          chatSettings: 2,
          llmConfig: 2,
        },
      }))
      zip.file('config.json', JSON.stringify({
        schemaVersion,
        app: { theme: 'light' },
      }))
      const backupPath = path.join(TEST_USER_DATA, `${name}.zip`)
      fs.writeFileSync(backupPath, await zip.generateAsync({ type: 'nodebuffer' }))

      await expect(BackupManager.getInstance().restore(backupPath)).rejects.toThrow('schemaVersion')
    }
    expect(fs.existsSync(path.join(TEST_USER_DATA, 'backups'))).toBe(false)
  })

  it('manifest schemaVersions 非整数或未来版本时整体拒绝', async () => {
    for (const [name, sourceSchema] of [
      ['future-manifest-schema', 99],
      ['malformed-manifest-schema', '2'],
      ['zero-manifest-schema', 0],
    ] as const) {
      const zip = new JSZip()
      zip.file('manifest.json', JSON.stringify({
        format: 'nw-local-backup',
        version: 2,
        createdAt: Date.now(),
        appVersion: 'test',
        includes: [],
        apiKeysIncluded: false,
        skillCount: 0,
        schemaVersions: { config: sourceSchema },
      }))
      const backupPath = path.join(TEST_USER_DATA, `${name}.zip`)
      fs.writeFileSync(backupPath, await zip.generateAsync({ type: 'nodebuffer' }))

      await expect(BackupManager.getInstance().restore(backupPath)).rejects.toThrow('schemaVersion')
    }
    expect(fs.existsSync(path.join(TEST_USER_DATA, 'backups'))).toBe(false)
  })

  it('跨文件恢复中途失败会回滚已写配置与权限', async () => {
    const config = ConfigStore.getInstance()
    const permissions = PermissionConfig.getInstance()
    config.set('backup.marker', 'A')
    expect(permissions.setActivePermissionSet('preset_standard')).toBe(true)

    const manager = BackupManager.getInstance()
    const created = await manager.create()

    config.set('backup.marker', 'B')
    expect(permissions.setActivePermissionSet('preset_permissive')).toBe(true)
    const permissionsBefore = permissions.getActiveSetId()

    vi.spyOn(ChatConfig.prototype, 'importSnapshot').mockImplementationOnce(() => {
      throw new Error('injected chat restore failure')
    })

    await expect(manager.restore(created.filePath)).rejects.toThrow('已回滚本次改动')
    expect(config.get('backup.marker')).toBe('B')
    expect(permissions.getActiveSetId()).toBe(permissionsBefore)
    expect((await manager.list()).length).toBeGreaterThanOrEqual(2)
  })

  it('存储先修改内存再抛错时仍会回滚该存储', async () => {
    const chat = ChatConfig.getInstance()
    chat.updateSettings({ temperature: 0.1 })
    const created = await BackupManager.getInstance().create()
    chat.updateSettings({ temperature: 0.9 })

    vi.spyOn(ChatConfig.prototype, 'importSnapshot').mockImplementationOnce(function (
      this: ChatConfig,
    ) {
      this.updateSettings({ temperature: 0.4 })
      throw new Error('injected post-mutation chat failure')
    })

    await expect(BackupManager.getInstance().restore(created.filePath))
      .rejects.toThrow('已回滚本次改动')
    expect(chat.getSettings().temperature).toBe(0.9)
  })
})

