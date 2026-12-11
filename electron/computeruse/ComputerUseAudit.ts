import fs from 'node:fs'
import path from 'node:path'
import { getHost } from '../platform/runtime'
import type { WindowsInputActionKind } from './WindowsInputController'

export type ComputerUseAuditPhase =
  | 'requested'
  | 'approved'
  | 'executed'
  | 'failed'
  | 'cancelled'

export interface ComputerUseAuditRecord {
  phase: ComputerUseAuditPhase
  planId: string
  actionId?: string
  kind: WindowsInputActionKind
  targetProcess?: string
  targetTitleHash?: string
  screenWidth?: number
  screenHeight?: number
  textLength?: number
  key?: string
  code?: string
  error?: string
  durationMs?: number
}

const MAX_AUDIT_BYTES = 5 * 1024 * 1024

/**
 * Durable Computer Use audit. Text contents are never accepted by this API;
 * callers can only record a character count. A failed append is an execution
 * blocker, not a best-effort log.
 */
export function appendComputerUseAudit(record: ComputerUseAuditRecord): void {
  const userData = getHost().getPath('userData')
  const auditDir = path.join(userData, 'audit')
  const auditPath = path.join(auditDir, 'computeruse.audit.jsonl')
  fs.mkdirSync(auditDir, { recursive: true })
  rotateIfNeeded(auditPath)
  const safe: ComputerUseAuditRecord = {
    phase: record.phase,
    planId: record.planId,
    kind: record.kind,
    ...(record.actionId ? { actionId: record.actionId } : {}),
    ...(record.targetProcess ? { targetProcess: sanitize(record.targetProcess, 80) } : {}),
    ...(record.targetTitleHash ? { targetTitleHash: record.targetTitleHash } : {}),
    ...(record.screenWidth ? { screenWidth: record.screenWidth } : {}),
    ...(record.screenHeight ? { screenHeight: record.screenHeight } : {}),
    ...(record.textLength !== undefined ? { textLength: record.textLength } : {}),
    ...(record.key ? { key: sanitize(record.key, 40) } : {}),
    ...(record.code ? { code: sanitize(record.code, 80) } : {}),
    ...(record.error ? { error: sanitize(record.error, 240) } : {}),
    ...(record.durationMs !== undefined ? { durationMs: Math.max(0, Math.trunc(record.durationMs)) } : {}),
  }
  fs.appendFileSync(
    auditPath,
    JSON.stringify({ ts: new Date().toISOString(), ...safe }) + '\n',
    'utf8',
  )
}

function rotateIfNeeded(auditPath: string): void {
  try {
    if (!fs.existsSync(auditPath) || fs.statSync(auditPath).size < MAX_AUDIT_BYTES) return
    const previous = `${auditPath}.1`
    if (fs.existsSync(previous)) fs.rmSync(previous, { force: true })
    fs.renameSync(auditPath, previous)
  } catch (error) {
    throw new Error(`Computer Use audit rotation failed: ${(error as Error).message}`)
  }
}

function sanitize(value: string, max: number): string {
  return value.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
}
