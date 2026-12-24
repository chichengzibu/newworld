// @vitest-environment node
/**
 * Gateway HTTP 面对抗矩阵 (inc-152)
 * ============ 目标 ============
 * 钉住表面 8(Gateway HTTP 面, OpenClawServer 本地回环服务)的对抗不变量,
 * 补既有覆盖缺口(openclaw-http-body 钉请求体解析、openclaw-operation-policy 钉
 * 操作白名单、gateway-source-injection 钉 source 派生、e2e p0-security-* 钉真机
 * 鉴权/CORS; 本矩阵在单元层用真实 socket + 真实服务器实例补):
 * A 请求行/Host 解析对抗 —— inc-152 修复的钉子: 空 Host、含空格 Host、绝对形态
 *   空 authority 使 new URL 抛 ERR_INVALID_URL, 修复前未捕获异常进全局
 *   uncaughtException 通道(生产弹错误框 + 错误台账污染, 任何本地进程单包可触发),
 *   修复后 fail-closed 400 INVALID_REQUEST;
 * B token 鉴权通道矩阵(缺失/错长/错内容/自定义头/Basic 方案/scheme 小写/health 豁免);
 * C CORS origin 匹配矩阵(白名单回声/未知拒绝/前缀伪造/file:// 前缀/预检/null origin);
 * D 路由与方法分派(方法不匹配 404、点段规范化先于鉴权与路由、绝对形态目标);
 * E permission-check 输入对抗(原型链类别不授予、安全模式 shell 拒绝、非法输入 400);
 * F token 文件加载(新生成/垃圾重生成/明文投毒拒绝/加密坏形状拒绝/跨实例持久)。
 *
 * 关键实测结论(2026-12-10):
 * - Node http 解析器放行空 Host、含空格 Host、绝对形态空 authority 三类畸形请求,
 *   均触达 request 处理器 → 修复前为未捕获异常 DoS 面(单包、免鉴权)。
 * - 重复 Host 头与 HTTP/1.0 无 Host 不触抛(前者 Node 合并/取首, 后者 base 为
 *   http://undefined 可解析), 不在修复面内(A4/A5 钉无回归)。
 * - 鉴权与路由共享规范化后的 pathname → 点段形态无法制造鉴权旁路(D4 钉);
 *   鉴权门先于路由, 未知路径无 token 先 401(D1/D3 持 token 钉路由层 404)。
 * - 默认 safe 权限集下 shell=none: 持有效 token 的 run_command 仍 403
 *   (token 不等于权限, 双层防御; B4 钉 403 而非 500, 证明权限层先拒、网关未触达)。
 * - Node 对未设 Content-Length 的 HTTP/1.1 响应默认 chunked 编码, 且块尺寸是
 *   字节数——含中文的响应必须在 Buffer 层 dechunk, 按字符 slice 会错位(A 组 helper)。
 *
 * 变异自检锚点: URL try/catch(A 组红)、CORS 前缀匹配条件(C3 红)、
 * timingSafeEqual 恒真(B3 红)。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import * as http from 'node:http'
import * as net from 'node:net'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { OpenClawServer } from '../../electron/openclaw/OpenClawServer'
import { TEST_USER_DATA } from './test-host'

const TOKEN_DIR = path.join(os.tmpdir(), `newworld-openclaw-http-adv-${process.pid}-${Date.now()}`)
const TOKEN_FILE = path.join(TOKEN_DIR, 'openclaw-token.json')

let server: OpenClawServer
let port = 0
let token = ''
let current: OpenClawServer | null = null

// 单例构造: 先销毁现存实例(getInstance 对已存在实例忽略 config), 统一登记供 afterAll 清理
async function constructServer(tokenFile: string): Promise<OpenClawServer> {
  if (current) {
    await current.destroy()
    current = null
  }
  const s = OpenClawServer.getInstance({ port: 0, tokenFile })
  current = s
  return s
}

beforeAll(async () => {
  // 【inc-450 隔离卫生】TEST_USER_DATA 是按 pid 命名的磁盘目录, 跨进程/跨运行存活;
  // 文件级 beforeAll 先于 setup 的每用例清目录执行, 而 PermissionConfig 构造期即从
  // 磁盘加载 permissions.json。若 pid 复用的前进程(或 worker 复用时同 worker 的前置
  // 文件)留下 permissive 的 permissions.json(如 persistence-schema 残留), safe 集
  // shell=none 不变量会被污染(B4/B5/B7 变 500、E1 变 true 的顺序相关偶发)。
  // 单进程内文件串行、无并发写者, 此处删除残留安全。
  fs.rmSync(path.join(TEST_USER_DATA, 'permissions.json'), { force: true })
  fs.mkdirSync(TOKEN_DIR, { recursive: true })
  server = await constructServer(TOKEN_FILE)
  const r = await server.start()
  expect(r.success).toBe(true)
  port = (server as unknown as { server: { address(): { port: number } } }).server.address().port
  token = server.getAuthToken() ?? ''
  expect(token).toMatch(/^[a-f0-9]{64}$/)
})

afterAll(async () => {
  if (current) {
    try { await current.destroy() } catch { /* 已销毁 */ }
  }
  fs.rmSync(TOKEN_DIR, { recursive: true, force: true })
})

