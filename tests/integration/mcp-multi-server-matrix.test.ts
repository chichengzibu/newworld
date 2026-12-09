// @vitest-environment node
/**
 * Multi-server failure-injection matrix.
 *
 * Like mcp-third-party-everything, this suite drives real third-party MCP
 * servers (installed on demand under `.tmp-mcp-matrix/`) through the
 * production McpManager stack — but with four different real servers running
 * concurrently: server-everything, server-memory (knowledge graph),
 * server-sequential-thinking and server-filesystem (real file operations).
 *
 * What the matrix proves:
 * - heterogeneous real servers start concurrently with correct tool attribution;
 * - an unexpected SIGKILL flips the status to `crashed` immediately, without
 *   any call (StdioTransport.onUnexpectedExit -> McpManager.handleStdioCrash);
 * - a crashed server with autoReconnect recovers inside the next call;
 * - a server without autoReconnect fails fast with a bounded error and is
 *   never silently restarted;
 * - a crashed server never affects the other servers' calls or the startup
 *   chain (a fresh instance still starts after the crashes).
 *
 * The packages are intentionally NOT repo dependencies (dependency-audit
 * surface stays unchanged). Install them with:
 *   mkdir .tmp-mcp-matrix && cd .tmp-mcp-matrix && npm init -y
 *   npm install @modelcontextprotocol/server-everything@2.4.1 \
 *     @modelcontextprotocol/server-memory \
 *     @modelcontextprotocol/server-sequential-thinking \
 *     @modelcontextprotocol/server-filesystem
 * The suite skips when any package is absent.
 */
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { McpManager } from '../../electron/mcp/McpManager'
import { findServerPids, killPids, waitFor } from '../helpers/mcp-process-injection'

const repoRoot = path.resolve(__dirname, '..', '..')
// 默认矩阵目录在仓库 .tmp-mcp-matrix/（gitignored）。AppContainer 下 node
// 解析主入口会 lstat 驱动器根目录，受限 ACL 数据盘会 EPERM；此时用
// NW_MCP_THIRD_PARTY_DIR 指向系统盘上的同版本副本即可复跑。
const thirdPartyMatrixDir = path.resolve(
  process.env.NW_MCP_THIRD_PARTY_DIR || path.join(repoRoot, '.tmp-mcp-matrix'),
)
const serverEntry = (pkg: string) =>
  path.join(thirdPartyMatrixDir, 'node_modules', '@modelcontextprotocol', pkg, 'dist', 'index.js')

const EVERYTHING = serverEntry('server-everything')
const MEMORY = serverEntry('server-memory')
const SEQUENTIAL = serverEntry('server-sequential-thinking')
const FILESYSTEM = serverEntry('server-filesystem')
const fsSandbox = path.join(thirdPartyMatrixDir, 'fs-sandbox')

const NAMES = {
  everything: 'matrix-everything',
  memory: 'matrix-memory',
  seq: 'matrix-seq',
  // 名字刻意避开 "filesystem" 子串：McpManager.isFilesystemServer 按名字命中
  // 内置 filesystem 脚本分支，这里要走真实的第三方 server-filesystem。
  fs: 'matrix-fs',
}

const matrixReady = [EVERYTHING, MEMORY, SEQUENTIAL, FILESYSTEM].every(p => existsSync(p))

function baseConfig(
  name: string,
  entry: string,
  args: string[],
  autoReconnect: boolean,
) {
  return {
    name,
    enabled: true,
    transport: 'stdio' as const,
    command: process.execPath,
    args,
    clientRoots: [thirdPartyMatrixDir],
    startupTimeoutMs: 30_000,
    callTimeoutMs: 30_000,
    autoReconnect,
    maxReconnectAttempts: 3,
    reconnectDelayMs: 300,
  }
}

