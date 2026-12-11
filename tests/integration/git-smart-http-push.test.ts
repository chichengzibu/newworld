import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http, { type IncomingHttpHeaders } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as git from 'isomorphic-git'
import { createMainProcessGitHttpClient } from '../../electron/git/GitRemoteExecutor'
import { runGitRuntime } from '../../electron/sandbox/gitRuntime'
import { commandRemotePush } from '../../electron/sandbox/gitRuntimeRemote'

interface CgiResponse {
  statusCode: number
  headers: Record<string, string>
  body: Buffer
}

function availableGitHttpBackend(): boolean {
  const result = spawnSync('git', ['--exec-path'], {
    encoding: 'utf8',
    windowsHide: true,
  })
  if (result.status !== 0) return false
  const execPath = String(result.stdout).trim()
  return ['git-http-backend', 'git-http-backend.exe']
    .some((name) => fs.existsSync(path.join(execPath, name)))
}

async function readRequestBody(request: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

function splitCgiOutput(output: Buffer): { headers: string; body: Buffer } {
  const crlf = output.indexOf(Buffer.from('\r\n\r\n'))
  const lf = output.indexOf(Buffer.from('\n\n'))
  const markerLength = crlf >= 0 ? 4 : lf >= 0 ? 2 : -1
  const headerEnd = crlf >= 0 ? crlf : lf
  if (headerEnd < 0) throw new Error('git-http-backend returned no CGI header boundary')
  return {
    headers: output.subarray(0, headerEnd).toString('utf8'),
    body: output.subarray(headerEnd + markerLength),
  }
}

function parseCgiHeaders(raw: string): { statusCode: number; headers: Record<string, string> } {
  let statusCode = 200
  const headers: Record<string, string> = {}
  for (const line of raw.split(/\r?\n/)) {
    const separator = line.indexOf(':')
    if (separator <= 0) continue
    const name = line.slice(0, separator).trim().toLowerCase()
    const value = line.slice(separator + 1).trim()
    if (name === 'status') {
      statusCode = Number(value.split(/\s+/)[0]) || 200
    } else {
      headers[name] = value
    }
  }
  return { statusCode, headers }
}

function runGitHttpBackend(options: {
  projectRoot: string
  method: string
  url: URL
  headers: IncomingHttpHeaders
  body: Buffer
}): Promise<CgiResponse> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['http-backend'], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: options.projectRoot,
        GIT_HTTP_EXPORT_ALL: '1',
        PATH_INFO: options.url.pathname,
        QUERY_STRING: options.url.search.replace(/^\?/, ''),
        REQUEST_METHOD: options.method,
        CONTENT_TYPE: String(options.headers['content-type'] ?? ''),
        CONTENT_LENGTH: String(options.body.length),
        HTTP_GIT_PROTOCOL: String(options.headers['git-protocol'] ?? ''),
        SERVER_PROTOCOL: 'HTTP/1.1',
        SERVER_NAME: options.url.hostname,
        SERVER_PORT: '443',
        REMOTE_ADDR: '127.0.0.1',
        REMOTE_USER: 'git-smart-http-test',
      },
      windowsHide: true,
    })
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    child.stdout.on('data', (chunk) => stdout.push(Buffer.from(chunk)))
    child.stderr.on('data', (chunk) => stderr.push(Buffer.from(chunk)))
    child.once('error', reject)
    child.once('close', (code) => {
      if (code !== 0) {
        reject(new Error(
          `git-http-backend exited ${code}: ${Buffer.concat(stderr).toString('utf8')}`,
        ))
        return
      }
      try {
        const output = splitCgiOutput(Buffer.concat(stdout))
        const parsed = parseCgiHeaders(output.headers)
        resolve({ ...parsed, body: output.body })
      } catch (error) {
        reject(error)
      }
    })
    child.stdin.end(options.body)
  })
}

describe('main-process Git push over smart HTTP', () => {
  const roots: string[] = []
  const servers: http.Server[] = []

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) =>
      new Promise<void>((resolve) => server.close(() => resolve())),
    ))
    for (const root of roots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it.runIf(availableGitHttpBackend())(
    'updates a real bare receive-pack repository through the scoped HTTP client',
    async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-git-smart-http-'))
      roots.push(root)
      const projectRoot = path.join(root, 'server')
      const workingRepo = path.join(root, 'work')
      const bareRepo = path.join(projectRoot, 'repo.git')
      fs.mkdirSync(projectRoot)
      fs.mkdirSync(workingRepo)

      expect(spawnSync('git', ['init', '--bare', bareRepo], {
        encoding: 'utf8',
        windowsHide: true,
      }).status).toBe(0)
      expect(spawnSync('git', ['-C', bareRepo, 'config', 'http.receivepack', 'true'], {
        encoding: 'utf8',
        windowsHide: true,
      }).status).toBe(0)

      fs.writeFileSync(path.join(workingRepo, 'README.md'), 'smart HTTP push\n')
      await git.init({ fs, dir: workingRepo, defaultBranch: 'main' })
      await git.add({ fs, dir: workingRepo, filepath: 'README.md' })
      const localOid = await git.commit({
        fs,
        dir: workingRepo,
        message: 'smart HTTP push',
        author: { name: 'HTTP Push Test', email: 'http-push@example.test' },
      })
      const configured = await runGitRuntime(
        ['remote', 'add', 'origin', 'https://git.example.test/repo.git'],
        { cwd: workingRepo },
      )
      expect(configured.exitCode, configured.stderr).toBe(0)
      expect((await runGitRuntime(
        ['remote', 'get-url', 'origin'],
        { cwd: workingRepo },
      )).stdout).toBe('https://git.example.test/repo.git\n')

      const server = http.createServer(async (request, response) => {
        try {
          const body = await readRequestBody(request)
          const result = await runGitHttpBackend({
            projectRoot,
            method: request.method ?? 'GET',
            url: new URL(request.url ?? '/', 'https://git.example.test'),
            headers: request.headers,
            body,
          })
          response.writeHead(result.statusCode, result.headers)
          response.end(result.body)
        } catch (error) {
          response.writeHead(500, { 'content-type': 'text/plain' })
          response.end(error instanceof Error ? error.message : String(error))
        }
      })
      servers.push(server)
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('missing test server address')
      const localOrigin = `http://127.0.0.1:${address.port}`
      const fetchViaLocalServer: typeof fetch = async (input, init) => {
        const upstream = new URL(String(input))
        return globalThis.fetch(
          new URL(`${upstream.pathname}${upstream.search}`, localOrigin),
          init,
        )
      }
      const httpClient = createMainProcessGitHttpClient({
        store: {
          reloadFromDisk() {},
          list: () => [],
          findById: () => undefined,
        } as never,
        fetchImpl: fetchViaLocalServer,
      })

      await expect(commandRemotePush(workingRepo, ['-u', 'origin', 'main'], httpClient))
        .resolves.toBe("Pushed 'main' to 'origin'.\n")

      const remoteOid = spawnSync('git', ['-C', bareRepo, 'rev-parse', 'refs/heads/main'], {
        encoding: 'utf8',
        windowsHide: true,
      })
      expect(remoteOid.status, remoteOid.stderr).toBe(0)
      expect(remoteOid.stdout.trim()).toBe(localOid)
      await expect(git.getConfig({
        fs,
        dir: workingRepo,
        path: 'branch.main.remote',
      })).resolves.toBe('origin')
      await expect(git.getConfig({
        fs,
        dir: workingRepo,
        path: 'branch.main.merge',
      })).resolves.toBe('refs/heads/main')
    },
    30_000,
  )
})
