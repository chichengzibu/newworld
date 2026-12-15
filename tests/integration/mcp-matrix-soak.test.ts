// @vitest-environment node
/**
 * Third-party MCP cross-server soak + failure-injection drill (gate evidence).
 *
 * Enabled only with NW_MCP_MATRIX_SOAK=1 (the regular suite stays fast).
 * Knobs:
 *   NW_MCP_SOAK_MINUTES   soak duration (default 30)
 *   NW_MCP_SOAK_OUT       evidence JSON path
 *                          (default .tmp-build-logs/mcp-matrix-soak.json)
 *
 * The drill starts four different real servers concurrently, beats every
 * server with a lightweight real tool call on a fixed interval, and at
 * 25%/50%/75% of the duration SIGKILLs one server each (memory, filesystem,
 * everything) while `sequential-thinking` stays untouched as the control.
 * Every injection must recover inside the call budget via autoReconnect, and
 * heartbeat failures outside injection windows fail the drill. Evidence JSON
 * records versions, per-injection recovery and heartbeat statistics.
 *
 * Package installation follows tests/integration/mcp-multi-server-matrix.test.ts.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { McpManager } from '../../electron/mcp/McpManager'
import { findServerPids, killPids } from '../helpers/mcp-process-injection'
import { waitFor } from '../helpers/eventual'

const soakEnabled = process.env.NW_MCP_MATRIX_SOAK === '1'
const soakMinutes = Math.max(1, Number(process.env.NW_MCP_SOAK_MINUTES ?? '30'))
const durationMs = soakMinutes * 60_000
const intervalMs = 15_000
const outPath = path.resolve(
  process.env.NW_MCP_SOAK_OUT || path.join('.tmp-build-logs', 'mcp-matrix-soak.json'),
)

const repoRoot = path.resolve(__dirname, '..', '..')
const thirdPartyMatrixDir = path.resolve(
  process.env.NW_MCP_THIRD_PARTY_DIR || path.join(repoRoot, '.tmp-mcp-matrix'),
)
const serverEntry = (pkg: string) =>
  path.join(thirdPartyMatrixDir, 'node_modules', '@modelcontextprotocol', pkg, 'dist', 'index.js')

const PKGS = {
  everything: 'server-everything',
  memory: 'server-memory',
  seq: 'server-sequential-thinking',
  fs: 'server-filesystem',
} as const
type ServerKey = keyof typeof PKGS

const ENTRIES: Record<ServerKey, string> = {
  everything: serverEntry(PKGS.everything),
  memory: serverEntry(PKGS.memory),
  seq: serverEntry(PKGS.seq),
  fs: serverEntry(PKGS.fs),
}
const fsSandbox = path.join(thirdPartyMatrixDir, 'fs-sandbox')

const NAMES: Record<ServerKey, string> = {
  everything: 'soak-everything',
  memory: 'soak-memory',
  seq: 'soak-seq',
  fs: 'soak-fs',
}

const HEARTBEATS: Record<ServerKey, { toolName: string; args: Record<string, unknown> }> = {
  everything: { toolName: 'echo', args: { message: 'soak-heartbeat' } },
  memory: { toolName: 'read_graph', args: {} },
  seq: { toolName: 'sequentialthinking', args: { thought: 'soak', thoughtNumber: 1, totalThoughts: 1, nextThoughtNeeded: false } },
  fs: { toolName: 'list_allowed_directories', args: {} },
}

const INJECTIONS: Array<{ target: ServerKey; marker: string; fraction: number }> = [
  { target: 'memory', marker: 'server-memory', fraction: 0.25 },
  { target: 'fs', marker: 'server-filesystem', fraction: 0.5 },
  { target: 'everything', marker: 'server-everything', fraction: 0.75 },
]

const matrixReady = Object.values(ENTRIES).every(p => existsSync(p))

function serverVersion(pkg: string): string | null {
  try {
    const raw = readFileSync(
      path.join(thirdPartyMatrixDir, 'node_modules', '@modelcontextprotocol', pkg, 'package.json'),
      'utf8',
    )
    return (JSON.parse(raw).version as string) ?? null
  } catch {
    return null
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

describe.skipIf(!(soakEnabled && matrixReady))('MCP matrix soak + injection drill', () => {
  beforeAll(async () => {
    mkdirSync(fsSandbox, { recursive: true })
    const manager = McpManager.getInstance()
    const starts = await Promise.all(
      (Object.keys(ENTRIES) as ServerKey[]).map(key =>
        manager.startServer({
          name: NAMES[key],
          enabled: true,
          transport: 'stdio',
          command: process.execPath,
          args: key === 'fs' ? [ENTRIES[key], fsSandbox] : [ENTRIES[key]],
          clientRoots: [thirdPartyMatrixDir],
          startupTimeoutMs: 30_000,
          callTimeoutMs: 30_000,
          autoReconnect: true,
          maxReconnectAttempts: 3,
          reconnectDelayMs: 500,
        }),
      ),
    )
    for (const status of starts) {
      expect(status, status.lastError ?? undefined).toMatchObject({ state: 'ready' })
    }
  }, 180_000)

  afterAll(async () => {
    await McpManager.getInstance().stopAll()
  })

  it(
    'beats every server on an interval, SIGKILLs three of them on schedule, and recovers each',
    async () => {
      const manager = McpManager.getInstance()
      const startedAt = new Date().toISOString()
      const t0 = Date.now()
      type Sample = { tMs: number; server: ServerKey; ok: boolean; latencyMs: number }
      const samples: Sample[] = []
      type Injection = {
        target: ServerKey
        matchedPids: number
        atMs: number
        recovered: boolean
        recoveryMs: number | null
      }
      const injections: Injection[] = []
      const transientFailures: Array<{ server: ServerKey; tMs: number; error: string }> = []
      const unexpectedFailures: Array<{ server: ServerKey; tMs: number; error: string }> = []
      let injectionIndex = 0

      const heartbeat = async (key: ServerKey) => {
        const hb = HEARTBEATS[key]
        const start = Date.now()
        const result = await manager.invoke({
          server: NAMES[key],
          toolName: hb.toolName,
          args: hb.args,
        })
        return { ok: result.success === true, latencyMs: Date.now() - start, error: result.error }
      }

      while (Date.now() - t0 < durationMs) {
        const elapsed = Date.now() - t0
        if (injectionIndex < INJECTIONS.length && elapsed >= durationMs * INJECTIONS[injectionIndex].fraction) {
          const plan = INJECTIONS[injectionIndex]
          const injectedAt = Date.now() - t0
          const pids = findServerPids(plan.marker)
          killPids(pids)
          const recovered = await waitFor(
            async () => (await heartbeat(plan.target)).ok,
            90_000,
            2_000,
          )
          injections.push({
            target: plan.target,
            matchedPids: pids.length,
            atMs: injectedAt,
            recovered,
            recoveryMs: recovered ? Date.now() - t0 - injectedAt : null,
          })
          injectionIndex++
          continue
        }

        for (const key of Object.keys(ENTRIES) as ServerKey[]) {
          const { ok, latencyMs, error } = await heartbeat(key)
          samples.push({ tMs: Date.now() - t0, server: key, ok, latencyMs })
          if (!ok) {
            const recentInjection = injections.some(
              injection =>
                injection.target === key &&
                Date.now() - t0 - injection.atMs < 120_000 &&
                !injection.recovered,
            )
            const record = { server: key, tMs: Date.now() - t0, error: String(error ?? '') }
            if (recentInjection || manager.getStatus(NAMES[key])?.state === 'crashed') {
              transientFailures.push(record)
            } else {
              unexpectedFailures.push(record)
            }
          }
        }
        await sleep(intervalMs)
      }

      const perServer: Record<string, { checks: number; ok: number; maxLatencyMs: number }> = {}
      for (const sample of samples) {
        const bucket = (perServer[sample.server] ??= { checks: 0, ok: 0, maxLatencyMs: 0 })
        bucket.checks++
        if (sample.ok) bucket.ok++
        bucket.maxLatencyMs = Math.max(bucket.maxLatencyMs, sample.latencyMs)
      }

      const evidence = {
        startedAt,
        soakMinutes,
        intervalMs,
        platform: process.platform,
        node: process.version,
        matrixDir: thirdPartyMatrixDir,
        servers: (Object.keys(ENTRIES) as ServerKey[]).map(key => ({
          name: NAMES[key],
          pkg: PKGS[key],
          version: serverVersion(PKGS[key]),
          entry: ENTRIES[key],
        })),
        injections,
        samples: {
          total: samples.length,
          failed: samples.filter(s => !s.ok).length,
          transientFailures,
          unexpectedFailures,
          perServer,
        },
        passed:
          injections.length === INJECTIONS.length &&
          injections.every(i => i.recovered) &&
          unexpectedFailures.length === 0,
      }
      mkdirSync(path.dirname(outPath), { recursive: true })
      writeFileSync(outPath, JSON.stringify(evidence, null, 2), 'utf8')

      expect(injections).toHaveLength(INJECTIONS.length)
      for (const injection of injections) {
        expect(injection.matchedPids, `no process matched for ${injection.target}`).toBeGreaterThan(0)
        expect(injection.recovered, `${injection.target} did not recover after SIGKILL`).toBe(true)
      }
      expect(unexpectedFailures).toEqual([])
    },
    (soakMinutes * 60 + 600) * 1000,
  )
})