interface RawResponse { status: number; headers: Record<string, string>; body: string }

// Node 对未设 Content-Length 的 HTTP/1.1 响应默认 chunked 编码, 块尺寸是字节数,
// 含中文(UTF-8 多字节)的响应必须在 Buffer 层解码, 按字符 slice 会错位
function parseRawResponse(buf: Buffer): RawResponse {
  const headerEnd = buf.indexOf('\r\n\r\n')
  const head = (headerEnd === -1 ? buf : buf.subarray(0, headerEnd)).toString('utf-8')
  const rawBody = headerEnd === -1 ? Buffer.alloc(0) : buf.subarray(headerEnd + 4)
  const [statusLine = '', ...headerLines] = head.split('\r\n')
  const status = Number(statusLine.split(' ')[1])
  const headers: Record<string, string> = {}
  for (const h of headerLines) {
    const i = h.indexOf(':')
    if (i > 0) headers[h.slice(0, i).trim().toLowerCase()] = h.slice(i + 1).trim()
  }
  let bodyBuf = rawBody
  if (String(headers['transfer-encoding'] ?? '').includes('chunked')) {
    const out: Buffer[] = []
    let rest = rawBody
    while (rest.length > 0) {
      const i = rest.indexOf('\r\n')
      if (i === -1) break
      const size = parseInt(rest.subarray(0, i).toString('utf-8').split(';')[0].trim(), 16)
      if (!Number.isFinite(size) || size <= 0) break
      out.push(rest.subarray(i + 2, i + 2 + size))
      rest = rest.subarray(i + 2 + size + 2)
    }
    bodyBuf = Buffer.concat(out)
  }
  return { status, headers, body: bodyBuf.toString('utf-8') }
}

function rawRequest(payload: string): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () => sock.write(payload))
    const chunks: Buffer[] = []
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('raw request timeout')) }, 5000)
    sock.on('data', (d) => { chunks.push(Buffer.isBuffer(d) ? d : Buffer.from(d)) })
    sock.on('close', () => { clearTimeout(timer); resolve(parseRawResponse(Buffer.concat(chunks))) })
    sock.on('error', (e) => { clearTimeout(timer); reject(e) })
  })
}

interface HttpResult { status: number; headers: http.IncomingHttpHeaders; body: Record<string, any> | string }

function httpRequest(
  method: string,
  urlPath: string,
  headers: Record<string, string> = {},
  body?: string,
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, (res) => {
      let data = ''
      res.setEncoding('utf-8')
      res.on('data', (d) => { data += d })
      res.on('end', () => {
        let parsed: HttpResult['body'] = data
        try { parsed = JSON.parse(data) } catch { /* 非 JSON 原样返回 */ }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: parsed })
      })
    })
    req.on('error', reject)
    req.setTimeout(5000, () => { req.destroy(new Error('http request timeout')) })
    if (body !== undefined) req.write(body)
    req.end()
  })
}

