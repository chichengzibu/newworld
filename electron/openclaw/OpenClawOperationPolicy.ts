import type { PermissionCategory } from '../permissions/PermissionTypes'
import type { OpenClawOperationType } from '../types/openclaw'

export interface OpenClawOperationPermission {
  category: PermissionCategory
  action: 'read' | 'write' | 'delete' | 'list' | 'create' | 'execute'
}

/**
 * Single source of truth for every operation accepted by the OpenClaw
 * gateway. Unknown keys must never fall through to the executor.
 */
export const OPENCLAW_OPERATION_PERMISSIONS = {
  read_file: { category: 'filesystem', action: 'read' },
  write_file: { category: 'filesystem', action: 'write' },
  create_file: { category: 'filesystem', action: 'write' },
  delete_file: { category: 'filesystem', action: 'delete' },
  rename_file: { category: 'filesystem', action: 'write' },
  list_directory: { category: 'filesystem', action: 'list' },
  create_directory: { category: 'filesystem', action: 'create' },
  delete_directory: { category: 'filesystem', action: 'delete' },
  file_exists: { category: 'filesystem', action: 'read' },
  run_command: { category: 'shell', action: 'execute' },
  open_url: { category: 'system', action: 'read' },
  clipboard_read: { category: 'clipboard', action: 'read' },
  clipboard_write: { category: 'clipboard', action: 'write' },
  browser_open: { category: 'system', action: 'execute' },
  browser_click: { category: 'system', action: 'execute' },
  browser_type: { category: 'system', action: 'execute' },
  browser_navigate: { category: 'system', action: 'execute' },
  browser_screenshot: { category: 'filesystem', action: 'write' },
  browser_get_text: { category: 'system', action: 'read' },
  browser_wait_for: { category: 'system', action: 'execute' },
} as const satisfies Record<OpenClawOperationType, OpenClawOperationPermission>

const knownOperations = new Set<string>(Object.keys(OPENCLAW_OPERATION_PERMISSIONS))

export function isOpenClawOperationType(value: unknown): value is OpenClawOperationType {
  return typeof value === 'string' && knownOperations.has(value)
}

export function getOpenClawOperationPermission(
  value: unknown,
): OpenClawOperationPermission | null {
  if (!isOpenClawOperationType(value)) return null
  return OPENCLAW_OPERATION_PERMISSIONS[value]
}
