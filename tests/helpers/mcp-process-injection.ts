import { execFileSync } from 'node:child_process'

/**
 * 故障注入辅助：按命令行标记找到目标 server 的全部相关进程。
 * Windows 上返回 Job Object 包装进程与 node 子进程（命令行都含标记），
 * 并排除查询进程自身与 shell，避免误杀。仅用于集成测试。
 */
export function findServerPids(marker: string): number[] {
  if (process.platform === 'win32') {
    const script =
      'Get-CimInstance Win32_Process | Where-Object { ' +
      `$_.CommandLine -like '*${marker}*' -and $_.ProcessId -ne $PID -and $_.Name -notmatch 'powershell|pwsh|cmd' ` +
      '} | ForEach-Object { $_.ProcessId }'
    let out = ''
    try {
      out = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { encoding: 'utf8', timeout: 30_000 },
      )
    } catch {
      return []
    }
    return out
      .split(/\r?\n/)
      .map(s => Number(s.trim()))
      .filter(n => Number.isInteger(n) && n > 0)
  }
  try {
    const out = execFileSync('pgrep', ['-f', marker], { encoding: 'utf8', timeout: 10_000 })
    return out
      .split(/\r?\n/)
      .map(s => Number(s.trim()))
      .filter(n => Number.isInteger(n) && n > 0)
  } catch {
    return []
  }
}

export function killPids(pids: number[]): void {
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // already gone
    }
  }
}

export async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs: number,
  intervalMs = 250,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await predicate()) return true
    if (Date.now() >= deadline) return false
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
}