const executeBody = (operation: string, params: Record<string, unknown> = {}) =>
  JSON.stringify({ operation, params, timestamp: Date.now() })

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` })

describe('A 请求行/Host 解析对抗 (inc-152 修复钉子)', () => {
  it('A1 空 Host 头 → 400 INVALID_REQUEST, 不进全局 uncaughtException 通道', async () => {
    const r = await rawRequest('GET /health HTTP/1.1\r\nHost: \r\nConnection: close\r\n\r\n')
    expect(r.status).toBe(400)
    expect(JSON.parse(r.body).errorCode).toBe('INVALID_REQUEST')
  })

  it('A2 含空格 Host 头 → 400 INVALID_REQUEST', async () => {
    const r = await rawRequest('GET /health HTTP/1.1\r\nHost: foo bar\r\nConnection: close\r\n\r\n')
    expect(r.status).toBe(400)
    expect(JSON.parse(r.body).errorCode).toBe('INVALID_REQUEST')
  })

  it('A3 绝对形态空 authority (GET http://) → 400 INVALID_REQUEST', async () => {
    const r = await rawRequest('GET http:// HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n')
    expect(r.status).toBe(400)
    expect(JSON.parse(r.body).errorCode).toBe('INVALID_REQUEST')
  })

  it('A4 正常请求无回归 → 200', async () => {
    const r = await rawRequest('GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n')
    expect(r.status).toBe(200)
    expect(JSON.parse(r.body).success).toBe(true)
  })

  it('A5 HTTP/1.0 无 Host 头可解析 (base http://undefined) → 200 无回归', async () => {
    const r = await rawRequest('GET /health HTTP/1.0\r\n\r\n')
    expect(r.status).toBe(200)
  })
})

describe('B token 鉴权通道矩阵', () => {
  it('B1 无鉴权头 → 401 UNAUTHORIZED + WWW-Authenticate', async () => {
    const r = await httpRequest('POST', '/execute', { 'Content-Type': 'application/json' }, executeBody('run_command'))
    expect(r.status).toBe(401)
    expect((r.body as any).errorCode).toBe('UNAUTHORIZED')
    expect(r.headers['www-authenticate']).toContain('Bearer')
  })

  it('B2 错长 token (63 位) → 401', async () => {
    const r = await httpRequest('POST', '/execute', { 'Content-Type': 'application/json', ...bearer('a'.repeat(63)) }, executeBody('run_command'))
    expect(r.status).toBe(401)
  })

  it('B3 错内容 token (64 位首字符翻转) → 401', async () => {
    const wrong = token[0] === '0' ? '1' + token.slice(1) : '0' + token.slice(1)
    const r = await httpRequest('POST', '/execute', { 'Content-Type': 'application/json', ...bearer(wrong) }, executeBody('run_command'))
    expect(r.status).toBe(401)
  })

  it('B4 有效 token + run_command → 403 PERMISSION_DENIED (safe 集 shell=none, 权限层先拒、网关未触达)', async () => {
    const r = await httpRequest('POST', '/execute', { 'Content-Type': 'application/json', ...bearer(token) }, executeBody('run_command', { command: 'node', args: ['-v'] }))
    expect(r.status).toBe(403)
    expect((r.body as any).errorCode).toBe('PERMISSION_DENIED')
  })

  it('B5 X-OpenClaw-Token 自定义头通道 → 鉴权通过 (403 权限层)', async () => {
    const r = await httpRequest('POST', '/execute', { 'Content-Type': 'application/json', 'X-OpenClaw-Token': token }, executeBody('run_command'))
    expect(r.status).toBe(403)
    expect((r.body as any).errorCode).toBe('PERMISSION_DENIED')
  })

  it('B6 Basic 方案不视为 bearer → 401', async () => {
    const r = await httpRequest('POST', '/execute', { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from('u:p').toString('base64') }, executeBody('run_command'))
    expect(r.status).toBe(401)
  })

  it('B7 scheme 小写 bearer 亦通过 (RFC 7235 大小写不敏感) → 403', async () => {
    const r = await httpRequest('POST', '/execute', { 'Content-Type': 'application/json', Authorization: `bearer ${token}` }, executeBody('run_command'))
    expect(r.status).toBe(403)
  })

  it('B8 /health 豁免鉴权 → 200', async () => {
    const r = await httpRequest('GET', '/health')
    expect(r.status).toBe(200)
  })
})

describe('C CORS origin 匹配矩阵', () => {
  it('C1 白名单 origin → ACAO 回声 + Vary, 永不为 *', async () => {
    const r = await httpRequest('GET', '/health', { Origin: 'http://127.0.0.1' })
    expect(r.status).toBe(200)
    expect(r.headers['access-control-allow-origin']).toBe('http://127.0.0.1')
    expect(String(r.headers['vary'])).toContain('Origin')
  })

  it('C2 未知 origin → 403 CORS_DENIED 且不回 ACAO', async () => {
    const r = await httpRequest('GET', '/health', { Origin: 'http://evil.com' })
    expect(r.status).toBe(403)
    expect((r.body as any).errorCode).toBe('CORS_DENIED')
    expect(r.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('C3 前缀伪造 origin (127.0.0.1.evil.com) → 403 (非 :// 结尾条目不做前缀匹配)', async () => {
    const r = await httpRequest('GET', '/health', { Origin: 'http://127.0.0.1.evil.com' })
    expect(r.status).toBe(403)
    expect(r.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('C4 file:// 前缀条目 → 放行回声', async () => {
    const r = await httpRequest('GET', '/health', { Origin: 'file://' })
    expect(r.status).toBe(200)
    expect(r.headers['access-control-allow-origin']).toBe('file://')
  })

  it('C5 OPTIONS 预检: 白名单 200 回声, 未知 403 无 ACAO', async () => {
    const ok = await httpRequest('OPTIONS', '/execute', { Origin: 'http://localhost:5173' })
    expect(ok.status).toBe(200)
    expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:5173')
    const bad = await httpRequest('OPTIONS', '/execute', { Origin: 'http://evil.com' })
    expect(bad.status).toBe(403)
    expect(bad.headers['access-control-allow-origin']).toBeUndefined()
  })

  it('C6 null origin (沙箱 iframe) → 403', async () => {
    const r = await httpRequest('GET', '/health', { Origin: 'null' })
    expect(r.status).toBe(403)
  })
})

describe('D 路由与方法分派', () => {
  it('D1 GET /execute → 404 NOT_FOUND (方法不匹配, 鉴权通过后)', async () => {
    const r = await httpRequest('GET', '/execute', bearer(token))
    expect(r.status).toBe(404)
    expect((r.body as any).errorCode).toBe('NOT_FOUND')
  })

  it('D2 POST /health → 404', async () => {
    const r = await httpRequest('POST', '/health', { 'Content-Type': 'application/json' }, '{}')
    expect(r.status).toBe(404)
  })

  it('D3 未知路径 → 404 NOT_FOUND (鉴权通过后)', async () => {
    const r = await httpRequest('GET', '/nope', bearer(token))
    expect(r.status).toBe(404)
    expect((r.body as any).errorCode).toBe('NOT_FOUND')
  })

  it('D4 点段规范化先于鉴权与路由: /health/../health 豁免, /x/../execute 无 token 401', async () => {
    const health = await httpRequest('GET', '/health/../health')
    expect(health.status).toBe(200)
    const exec = await httpRequest('POST', '/x/../execute', { 'Content-Type': 'application/json' }, executeBody('run_command'))
    expect(exec.status).toBe(401)
  })

  it('D5 绝对形态目标按 pathname 路由 → 200', async () => {
    const r = await rawRequest(`GET http://127.0.0.1:${port}/health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`)
    expect(r.status).toBe(200)
  })
})

