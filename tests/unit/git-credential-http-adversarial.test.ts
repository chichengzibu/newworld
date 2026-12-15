// @vitest-environment node
/**
 * Git 凭据 HTTP 传输对抗矩阵 (inc-153)
 * ============ 目标 ============
 * 钉住表面 12(连接器面)主进程 Git 凭据传输层的对抗不变量, 补既有覆盖缺口:
 * git-remote-executor.test.ts 钉 PAT 注入/子进程凭据剥离/Set-Cookie 剥离/重定向
 * 作用域 fail-closed 三态/同作用域重定向不泄漏; git-credential-store.test.ts 钉
 * 加密存储/作用域查找/吊销/OS 加密不可用 fail-closed; git-runtime.test.ts 钉
 * AppContainer 本地运行时与非 HTTPS 传输阻断; git-smart-http-push.test.ts(集成)
 * 钉真实推送。本矩阵钉剩余未被钉住的不变量:
 * A 错误消息凭据脱敏 —— fetch 错误中的原始 PAT 与 Basic base64 形态全部替换为
 *   [redacted](stderr 会流入 agent 上下文/审计/UI, 脱敏是凭据外渗的最后防线);
 *   多次出现全部替换; 未命中凭据的公开请求不过度脱敏;
 * B 重定向状态码边界 —— 304/300/200 携带 Location 与 3xx 无 Location 均不被
 *   两层当作重定向(不产生第二次请求); 302 → http:// 被 parsePublicHttpsGitUrl
 *   fail-closed 拒绝;
 * C 逐跳凭据重注入 —— 同作用域重定向第二跳获得全新 scoped PAT(正向断言), 子进程
 *   authorization/cookie 跨跳永不存续; 协议相对跨源 Location 仍被作用域检查拒绝;
 * D 公共客户端层(createPublicHttpsGitClient, AppContainer 运行时传输, gitRuntimeRemote
 *   默认参数亦独立复用) —— 跨源重定向剥离 authorization/cookie(第二层纵深, 独立于
 *   authenticated 包装可达), 同源保留, MAX_REDIRECTS=5 上限抛错, 303 将 POST 降级为
 *   GET 并丢弃 body/content-type/content-length, URL 解析守卫(scp 形态/userinfo/
 *   根路径/控制字符);
 * E resolveGitRemoteInvocation 对抗形态 —— -C 缺值/-C.. 黏连逃逸/-C 指向文件/-C 不存在
 *   目录/链式 -C/remote 无子命令与纯旗标形态的 null; executeGitRemoteInMainProcess
 *   不支持命令提前返回(exit 2, 无网络无盘)与 -C 逃逸抛约(调用方 commandDecide
 *   catch → 审计行 + deny, 不会成为未捕获异常)。
 *
 * 变异自检锚点: 错误脱敏移除(A1/A2/A3 红)、公共客户端跨源剥离移除(D1 红)、
 * redirectTarget 解析移除(B5 红)。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GitCredentialStore } from '../../electron/git/GitCredentialStore'
import {
  createMainProcessGitHttpClient,
  executeGitRemoteInMainProcess,
  resolveGitRemoteInvocation,
} from '../../electron/git/GitRemoteExecutor'
import { createPublicHttpsGitClient } from '../../electron/sandbox/gitRuntimeHttp'

const ORIGIN = 'https://git.example.test'
const PREFIX = '/team/repo.git'
const USERNAME = 'x-access-token'
const SECRET = 'top-secret-pat-value'
const EXPECTED_AUTH = `Basic ${Buffer.from(`${USERNAME}:${SECRET}`, 'utf8').toString('base64')}`

describe('Git credential HTTP transport adversarial matrix', () => {
  const roots: string[] = []

  afterEach(() => {
    vi.restoreAllMocks()
    for (const root of roots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  function tempRoot(prefix: string): string {
    // 【inc-403】realpath: macOS 的 os.tmpdir() 在 /var → /private/var 符号链接下,
    // 生产侧 resolveGitRemoteInvocation 对 cwd realpath 优先, 词法根永不相等
    // (CI macOS 实测 E5 链式 -C 的 cwd 断言失败)。无符号链接平台为无操作。
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
    roots.push(root)
    return root
  }

  async function credentialStore(): Promise<GitCredentialStore> {
    const store = new GitCredentialStore(
      path.join(tempRoot('nw-git-cred-http-'), 'credentials.json.enc'),
    )
    await store.save({
      origin: ORIGIN,
      pathPrefix: PREFIX,
      username: USERNAME,
      secret: SECRET,
    })
    return store
  }

  function authedClient(store: GitCredentialStore, fetchImpl: ReturnType<typeof vi.fn>) {
    return createMainProcessGitHttpClient({
      store,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
  }

  async function captureError(promise: Promise<unknown>): Promise<Error> {
    try {
      await promise
    } catch (error) {
      return error as Error
    }
    throw new Error('expected the request to fail')
  }

  // ---------- A 错误消息凭据脱敏 ----------

  it('A1 replaces a raw PAT in a fetch error with [redacted]', async () => {
    const store = await credentialStore()
    const fetchImpl = vi.fn(async () => {
      throw new Error(`upstream refused token ${SECRET} during auth`)
    })
    const error = await captureError(authedClient(store, fetchImpl).request({
      url: `${ORIGIN}${PREFIX}/info/refs?service=git-upload-pack`,
    }))
    expect(error.message).toContain('[redacted]')
    expect(error.message).not.toContain(SECRET)
  })

  it('A2 replaces the Basic base64 authorization echo with [redacted]', async () => {
    const store = await credentialStore()
    const fetchImpl = vi.fn(async () => {
      throw new Error(`proxy echoed ${EXPECTED_AUTH} and refused`)
    })
    const error = await captureError(authedClient(store, fetchImpl).request({
      url: `${ORIGIN}${PREFIX}/info/refs`,
    }))
    expect(error.message).toContain('[redacted]')
    expect(error.message).not.toContain(
      Buffer.from(`${USERNAME}:${SECRET}`, 'utf8').toString('base64'),
    )
  })

  it('A3 replaces every occurrence when the secret repeats in one message', async () => {
    const store = await credentialStore()
    const fetchImpl = vi.fn(async () => {
      throw new Error(`${SECRET} leaked into ${SECRET} and again ${SECRET}`)
    })
    const error = await captureError(authedClient(store, fetchImpl).request({
      url: `${ORIGIN}${PREFIX}/info/refs`,
    }))
    expect(error.message).toBe('[redacted] leaked into [redacted] and again [redacted]')
  })

  it('A4 does not over-redact errors of unauthenticated public requests', async () => {
    const store = await credentialStore()
    const fetchImpl = vi.fn(async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:443')
    })
    const error = await captureError(authedClient(store, fetchImpl).request({
      url: 'https://public.example.test/team/repo.git/info/refs',
    }))
    expect(error.message).toBe('connect ECONNREFUSED 127.0.0.1:443')
  })

  // ---------- B 重定向状态码边界 ----------

  it('B1 does not treat a 304 with a cross-origin Location as a redirect', async () => {
    const store = await credentialStore()
    const fetchImpl = vi.fn(async () => new Response(null, {
      status: 304,
      headers: { location: 'https://evil.example.test/steal' },
    }))
    const response = await authedClient(store, fetchImpl).request({
      url: `${ORIGIN}${PREFIX}/info/refs`,
    })
    expect(response.statusCode).toBe(304)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('B2 ignores a Location header on a 200 response', async () => {
    const store = await credentialStore()
    const fetchImpl = vi.fn(async () => new Response('ok', {
      status: 200,
      headers: { location: 'https://evil.example.test/steal' },
    }))
    const response = await authedClient(store, fetchImpl).request({
      url: `${ORIGIN}${PREFIX}/info/refs`,
    })
    expect(response.statusCode).toBe(200)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('B3 does not follow a 300 with a cross-origin Location', async () => {
    const store = await credentialStore()
    const fetchImpl = vi.fn(async () => new Response(null, {
      status: 300,
      headers: { location: 'https://evil.example.test/steal' },
    }))
    const response = await authedClient(store, fetchImpl).request({
      url: `${ORIGIN}${PREFIX}/info/refs`,
    })
    expect(response.statusCode).toBe(300)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('B4 passes a 3xx without Location through untouched', async () => {
    const store = await credentialStore()
    const fetchImpl = vi.fn(async () => new Response(null, { status: 302 }))
    const response = await authedClient(store, fetchImpl).request({
      url: `${ORIGIN}${PREFIX}/info/refs`,
    })
    expect(response.statusCode).toBe(302)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('B5 fails closed when a redirect Location downgrades to plain HTTP', async () => {
    const store = await credentialStore()
    const fetchImpl = vi.fn(async () => new Response(null, {
      status: 302,
      headers: { location: 'http://evil.example.test/steal' },
    }))
    const error = await captureError(authedClient(store, fetchImpl).request({
      url: `${ORIGIN}${PREFIX}/info/refs`,
    }))
    expect(error.message).toMatch(/HTTPS/)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  // ---------- C 逐跳凭据重注入 ----------

  it('C1 re-injects a fresh scoped PAT on every hop and never carries child credentials', async () => {
    const store = await credentialStore()
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/old/')) {
        return new Response(null, {
          status: 307,
          headers: { location: '/team/repo.git/info/refs' },
        })
      }
      return new Response('ok', { status: 200 })
    })
    const response = await authedClient(store, fetchImpl).request({
      url: `${ORIGIN}${PREFIX}/old/info/refs`,
      headers: {
        authorization: 'Basic child-must-not-survive',
        cookie: 'child=cookie',
      },
    })
    expect(response.statusCode).toBe(200)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    for (const [, init] of fetchImpl.mock.calls as unknown as Array<[string, RequestInit]>) {
      const headers = init.headers as Headers
      expect(headers.get('cookie')).toBeNull()
      expect(headers.get('authorization')).not.toBe('Basic child-must-not-survive')
    }
    const hop2 = fetchImpl.mock.calls[1] as unknown as [string, RequestInit]
    expect((hop2[1].headers as Headers).get('authorization')).toBe(EXPECTED_AUTH)
  })

  it('C2 rejects a protocol-relative cross-origin Location under a credential', async () => {
    const store = await credentialStore()
    const fetchImpl = vi.fn(async () => new Response(null, {
      status: 302,
      headers: { location: '//evil.example.test/team/repo.git/info/refs' },
    }))
    const error = await captureError(authedClient(store, fetchImpl).request({
      url: `${ORIGIN}${PREFIX}/info/refs`,
    }))
    expect(error.message).toMatch(/credential scope/)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  // ---------- D 公共客户端层 ----------

  it('D1 strips authorization and cookie on a cross-origin redirect', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('first.example.test')) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://second.example.test/repo/info/refs' },
        })
      }
      return new Response('ok', { status: 200 })
    })
    const client = createPublicHttpsGitClient(fetchImpl as unknown as typeof fetch)
    const response = await client.request({
      url: 'https://first.example.test/repo/info/refs',
      headers: {
        authorization: 'Basic child-credential',
        cookie: 'session=abc',
      },
    })
    expect(response.statusCode).toBe(200)
    const hop2 = fetchImpl.mock.calls[1] as unknown as [string, RequestInit]
    const hop2Headers = hop2[1].headers as Record<string, string>
    expect(hop2Headers.authorization).toBeUndefined()
    expect(hop2Headers.cookie).toBeUndefined()
  })

  it('D2 keeps caller credentials on a same-origin redirect', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/old/')) {
        return new Response(null, {
          status: 302,
          headers: { location: '/repo/info/refs' },
        })
      }
      return new Response('ok', { status: 200 })
    })
    const client = createPublicHttpsGitClient(fetchImpl as unknown as typeof fetch)
    await client.request({
      url: 'https://git.example.test/repo/old/info/refs',
      headers: { authorization: 'Basic caller-credential' },
    })
    const hop2 = fetchImpl.mock.calls[1] as unknown as [string, RequestInit]
    const hop2Headers = hop2[1].headers as Record<string, string>
    expect(hop2Headers.authorization).toBe('Basic caller-credential')
  })

  it('D3 caps endless same-origin redirects at five hops', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, {
      status: 302,
      headers: { location: '/repo/info/refs' },
    }))
    const client = createPublicHttpsGitClient(fetchImpl as unknown as typeof fetch)
    const error = await captureError(client.request({
      url: 'https://git.example.test/repo/info/refs',
    }))
    expect(error.message).toBe('too many Git HTTP redirects')
    expect(fetchImpl).toHaveBeenCalledTimes(6)
  })

  it('D4 downgrades a 303 redirect to GET and drops the request body', async () => {
    async function* payload(): AsyncGenerator<Uint8Array> {
      yield Buffer.from('git-body')
    }
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/old')) {
        return new Response(null, {
          status: 303,
          headers: { location: '/repo/next' },
        })
      }
      return new Response('ok', { status: 200 })
    })
    const client = createPublicHttpsGitClient(fetchImpl as unknown as typeof fetch)
    const response = await client.request({
      url: 'https://git.example.test/repo/old',
      method: 'POST',
      headers: {
        'content-type': 'application/x-git-receive-pack-request',
        'content-length': '8',
      },
      body: payload(),
    })
    expect(response.statusCode).toBe(200)
    const hop2 = fetchImpl.mock.calls[1] as unknown as [string, RequestInit]
    expect(hop2[1].method).toBe('GET')
    expect(hop2[1].body).toBeUndefined()
    const hop2Headers = hop2[1].headers as Record<string, string>
    expect(hop2Headers['content-type']).toBeUndefined()
    expect(hop2Headers['content-length']).toBeUndefined()
  })

  it('D5 rejects scp-form, userinfo, root-path and control-character remote URLs', async () => {
    const fetchImpl = vi.fn(async () => new Response('ok', { status: 200 }))
    const client = createPublicHttpsGitClient(fetchImpl as unknown as typeof fetch)
    await expect(client.request({ url: 'git@github.com:team/repo.git' }))
      .rejects.toThrow(/only unauthenticated HTTPS/)
    await expect(client.request({ url: 'https://user:pass@github.com/team/repo.git' }))
      .rejects.toThrow(/credentials in remote URLs/)
    await expect(client.request({ url: 'https://github.com/' }))
      .rejects.toThrow(/host and repository path/)
    await expect(client.request({ url: 'https://github.com/team/repo.git\u0000' }))
      .rejects.toThrow(/control characters/)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  // ---------- E 调用解析与执行器边界 ----------

  it('E1 rejects a -C flag without a directory value', () => {
    const root = tempRoot('nw-git-resolve-')
    expect(() => resolveGitRemoteInvocation(root, ['-C']))
      .toThrow(/-C requires a directory/)
  })

  it('E2 rejects the glued -C.. escape form', () => {
    const root = tempRoot('nw-git-resolve-')
    expect(() => resolveGitRemoteInvocation(root, ['-C..', 'pull']))
      .toThrow(/escapes the workspace/)
  })

  it('E3 rejects a -C target that is a regular file', () => {
    const root = tempRoot('nw-git-resolve-')
    fs.writeFileSync(path.join(root, 'afile.txt'), 'x')
    expect(() => resolveGitRemoteInvocation(root, ['-C', 'afile.txt', 'fetch']))
      .toThrow(/not a directory/)
  })

  it('E4 rejects a -C target that does not exist', () => {
    const root = tempRoot('nw-git-resolve-')
    expect(() => resolveGitRemoteInvocation(root, ['-C', 'no-such-dir', 'fetch']))
      .toThrow(/unavailable/)
  })

  it('E5 chains -C resolutions down to the final directory', () => {
    const root = tempRoot('nw-git-resolve-')
    fs.mkdirSync(path.join(root, 'subdir'))
    expect(resolveGitRemoteInvocation(root, ['-C', 'subdir', '-C', '.', 'fetch']))
      .toMatchObject({
        cwd: path.join(path.resolve(root), 'subdir'),
        command: 'fetch',
        args: [],
      })
  })

  it('E6 returns null for remote-without-subcommand and pure flag forms', () => {
    const root = tempRoot('nw-git-resolve-')
    expect(resolveGitRemoteInvocation(root, ['remote'])).toBeNull()
    expect(resolveGitRemoteInvocation(root, ['--no-pager', '--no-color', 'status'])).toBeNull()
    expect(resolveGitRemoteInvocation(root, ['--no-pager'])).toBeNull()
  })

  it('E7 returns exit 2 without network or disk for unsupported commands', async () => {
    const root = tempRoot('nw-git-exec-')
    const fetchImpl = vi.fn(async () => new Response('ok', { status: 200 }))
    const result = await executeGitRemoteInMainProcess({
      cwd: root,
      args: ['status'],
      timeoutMs: 1000,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    expect(result).toEqual({
      ok: false,
      stdout: '',
      stderr: 'unsupported main-process Git operation',
      exitCode: 2,
      timedOut: false,
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('E8 propagates the -C escape throw for the caller to deny', async () => {
    const root = tempRoot('nw-git-exec-')
    await expect(executeGitRemoteInMainProcess({
      cwd: root,
      args: ['-C', '..', 'fetch'],
      timeoutMs: 1000,
    })).rejects.toThrow(/escapes the workspace/)
  })
})
