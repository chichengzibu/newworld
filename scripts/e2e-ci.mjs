#!/usr/bin/env node
/**
 * Cross-platform Electron E2E runner for CI.
 *
 * Starts the deterministic mock LLM, runs Playwright with E2E_ELECTRON=1,
 * and always tears down the mock process. Linux still needs xvfb; callers
 * should run this script through xvfb-run when DISPLAY is unavailable.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const mockScript = path.join(repoRoot, 'scripts', 'mock-llm-server.mjs')
const playwrightCli = path.join(repoRoot, 'node_modules', 'playwright', 'cli.js')
const mockPort = Number.parseInt(process.env.MOCK_LLM_PORT || '11434', 10)
const mockReadyTimeoutMs = Number.parseInt(process.env.MOCK_LLM_READY_TIMEOUT_MS || '30000', 10)
const healthUrl = `http://127.0.0.1:${mockPort}/health`

if (!existsSync(mockScript) || !existsSync(playwrightCli)) {
  console.error('[e2e-ci] Missing mock LLM script or local Playwright; run npm ci first.')
  process.exit(2)
}

let mockProcess = null
let testProcess = null
let shuttingDown = false

function stopChild(child, signal = 'SIGTERM') {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  try {
    child.kill(signal)
  } catch {
    // Best effort. The process may already be exiting.
  }
}

function shutdown(exitCode) {
  if (shuttingDown) return
  shuttingDown = true
  stopChild(testProcess)
  stopChild(mockProcess)
  setTimeout(() => {
    stopChild(testProcess, 'SIGKILL')
    stopChild(mockProcess, 'SIGKILL')
  }, 5_000).unref()
  process.exitCode = exitCode
}

process.on('SIGINT', () => shutdown(130))
process.on('SIGTERM', () => shutdown(143))

function waitForExit(child) {
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      resolve(code ?? (signal ? 1 : 0))
    })
  })
}

async function waitForMock(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  let lastError = 'no connection attempt completed'
  while (Date.now() < deadline) {
    if (mockProcess?.exitCode !== null && mockProcess?.exitCode !== undefined) {
      throw new Error(`mock LLM exited before becoming ready (code ${mockProcess.exitCode})`)
    }
    const ready = await new Promise((resolve) => {
      const request = http.get(healthUrl, (response) => {
        response.resume()
        lastError = `health returned HTTP ${response.statusCode ?? 'unknown'}`
        resolve(response.statusCode === 200)
      })
      request.on('error', (error) => {
        lastError = error instanceof Error ? error.message : String(error)
        resolve(false)
      })
      request.setTimeout(1_000, () => {
        lastError = 'health request timed out'
        request.destroy()
        resolve(false)
      })
    })
    if (ready) return
    if (mockProcess?.exitCode !== null && mockProcess?.exitCode !== undefined) {
      throw new Error(`mock LLM exited before becoming ready (code ${mockProcess.exitCode})`)
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error(
    `mock LLM did not become ready at ${healthUrl} within ${timeoutMs}ms (last error: ${lastError})`,
  )
}

try {
  mockProcess = spawn(process.execPath, [mockScript, String(mockPort)], {
    cwd: repoRoot,
    env: { ...process.env, MOCK_LLM_PORT: String(mockPort) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  mockProcess.stdout.on('data', (chunk) => process.stdout.write(chunk))
  mockProcess.stderr.on('data', (chunk) => process.stderr.write(chunk))

  await waitForMock(mockReadyTimeoutMs)
  testProcess = spawn(
    process.execPath,
    [playwrightCli, 'test', ...process.argv.slice(2)],
    {
      cwd: repoRoot,
      env: {
        ...process.env,
        E2E_ELECTRON: '1',
        MOCK_LLM_PORT: String(mockPort),
      },
      stdio: 'inherit',
    },
  )
  const exitCode = await waitForExit(testProcess)
  shutdown(exitCode)
} catch (error) {
  console.error(`[e2e-ci] ${error instanceof Error ? error.message : String(error)}`)
  shutdown(1)
} finally {
  stopChild(testProcess)
  stopChild(mockProcess)
}
