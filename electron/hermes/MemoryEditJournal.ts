import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { writeFileAtomic } from '../core/atomicWrite'
import { LogManager } from '../core/LogManager'
import type { MemoryItem } from './HermesMemory'

export type MemoryEditAction = 'add' | 'update' | 'delete' | 'rollback'
export type MemoryEditStatus = 'prepared' | 'completed' | 'failed'

export interface MemoryEditRecord {
  schemaVersion: 1
  editId: string
  ts: string
  action: MemoryEditAction
  targetId: string
  status: MemoryEditStatus
  beforeSummary: string
  afterSummary?: string
  beforeMemories: MemoryItem[]
  afterMemories?: MemoryItem[]
  error?: string
}

export interface BeginMemoryEditInput {
  action: MemoryEditAction
  targetId: string
  beforeSummary: string
  beforeMemories: MemoryItem[]
}

const SAFE_EDIT_ID = /^[0-9a-f-]{36}$/i
const MAX_RECORDS = 100

export class MemoryEditJournal {
  private static instance: MemoryEditJournal
  private log = LogManager.getInstance()
  private rootDir: string

  private constructor() {
    this.rootDir = path.join(app.getPath('userData'), 'audit', 'memory-edits')
  }

  static getInstance(): MemoryEditJournal {
    if (!MemoryEditJournal.instance) MemoryEditJournal.instance = new MemoryEditJournal()
    return MemoryEditJournal.instance
  }

  begin(input: BeginMemoryEditInput): MemoryEditRecord {
    const record: MemoryEditRecord = {
      schemaVersion: 1,
      editId: randomUUID(),
      ts: new Date().toISOString(),
      action: input.action,
      targetId: input.targetId,
      status: 'prepared',
      beforeSummary: input.beforeSummary,
      beforeMemories: this.cloneMemories(input.beforeMemories),
    }
    this.writeRecord(record)
    this.prune()
    return record
  }

  complete(record: MemoryEditRecord, afterMemories: MemoryItem[], afterSummary: string): MemoryEditRecord {
    const completed: MemoryEditRecord = {
      ...record,
      status: 'completed',
      afterSummary,
      afterMemories: this.cloneMemories(afterMemories),
    }
    this.writeRecord(completed)
    this.appendAudit(completed)
    return completed
  }

  fail(record: MemoryEditRecord, error: unknown): MemoryEditRecord {
    const failed: MemoryEditRecord = {
      ...record,
      status: 'failed',
      error: error instanceof Error ? error.message : String(error),
    }
    this.writeRecord(failed)
    this.appendAudit(failed)
    return failed
  }

  get(editId: string): MemoryEditRecord | null {
    if (!SAFE_EDIT_ID.test(editId)) return null
    const file = this.recordPath(editId)
    if (!fs.existsSync(file)) return null
    try {
      return this.parseRecord(fs.readFileSync(file, 'utf8'))
    } catch (error) {
      this.log.warn('[MemoryEditJournal] 读取记录失败', { editId, error: String(error) })
      return null
    }
  }

  list(): MemoryEditRecord[] {
    if (!fs.existsSync(this.rootDir)) return []
    const records: MemoryEditRecord[] = []
    for (const name of fs.readdirSync(this.rootDir)) {
      if (!name.endsWith('.json')) continue
      try {
        records.push(this.parseRecord(fs.readFileSync(path.join(this.rootDir, name), 'utf8')))
      } catch (error) {
        this.log.warn('[MemoryEditJournal] 跳过损坏记录', { name, error: String(error) })
      }
    }
    return records.sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts))
  }

  private recordPath(editId: string): string {
    return path.join(this.rootDir, `${editId}.json`)
  }

  private writeRecord(record: MemoryEditRecord): void {
    fs.mkdirSync(this.rootDir, { recursive: true })
    writeFileAtomic(this.recordPath(record.editId), `${JSON.stringify(record, null, 2)}\n`)
  }

  private parseRecord(raw: string): MemoryEditRecord {
    const parsed = JSON.parse(raw) as MemoryEditRecord
    if (
      parsed.schemaVersion !== 1
      || !SAFE_EDIT_ID.test(parsed.editId)
      || !Array.isArray(parsed.beforeMemories)
    ) {
      throw new Error('invalid memory edit record')
    }
    return parsed
  }

  private appendAudit(record: MemoryEditRecord): void {
    try {
      const file = path.join(app.getPath('userData'), 'audit', 'openclaw.audit.jsonl')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.appendFileSync(file, `${JSON.stringify({
        ts: record.ts,
        kind: 'memory-edit',
        editId: record.editId,
        action: record.action,
        id: record.targetId,
        status: record.status,
        before: record.beforeSummary,
        after: record.afterSummary ?? '',
        error: record.error,
        snapshotFile: `${record.editId}.json`,
      })}\n`, 'utf8')
    } catch (error) {
      this.log.warn('[MemoryEditJournal] 统一审计写入失败（编辑快照仍已保存）', {
        editId: record.editId,
        error: String(error),
      })
    }
  }

  private prune(): void {
    try {
      const files = fs.readdirSync(this.rootDir)
        .filter((name) => name.endsWith('.json'))
        .map((name) => {
          const file = path.join(this.rootDir, name)
          return { file, mtime: fs.statSync(file).mtimeMs }
        })
        .sort((a, b) => b.mtime - a.mtime)
      for (const stale of files.slice(MAX_RECORDS)) {
        fs.unlinkSync(stale.file)
      }
    } catch (error) {
      this.log.warn('[MemoryEditJournal] 清理旧记录失败', { error: String(error) })
    }
  }

  private cloneMemories(memories: MemoryItem[]): MemoryItem[] {
    return memories.map((memory) => ({
      ...memory,
      tags: memory.tags ? [...memory.tags] : undefined,
    }))
  }
}
