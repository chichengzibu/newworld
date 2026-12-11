#!/usr/bin/env node
/**
 * Compile the Windows Job Object launcher with the .NET Framework compiler that
 * ships with Windows. This deliberately avoids an N-API dependency in Electron.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = path.join(ROOT, 'native', 'windows', 'NewWorldJobRunner.cs')
const DEFAULT_OUTPUT = path.join(ROOT, 'resources', 'win-job-runner.exe')

export function findDotNetFrameworkCompiler(env = process.env) {
  const windowsDir = env.WINDIR || env.SystemRoot || 'C:\\Windows'
  const candidates = [
    path.join(windowsDir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(windowsDir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ]
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null
}

export function compileWindowsJobRunner(options = {}) {
  const {
    platform = process.platform,
    sourcePath = SOURCE,
    outputPath = DEFAULT_OUTPUT,
    env = process.env,
    timeoutMs = 120_000,
  } = options

  if (platform !== 'win32') {
    return { skipped: true, reason: 'Windows helper is only built on win32' }
  }
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Windows Job Object runner source is missing: ${sourcePath}`)
  }
  const compiler = options.compilerPath || findDotNetFrameworkCompiler(env)
  if (!compiler) {
    throw new Error('.NET Framework csc.exe was not found; cannot build Windows Job Object runner')
  }

  fs.mkdirSync(path.dirname(outputPath), { recursive: true })
  const result = spawnSync(
    compiler,
    ['/nologo', '/optimize+', '/target:exe', '/platform:x64', `/out:${outputPath}`, sourcePath],
    {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
    },
  )
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(
      `Windows Job Object runner compilation failed (${result.status}): ` +
      `${(result.stderr || result.stdout || '').trim()}`,
    )
  }
  if (!fs.existsSync(outputPath)) {
    throw new Error(`Windows Job Object runner output was not created: ${outputPath}`)
  }

  return {
    skipped: false,
    compiler,
    outputPath,
    bytes: fs.statSync(outputPath).size,
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = compileWindowsJobRunner()
    if (result.skipped) {
      console.log(`[win-job-runner] skipped: ${result.reason}`)
    } else {
      console.log(`[win-job-runner] built ${path.relative(ROOT, result.outputPath)} (${result.bytes} bytes)`)
    }
  } catch (error) {
    console.error(`[win-job-runner] ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