describe('E permission-check 输入对抗 (持有效 token)', () => {
  const check = (body: Record<string, unknown>) =>
    httpRequest('POST', '/permission-check', { 'Content-Type': 'application/json', ...bearer(token) }, JSON.stringify(body))

  it('E1 安全模式 shell=none → allowed:false (已禁用)', async () => {
    const r = await check({ category: 'shell', action: 'execute' })
    expect(r.status).toBe(200)
    expect((r.body as any).data.allowed).toBe(false)
  })

  it('E2 原型链类别 __proto__ 不授予 → allowed:false (未找到规则)', async () => {
    const r = await check({ category: '__proto__', action: 'read' })
    expect(r.status).toBe(200)
    expect((r.body as any).data.allowed).toBe(false)
  })

  it('E3 原型链类别 constructor 不授予 → allowed:false', async () => {
    const r = await check({ category: 'constructor', action: 'read' })
    expect(r.status).toBe(200)
    expect((r.body as any).data.allowed).toBe(false)
  })

  it('E4 安全模式 filesystem read → allowed:true (正常允许面)', async () => {
    const r = await check({ category: 'filesystem', action: 'read' })
    expect(r.status).toBe(200)
    expect((r.body as any).data.allowed).toBe(true)
  })

  it('E5 缺失/非字符串 action 与 category → 400 INVALID_PERMISSION_REQUEST', async () => {
    const noAction = await check({ category: 'filesystem' })
    expect(noAction.status).toBe(400)
    expect((noAction.body as any).errorCode).toBe('INVALID_PERMISSION_REQUEST')
    const badCategory = await check({ category: 42, action: 'read' })
    expect(badCategory.status).toBe(400)
  })
})

