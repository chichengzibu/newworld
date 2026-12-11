/**
 * ExecutionBoundary - classify commands that need explicit human approval.
 *
 * On Windows, commands run inside an AppContainer plus a Job Object: the
 * child gets workspace-scoped filesystem grants, no network capability unless
 * a human explicitly approves the run, and kernel-enforced resource limits.
 * A shell, language runtime, package manager, or repository tool can still run
 * arbitrary code inside that boundary, so an approval prompt remains required.
 *
 * This module is intentionally pure. ApprovalGate and commandDecide use the
 * same classification so an "auto review" model cannot silently turn an
 * unbounded executor into an approved command.
 */
import { normalizeCommand } from './constants'

/**
 * Commands that can execute arbitrary code, run lifecycle scripts, or make
 * network requests even when the OS boundary is active.
 */
export const UNBOUNDED_EXECUTION_COMMANDS: ReadonlySet<string> = new Set([
  // Shells and command interpreters.
  'bash', 'sh', 'zsh', 'fish', 'cmd', 'powershell', 'pwsh',
  // Language runtimes and package managers that can run scripts.
  'node', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'deno',
  'python', 'python3', 'pip', 'pip3', 'env',
  // Repository hooks, aliases, and network-capable subcommands.
  'git',
  // Direct network clients can read local data and send it outbound.
  'curl', 'wget',
])

export function isUnboundedExecutionCommand(command: string): boolean {
  return UNBOUNDED_EXECUTION_COMMANDS.has(normalizeCommand(command))
}

export function unboundedExecutionReason(command: string): string {
  const boundary = process.platform === 'win32'
    ? 'Windows AppContainer 仅授予工作区文件访问，默认不授予网络能力'
    : '当前平台没有 AppContainer 级文件系统/网络隔离'
  return `${boundary}；${normalizeCommand(command)} 仍可在边界内执行任意代码，批准后本次运行可临时开放网络，必须逐次人工确认`
}