describe.skipIf(!matrixReady)('MCP multi-server matrix + failure injection', () => {
  beforeAll(async () => {
    mkdirSync(fsSandbox, { recursive: true })
    const manager = McpManager.getInstance()
    const starts = await Promise.all([
      manager.startServer(baseConfig(NAMES.everything, EVERYTHING, [EVERYTHING], true)),
      manager.startServer(baseConfig(NAMES.memory, MEMORY, [MEMORY], true)),
      manager.startServer(baseConfig(NAMES.seq, SEQUENTIAL, [SEQUENTIAL], false)),
      manager.startServer(baseConfig(NAMES.fs, FILESYSTEM, [FILESYSTEM, fsSandbox], true)),
    ])
    for (const status of starts) {
      expect(status, status.lastError ?? undefined).toMatchObject({ state: 'ready' })
    }
  }, 180_000)

  afterAll(async () => {
    await McpManager.getInstance().stopAll()
  })

  it('runs four heterogeneous real servers concurrently with correct tool attribution', async () => {
    const manager = McpManager.getInstance()
    const tools = await manager.listAllTools()
    const byServer = (name: string) => tools.filter(t => t.server === name)
    expect(byServer(NAMES.everything).length).toBeGreaterThanOrEqual(15)
    expect(byServer(NAMES.memory).length).toBeGreaterThanOrEqual(8)
    expect(byServer(NAMES.seq).map(t => t.name)).toContain('sequentialthinking')
    expect(byServer(NAMES.fs).length).toBeGreaterThanOrEqual(10)
    expect(byServer(NAMES.fs).map(t => t.name)).toEqual(
      expect.arrayContaining(['write_file', 'read_file']),
    )
  }, 60_000)

  it('every server answers a representative real tool call', async () => {
    const manager = McpManager.getInstance()

    const echo = await manager.invoke({
      server: NAMES.everything,
      toolName: 'echo',
      args: { message: 'matrix-heartbeat' },
    })
    expect(echo, echo.error).toMatchObject({ success: true })

    const created = await manager.invoke({
      server: NAMES.memory,
      toolName: 'create_entities',
      args: {
        entities: [{ name: 'matrix-node', entityType: 'test', observations: ['created-by-matrix'] }],
      },
    })
    expect(created, created.error).toMatchObject({ success: true })
    const searched = await manager.invoke({
      server: NAMES.memory,
      toolName: 'search_nodes',
      args: { query: 'matrix-node' },
    })
    expect(searched, searched.error).toMatchObject({ success: true })

    const thought = await manager.invoke({
      server: NAMES.seq,
      toolName: 'sequentialthinking',
      args: { thought: 'matrix-heartbeat', thoughtNumber: 1, totalThoughts: 1, nextThoughtNeeded: false },
    })
    expect(thought, thought.error).toMatchObject({ success: true })

    const fsPath = path.join(fsSandbox, 'matrix-heartbeat.txt')
    const written = await manager.invoke({
      server: NAMES.fs,
      toolName: 'write_file',
      args: { path: fsPath, content: 'matrix-heartbeat' },
    })
    expect(written, written.error).toMatchObject({ success: true })
    const read = await manager.invoke({
      server: NAMES.fs,
      toolName: 'read_file',
      args: { path: fsPath },
    })
    expect(read, read.error).toMatchObject({ success: true })
    expect(JSON.stringify(read.result?.content ?? '')).toContain('matrix-heartbeat')
  }, 90_000)

  it('SIGKILL on one server marks it crashed immediately and auto-reconnects on the next call', async () => {
    const manager = McpManager.getInstance()
    const pids = findServerPids('server-memory')
    expect(pids.length).toBeGreaterThan(0)
    killPids(pids)

    // 崩溃必须在没有任何调用的情况下立即反映到状态（onUnexpectedExit 接线）。
    const crashed = await waitFor(() => manager.getStatus(NAMES.memory)?.state === 'crashed', 10_000)
    expect(crashed, 'status should flip to crashed right after SIGKILL').toBe(true)

    // 隔离性：崩溃期间其他 server 继续正常应答。
    const echo = await manager.invoke({
      server: NAMES.everything,
      toolName: 'echo',
      args: { message: 'isolation-ok' },
    })
    expect(echo, echo.error).toMatchObject({ success: true })

    // autoReconnect：下一次调用在调用预算内透明恢复。
    const recovered = await manager.invoke({
      server: NAMES.memory,
      toolName: 'read_graph',
      args: {},
    })
    expect(recovered, recovered.error).toMatchObject({ success: true })
    expect(manager.getStatus(NAMES.memory)?.state).toBe('ready')
  }, 90_000)

  it('a server without autoReconnect fails fast and is never silently restarted', async () => {
    const manager = McpManager.getInstance()
    const pids = findServerPids('server-sequential-thinking')
    expect(pids.length).toBeGreaterThan(0)
    killPids(pids)
    const crashed = await waitFor(() => manager.getStatus(NAMES.seq)?.state === 'crashed', 10_000)
    expect(crashed).toBe(true)

    const failed = await manager.invoke({
      server: NAMES.seq,
      toolName: 'sequentialthinking',
      args: { thought: 'x', thoughtNumber: 1, totalThoughts: 1, nextThoughtNeeded: false },
    })
    expect(failed.success).toBe(false)
    expect(failed.error).toContain('not ready')
    expect(failed.durationMs).toBeLessThan(10_000)

    // 不允许后台复活：状态保持 crashed。
    await new Promise(resolve => setTimeout(resolve, 1_500))
    expect(manager.getStatus(NAMES.seq)?.state).toBe('crashed')

    // 其他 server 不受影响。
    const echo = await manager.invoke({
      server: NAMES.everything,
      toolName: 'echo',
      args: { message: 'still-ok' },
    })
    expect(echo, echo.error).toMatchObject({ success: true })
  }, 60_000)

  it('startup chain still works after crashes', async () => {
    const manager = McpManager.getInstance()
    const status = await manager.startServer(
      baseConfig('matrix-second-memory', MEMORY, [MEMORY], false),
    )
    expect(status, status.lastError ?? undefined).toMatchObject({ state: 'ready' })
    expect(status.toolCount).toBeGreaterThanOrEqual(8)
    await manager.stopServer('matrix-second-memory')
    expect(manager.getStatus('matrix-second-memory')).toBeNull()
  }, 90_000)
})