describe('F token 文件加载对抗', () => {
  it('F1 全新文件生成 64-hex token 且跨实例持久', async () => {
    const f = path.join(TOKEN_DIR, 'f1-token.json')
    const s1 = await constructServer(f)
    const t1 = s1.getAuthToken() ?? ''
    expect(t1).toMatch(/^[a-f0-9]{64}$/)
    expect(fs.existsSync(f)).toBe(true)
    const s2 = await constructServer(f)
    expect(s2.getAuthToken()).toBe(t1)
  })

  it('F2 垃圾文件 → 重新生成合规 token (fail-closed)', async () => {
    const f = path.join(TOKEN_DIR, 'f2-token.json')
    fs.writeFileSync(f, 'this-is-not-json{{{', 'utf-8')
    const s = await constructServer(f)
    const t = s.getAuthToken() ?? ''
    expect(t).toMatch(/^[a-f0-9]{64}$/)
    expect(t).not.toBe('this-is-not-json{{{')
  })

  it('F3 明文投毒文件携带攻击者自选 token → 拒绝使用, 重新生成', async () => {
    const f = path.join(TOKEN_DIR, 'f3-token.json')
    const attacker = 'b'.repeat(64)
    fs.writeFileSync(f, JSON.stringify({ token: attacker, generatedAt: 1 }), 'utf-8')
    const s = await constructServer(f)
    const t = s.getAuthToken() ?? ''
    expect(t).toMatch(/^[a-f0-9]{64}$/)
    expect(t).not.toBe(attacker)
  })

  it('F4 加密形态坏形状 (大写 token) → 形状分支拒绝, 重新生成', async () => {
    // XOR 方案镜像 tests/unit/electron-setup.ts 的全局 safeStorage mock
    const KEY = 0x5a
    const xor = (buf: Uint8Array) => new Uint8Array(buf.map((b, i) => b ^ KEY ^ i))
    const f = path.join(TOKEN_DIR, 'f4-token.json')
    const bad = 'C'.repeat(64)
    fs.writeFileSync(f, Buffer.from(xor(Buffer.from(JSON.stringify({ token: bad, generatedAt: 1 }), 'utf-8'))).toString('base64'), 'utf-8')
    const s = await constructServer(f)
    const t = s.getAuthToken() ?? ''
    expect(t).toMatch(/^[a-f0-9]{64}$/)
    expect(t).not.toBe(bad)
  })
})
