import {
  MemoryEditJournal,
  type MemoryEditAction,
  type MemoryEditRecord,
} from './MemoryEditJournal'
import { HermesMemory, type MemoryItem } from './HermesMemory'
import { MemoryVectorStore } from './MemoryVectorStore'
import { LogManager } from '../core/LogManager'

export interface MemoryEditSummary {
  editId: string
  ts: string
  action: MemoryEditAction
  targetId: string
  beforeSummary: string
  afterSummary: string
}

export interface MemoryRollbackResult {
  editId: string
  originalEditId: string
  previousCount: number
  restoredCount: number
}

export class MemoryEditService {
  private static instance: MemoryEditService
  private log = LogManager.getInstance()

  static getInstance(): MemoryEditService {
    if (!MemoryEditService.instance) MemoryEditService.instance = new MemoryEditService()
    return MemoryEditService.instance
  }

  begin(action: MemoryEditAction, targetId: string, beforeSummary: string, beforeMemories: MemoryItem[]): MemoryEditRecord {
    return MemoryEditJournal.getInstance().begin({
      action,
      targetId,
      beforeSummary,
      beforeMemories,
    })
  }

  complete(record: MemoryEditRecord, afterMemories: MemoryItem[], afterSummary: string): MemoryEditRecord {
    return MemoryEditJournal.getInstance().complete(record, afterMemories, afterSummary)
  }

  fail(record: MemoryEditRecord, error: unknown): MemoryEditRecord {
    return MemoryEditJournal.getInstance().fail(record, error)
  }

  list(limit = 20): MemoryEditSummary[] {
    return MemoryEditJournal.getInstance().list()
      .filter((record) => record.status === 'completed')
      .slice(0, Math.max(1, Math.min(100, limit)))
      .map((record) => ({
        editId: record.editId,
        ts: record.ts,
        action: record.action,
        targetId: record.targetId,
        beforeSummary: record.beforeSummary,
        afterSummary: record.afterSummary ?? '',
      }))
  }

  async rollback(editId: string): Promise<MemoryRollbackResult> {
    const journal = MemoryEditJournal.getInstance()
    const target = journal.get(editId)
    if (!target) throw new Error(`记忆编辑记录不存在：${editId}`)
    if (target.status !== 'completed') throw new Error(`记忆编辑尚未完成，不能回滚：${editId}`)

    const memory = HermesMemory.getInstance()
    const previous = memory.exportSnapshot()
    const rollback = journal.begin({
      action: 'rollback',
      targetId: target.editId,
      beforeSummary: `回滚前 ${previous.length} 条记忆`,
      beforeMemories: previous,
    })

    try {
      memory.restoreSnapshot(target.beforeMemories)
      const restoredById = new Map(target.beforeMemories.map((item) => [item.id, item]))
      const invalidatedIds = new Set<string>()
      if (target.targetId) invalidatedIds.add(target.targetId)
      for (const item of previous) {
        const restored = restoredById.get(item.id)
        if (!restored || restored.content !== item.content) invalidatedIds.add(item.id)
      }
      for (const item of target.beforeMemories) {
        if (!previous.some((current) => current.id === item.id)) invalidatedIds.add(item.id)
      }
      try {
        await MemoryVectorStore.getInstance().invalidate([...invalidatedIds])
      } catch (error) {
        // 向量是可重建缓存。正文已恢复时不能因为缓存清理失败把回滚报成失败；
        // HermesAdapter 的正文指纹会在下一次召回时兜底识别并重建旧向量。
        this.log.warn('[MemoryEditService] 回滚后向量缓存失效失败', {
          editId,
          error: String(error),
        })
      }
      const restored = memory.exportSnapshot()
      journal.complete(rollback, restored, `已恢复到 ${target.ts} 的 ${restored.length} 条记忆`)
      return {
        editId: rollback.editId,
        originalEditId: target.editId,
        previousCount: previous.length,
        restoredCount: restored.length,
      }
    } catch (error) {
      journal.fail(rollback, error)
      throw error
    }
  }
}
