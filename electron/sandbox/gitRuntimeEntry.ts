import { runGitRuntime } from './gitRuntime'

async function main(): Promise<void> {
  const result = await runGitRuntime(process.argv.slice(2), { cwd: process.cwd() })
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  process.exitCode = result.exitCode
}

void main()
