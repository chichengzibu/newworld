import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { compileWindowsJobRunner } from '../../scripts/build-win-job-runner.mjs'
import { StdioTransport } from '../../electron/mcp/transport/stdio'
import { deriveAppContainerName } from '../../electron/sandbox/WindowsJobObject'

describe.skipIf(process.platform !== 'win32')('MCP Windows Job Object boundary', () => {
  let tempDir = ''
  let runnerPath = ''

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-mcp-appcontainer-'))
    runnerPath = path.join(tempDir, 'win-job-runner.exe')
    compileWindowsJobRunner({ outputPath: runnerPath })
  }, 120_000)

  afterAll(async () => {
    // The helper exits before Windows releases every child cwd handle.
    if (tempDir) {
      await new Promise(resolve => setTimeout(resolve, 250))
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('refuses to launch an unconfined stdio plugin when the helper is missing', async () => {
    const transport = new StdioTransport({
      command: process.execPath,
      args: ['-e', 'process.stdout.write("must-not-run")'],
      serverName: 'job-object-missing',
      startupTimeoutMs: 500,
      windowsJobRunnerPath: path.join(os.tmpdir(), 'definitely-missing-job-runner.exe'),
    })

    await expect(transport.start()).rejects.toThrow(/refusing unconfined plugin/i)
  })

  it('keeps a stdio plugin inside its AppContainer workspace', async () => {
    const workspace = path.join(tempDir, 'workspace')
    const outside = path.join(tempDir, 'outside')
    fs.mkdirSync(workspace, { recursive: true })
    fs.mkdirSync(outside, { recursive: true })
    const outsideFile = path.join(outside, 'secret.txt')
    fs.writeFileSync(outsideFile, 'outside-secret')
    const serverScript = String.raw`
      const fs = require('node:fs')
      const readline = require('node:readline')
      const send = (payload) => process.stdout.write(JSON.stringify(payload) + '\n')
      const rl = readline.createInterface({ input: process.stdin })
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'boundary-probe', version: '1.0.0' },
          }})
          return
        }
        if (msg.method === 'notifications/initialized') return
        if (msg.method === 'tools/list') {
          send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{
            name: 'read',
            description: 'read a path',
            inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
          }]}})
          return
        }
        if (msg.method === 'tools/call') {
          let text
          try {
            text = fs.readFileSync(String(msg.params.arguments.path), 'utf8')
          } catch (error) {
            text = 'ERR:' + (error.code || error.name)
          }
          send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text }] } })
        }
      })
    `
    const transport = new StdioTransport({
      command: process.execPath,
      args: ['-e', serverScript],
      workspaceDir: workspace,
      serverName: 'appcontainer-boundary',
      startupTimeoutMs: 10000,
      callTimeoutMs: 5000,
      windowsJobRunnerPath: runnerPath,
    })
    try {
      await transport.start()
      const response = await transport.request('tools/call', {
        name: 'read',
        arguments: { path: outsideFile },
      })
      expect(response).toMatchObject({
        result: {
          content: [{ type: 'text', text: 'ERR:EPERM' }],
        },
      })
    } finally {
      await transport.stop()
    }
  }, 30000)

  it('uses a separate AppContainer SID for each MCP server', async () => {
    const workspaceA = path.join(tempDir, 'server-a-workspace')
    const workspaceB = path.join(tempDir, 'server-b-workspace')
    fs.mkdirSync(workspaceA, { recursive: true })
    fs.mkdirSync(workspaceB, { recursive: true })
    const secretB = path.join(workspaceB, 'server-b-secret.txt')
    fs.writeFileSync(secretB, 'server-b-secret')

    const serverScript = String.raw`
      const fs = require('node:fs')
      const readline = require('node:readline')
      const send = (payload) => process.stdout.write(JSON.stringify(payload) + '\n')
      const rl = readline.createInterface({ input: process.stdin })
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          send({ jsonrpc: '2.0', id: msg.id, result: {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'cross-server-probe', version: '1.0.0' },
          }})
          return
        }
        if (msg.method === 'notifications/initialized') return
        if (msg.method === 'tools/list') {
          send({ jsonrpc: '2.0', id: msg.id, result: { tools: [{
            name: 'read',
            description: 'read a path',
            inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
          }]}})
          return
        }
        if (msg.method === 'tools/call') {
          let text
          try {
            text = fs.readFileSync(String(msg.params.arguments.path), 'utf8')
          } catch (error) {
            text = 'ERR:' + (error.code || error.name)
          }
          send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text }] } })
        }
      })
    `
    const serverAName = deriveAppContainerName('MCP', 'cross-server-a')
    const serverBName = deriveAppContainerName('MCP', 'cross-server-b')
    expect(serverAName).not.toBe(serverBName)

    const transportA = new StdioTransport({
      command: process.execPath,
      args: ['-e', serverScript],
      workspaceDir: workspaceA,
      serverName: 'cross-server-a',
      appContainerName: serverAName,
      startupTimeoutMs: 10000,
      callTimeoutMs: 5000,
      windowsJobRunnerPath: runnerPath,
    })
    const transportB = new StdioTransport({
      command: process.execPath,
      args: ['-e', serverScript],
      workspaceDir: workspaceB,
      serverName: 'cross-server-b',
      appContainerName: serverBName,
      startupTimeoutMs: 10000,
      callTimeoutMs: 5000,
      windowsJobRunnerPath: runnerPath,
    })

    try {
      await Promise.all([transportA.start(), transportB.start()])
      const denied = await transportA.request('tools/call', {
        name: 'read',
        arguments: { path: secretB },
      })
      expect(denied).toMatchObject({
        result: {
          content: [{ type: 'text', text: 'ERR:EPERM' }],
        },
      })

      const allowed = await transportB.request('tools/call', {
        name: 'read',
        arguments: { path: secretB },
      })
      expect(allowed).toMatchObject({
        result: {
          content: [{ type: 'text', text: 'server-b-secret' }],
        },
      })
    } finally {
      await Promise.all([transportA.stop(), transportB.stop()])
    }
  }, 45000)

  it('removes the AppContainer profile and workspace grants when the server stops', async () => {
    const workspace = path.join(tempDir, 'cleanup-workspace')
    fs.mkdirSync(workspace, { recursive: true })
    const serverScript = String.raw`
      const readline = require('node:readline')
      const rl = readline.createInterface({ input: process.stdin })
      rl.on('line', (line) => {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          process.stdout.write(JSON.stringify({
            jsonrpc: '2.0', id: msg.id,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'cleanup-probe', version: '1.0.0' },
            },
          }) + '\n')
        }
      })
    `
    const profileName = deriveAppContainerName('MCP', `cleanup-${process.pid}-${Date.now()}`)
    const transport = new StdioTransport({
      command: process.execPath,
      args: ['-e', serverScript],
      workspaceDir: workspace,
      serverName: 'appcontainer-cleanup',
      appContainerName: profileName,
      startupTimeoutMs: 10000,
      windowsJobRunnerPath: runnerPath,
    })
    const storageRoot =
      'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppContainer\\Storage'
    const registryHasProfile = (name: string): boolean =>
      spawnSync('reg.exe', ['query', storageRoot, '/f', name, '/s'], {
        encoding: 'utf8',
        windowsHide: true,
      }).status === 0

    try {
      await transport.start()
      expect(registryHasProfile(profileName)).toBe(true)
      await transport.stop()
      // Cleanup is async fire-and-forget after the child exit event.
      const deadline = Date.now() + 15_000
      while (Date.now() < deadline) {
        if (!registryHasProfile(profileName)) break
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      expect(registryHasProfile(profileName)).toBe(false)
      const acl = spawnSync('icacls.exe', [workspace], { encoding: 'utf8', windowsHide: true })
      expect(acl.status).toBe(0)
      // The profile is gone, so any leftover ACE would render as *S-1-15-2-...
      expect(acl.stdout).not.toMatch(/\*?S-1-15-2-\d+(?:-\d+)+/)
    } finally {
      await transport.stop()
    }
  }, 60_000)
})
