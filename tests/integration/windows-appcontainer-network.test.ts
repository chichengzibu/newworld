import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { compileWindowsJobRunner } from '../../scripts/build-win-job-runner.mjs'
import { runInSandbox } from '../../electron/sandbox/ProcessSandbox'

describe.skipIf(
  process.platform !== 'win32' || process.env.NW_NETWORK_TEST !== '1',
)('Windows AppContainer network capability', () => {
  let tempDir = ''
  let runnerPath = ''

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-appcontainer-network-'))
    runnerPath = path.join(tempDir, 'win-job-runner.exe')
    compileWindowsJobRunner({ outputPath: runnerPath })
  }, 120_000)

  afterAll(() => {
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true })
  })

  it('blocks outbound HTTPS without a capability and allows it with explicit network access', async () => {
    const script =
      "const signal=AbortSignal.timeout(5000);" +
      "fetch('https://example.com',{signal})" +
      ".then(r=>process.stdout.write('OK:'+r.status))" +
      ".catch(e=>process.stdout.write('ERR:'+(e.cause?.code||e.code||e.name)))"

    const denied = await runInSandbox(
      process.execPath,
      ['-e', script],
      {
        cwd: tempDir,
        timeoutMs: 15000,
        isolation: 'windows-appcontainer',
        windowsJobRunnerPath: runnerPath,
      },
    )
    expect(denied.stdout).toMatch(/^ERR:/)
    expect(denied.stdout).not.toContain('OK:')

    const allowed = await runInSandbox(
      process.execPath,
      ['-e', script],
      {
        cwd: tempDir,
        timeoutMs: 15000,
        isolation: 'windows-appcontainer',
        appContainerNetwork: true,
        windowsJobRunnerPath: runnerPath,
      },
    )
    expect(allowed.ok, allowed.stderr).toBe(true)
    expect(allowed.stdout).toMatch(/^OK:/)
  }, 45000)

  it('blocks the retired loopback credential broker even with explicit network access', async () => {
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          method: req.method,
          body: Buffer.concat(chunks).toString('utf8'),
        }))
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('loopback server did not bind')

    try {
      const script =
        "const signal=AbortSignal.timeout(5000);" +
        "fetch(process.env.NW_LOOPBACK_URL,{method:'POST',body:'capability-smoke',signal})" +
        ".then(async r=>process.stdout.write('OK:'+r.status+':'+await r.text()))" +
        ".catch(e=>process.stdout.write('ERR:'+(e.cause?.code||e.code||e.name)))"
      const result = await runInSandbox(
        process.execPath,
        ['-e', script],
        {
          cwd: tempDir,
          timeoutMs: 15000,
          isolation: 'windows-appcontainer',
          appContainerNetwork: true,
          windowsJobRunnerPath: runnerPath,
          env: {
            NW_LOOPBACK_URL: `http://127.0.0.1:${address.port}/v1/request/test`,
          },
        },
      )
      expect(result.ok, result.stderr).toBe(true)
      expect(result.stdout).toMatch(/^ERR:(ETIMEDOUT|ECONNREFUSED|EACCES|EPERM)$/)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }, 45000)
})
