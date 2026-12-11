import type { PermissionCategory } from '../permissions/PermissionTypes'
import { InstructionGenerator, type GeneratedStep } from './InstructionGenerator'

const EXECUTOR_ACTIONS = new Set([
  'write_file',
  'read_file',
  'delete_file',
  'list_directory',
  'run_command',
  'open_url',
  'create_file',
  'rename_file',
  'create_directory',
  'delete_directory',
  'file_exists',
  'clipboard_read',
  'clipboard_write',
  'browser_open',
  'browser_navigate',
  'browser_click',
  'browser_type',
  'browser_get_text',
  'browser_wait_for',
  'browser_screenshot',
])

const WRITE_FILE_ACTIONS = new Set([
  'write_file',
  'create_file',
  'delete_file',
  'rename_file',
  'create_directory',
  'delete_directory',
])

const READ_FILE_ACTIONS = new Set(['read_file', 'list_directory', 'file_exists'])
const BROWSER_ACTIONS = new Set([
  'browser_open',
  'browser_navigate',
  'browser_click',
  'browser_type',
  'browser_get_text',
  'browser_wait_for',
  'browser_screenshot',
])

export interface PlannedTaskStep {
  id: string
  order: number
  type: string
  description: string
  params: Record<string, unknown>
  status: 'pending'
}

export interface StepPermission {
  category: PermissionCategory
  action: 'read' | 'write' | 'execute'
  resource?: string
}

export function generatedStepsToTaskSteps(steps: GeneratedStep[]): PlannedTaskStep[] {
  const out: PlannedTaskStep[] = []
  for (const [index, step] of steps.entries()) {
    const action = String(step?.action ?? '').trim()
    if (!EXECUTOR_ACTIONS.has(action)) continue
    const params = step?.params && typeof step.params === 'object' ? step.params : {}
    out.push({
      id: `scheduled_step_${index}`,
      order: index + 1,
      type: action,
      description: String(step?.description ?? action),
      params: { ...params },
      status: 'pending',
    })
  }
  return out
}

export function permissionForScheduledStep(step: Pick<PlannedTaskStep, 'type' | 'params'>): StepPermission {
  const params = step.params ?? {}
  const resource = String(
    params.filePath
      ?? params.path
      ?? params.directoryPath
      ?? params.url
      ?? '',
  ) || undefined

  if (step.type === 'run_command') return { category: 'shell', action: 'execute', resource }
  if (step.type === 'clipboard_read') return { category: 'clipboard', action: 'read', resource }
  if (step.type === 'clipboard_write') return { category: 'clipboard', action: 'write', resource }
  if (step.type === 'open_url' || BROWSER_ACTIONS.has(step.type)) {
    return {
      category: 'network',
      action: step.type === 'browser_get_text' || step.type === 'browser_screenshot' ? 'read' : 'write',
      resource,
    }
  }
  if (READ_FILE_ACTIONS.has(step.type)) return { category: 'filesystem', action: 'read', resource }
  if (WRITE_FILE_ACTIONS.has(step.type)) return { category: 'filesystem', action: 'write', resource }
  return { category: 'system', action: 'write', resource }
}

export async function planScheduledInstruction(
  instruction: string,
  generator = InstructionGenerator.getInstance(),
): Promise<PlannedTaskStep[] | null> {
  const generated = await generator.generateTaskSteps(instruction)
  if (!Array.isArray(generated) || generated.length === 0) return null
  const steps = generatedStepsToTaskSteps(generated)
  return steps.length > 0 ? steps : null
}
