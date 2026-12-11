/**
 * 旧版明文配置迁移统一协议测试(legacyConfigMigration)
 *
 * 盯的是 fail-closed 与顺序契约:成功路径 归一化 → apply → 日志 →
 * 持久化 → 删除旧文件,health 指向新存储;任一环节失败都保留原件、
 * 做诊断副本、health 指向旧文件并携带 error;文件不存在则 absent
 * 且不触碰任何回调。LLM / IM 两个 store 的既有迁移测试必须原样通过,
 * 这里是协议本身的独立回归。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { migrateLegacyPlaintextFile } from '../../electron/core/legacyConfigMigration'

let dir: string
let legacyPath: string
let storePath: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-legacy-mig-'))
  legacyPath = path.join(dir, 'llm-config.json')
  storePath = path.join(dir, 'llm-config.json.enc')
})

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

function fakeLog() {
  const infos: string[] = []
  const errors: Array<{ message: string; args: unknown[] }> = []
  return {
    infos,
    errors,
    info(message: string) {
      infos.push(message)
    },
    error(message: string, ...args: unknown[]) {
      errors.push({ message, args })
    },
  }
}

describe('migrateLegacyPlaintextFile', () => {
  it('无旧文件 → absent,不触碰任何回调、不打日志', () => {
    const log = fakeLog()
    const result = migrateLegacyPlaintextFile({
      legacyPath,
      storePath,
      schemaVersion: 2,
      label: 'TestStore',
      log,
      normalize: () => {
        throw new Error('不该被调用')
      },
      apply: () => {
        throw new Error('不该被调用')
      },
      persist: () => {
        throw new Error('不该被调用')
      },
    })
    expect(result.kind).toBe('absent')
    expect(log.infos).toHaveLength(0)
    expect(log.errors).toHaveLength(0)
  })

  it('成功路径:顺序固定为 归一化 → apply → 日志 → 持久化,旧文件被删除', () => {
    fs.writeFileSync(legacyPath, JSON.stringify([{ id: 'a' }, { id: 'b' }]))
    const events: string[] = []
    const applied: Array<{ id: string }> = []
    const result = migrateLegacyPlaintextFile<{ id: string }>({
      legacyPath,
      storePath,
      schemaVersion: 2,
      label: 'TestStore',
      log: {
        info: (m: string) => {
          events.push(`info:${m}`)
        },
        error: (m: string) => {
          events.push(`error:${m}`)
        },
      },
      normalize: (raw) => {
        events.push('normalize')
        return raw as Array<{ id: string }>
      },
      apply: (items) => {
        events.push('apply')
        applied.push(...items)
      },
      persist: () => {
        events.push('persist')
        fs.writeFileSync(storePath, 'encrypted-placeholder')
      },
    })
    expect(result.kind).toBe('migrated')
    if (result.kind !== 'migrated') return
    expect(result.count).toBe(2)
    expect(result.health.status).toBe('migrated')
    expect(result.health.filePath).toBe(storePath)
    expect(result.health.sourceSchemaVersion).toBe(1)
    expect(result.health.schemaVersion).toBe(2)
    expect(applied).toHaveLength(2)
    expect(fs.existsSync(legacyPath)).toBe(false)
    expect(fs.existsSync(storePath)).toBe(true)
    expect(events).toEqual([
      'normalize',
      'apply',
      'info:TestStore: migrated 2 entries from legacy plaintext file',
      'persist',
    ])
  })

  it('旧文件为空数组 → migrated count=0,旧文件仍被删除', () => {
    fs.writeFileSync(legacyPath, '[]')
    const log = fakeLog()
    const result = migrateLegacyPlaintextFile<{ id: string }>({
      legacyPath,
      storePath,
      schemaVersion: 2,
      label: 'TestStore',
      log,
      normalize: () => [],
      apply: () => {},
      persist: () => {},
    })
    expect(result.kind).toBe('migrated')
    if (result.kind !== 'migrated') return
    expect(result.count).toBe(0)
    expect(fs.existsSync(legacyPath)).toBe(false)
    expect(log.infos).toContain('TestStore: migrated 0 entries from legacy plaintext file')
  })

  it('损坏 JSON → protected:原件保留 + 诊断副本 + health 指向旧文件', () => {
    fs.writeFileSync(legacyPath, '[{"id":')
    const log = fakeLog()
    const result = migrateLegacyPlaintextFile<{ id: string }>({
      legacyPath,
      storePath,
      schemaVersion: 2,
      label: 'TestStore',
      log,
      normalize: () => {
        throw new Error('不该到达 normalize')
      },
      apply: () => {},
      persist: () => {
        throw new Error('不该到达 persist')
      },
    })
    expect(result.kind).toBe('protected')
    if (result.kind !== 'protected') return
    expect(result.health.status).toBe('protected')
    expect(result.health.filePath).toBe(legacyPath)
    expect(result.health.error).toBeTruthy()
    const preserved = result.health.preservedPath
    expect(preserved).toBeTruthy()
    if (preserved) expect(fs.existsSync(preserved)).toBe(true)
    expect(fs.existsSync(legacyPath)).toBe(true)
    expect(fs.existsSync(storePath)).toBe(false)
    expect(log.errors).toHaveLength(1)
    expect(log.errors[0].message).toContain('legacy migration failed')
  })

  it('normalize 抛错 → protected,旧文件不删除', () => {
    fs.writeFileSync(legacyPath, '[1,2]')
    const log = fakeLog()
    const result = migrateLegacyPlaintextFile<{ id: string }>({
      legacyPath,
      storePath,
      schemaVersion: 2,
      label: 'TestStore',
      log,
      normalize: () => {
        throw new Error('非法条目')
      },
      apply: () => {},
      persist: () => {},
    })
    expect(result.kind).toBe('protected')
    if (result.kind !== 'protected') return
    expect(result.health.error).toContain('非法条目')
    expect(fs.existsSync(legacyPath)).toBe(true)
  })

  it('persist 抛错 → protected,旧文件不删除(新存储写坏也不丢旧数据)', () => {
    fs.writeFileSync(legacyPath, '[{"id":"a"}]')
    const log = fakeLog()
    const result = migrateLegacyPlaintextFile<{ id: string }>({
      legacyPath,
      storePath,
      schemaVersion: 2,
      label: 'TestStore',
      log,
      normalize: (raw) => raw as Array<{ id: string }>,
      apply: () => {},
      persist: () => {
        throw new Error('磁盘已满')
      },
    })
    expect(result.kind).toBe('protected')
    if (result.kind !== 'protected') return
    expect(result.health.error).toContain('磁盘已满')
    expect(fs.existsSync(legacyPath)).toBe(true)
    const preserved = result.health.preservedPath
    expect(preserved).toBeTruthy()
    if (preserved) expect(fs.existsSync(preserved)).toBe(true)
  })
})