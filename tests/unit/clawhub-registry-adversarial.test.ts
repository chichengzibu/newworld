/**
 * New World - 私有技能仓库 (ClawHub registry) 响应对抗矩阵 (inc-193,攻击面目录缺口总账 #2)
 *
 * 【威胁模型】registry 的 index.json 与 zip 下载响应是攻击者可控制数据:
 * 恶意/被入侵的 registry 托管方、被配错指向的 registry 基址、传输层降级,
 * 都能给客户端喂任意响应。index.json 本身不签名(只有 zip 签名),索引与
 * 撤销标志/版本号/下载地址同一信任级(inc-85 已入账),客户端必须对全部
 * 响应形态 fail-closed。
 *
 * 【钉住什么】
 * A 组:索引形态对抗 —— 坏 JSON/根节点数组/条目非对象/条目数上限边界/
 *   【inc-193】不安全 id 形态(路径遍历族,安装临时文件名拼接面)/zipUrl
 *   协议与凭据对抗/tags 预算/revoked 畸形值族/__proto__ 污染不泄漏/trim。
 * B 组:registry 基址对抗 —— 裸用户名凭据/hash 与 search 剥离/非字符串与
 *   空值/javascript: 与 data: 协议。
 * C 组:Ed25519 验签 fail-closed —— 真密钥对往返/垃圾公钥/垃圾签名/
 *   形状合法但伪造的签名,全部不抛出。
 * D 组:传输层响应防御(httpGet,经 vi.mock('node:https') 拦截)——
 *   content-length 提前拒绝/流式字节预算超限与恰好上限边界/重定向降级
 *   拒绝/重定向洪泛上限/错误状态码/直接非 HTTPS 目标。
 * E 组:安装链 —— 【inc-193】不安全 id 索引在归一层拒绝且 zip 从未被请求/
 *   合法签名端到端安装,临时文件containment 在 clawhub-tmp 内。
 *
 * 【诚实边界】index.json 不签名是既定信任模型:索引只在「HTTPS + registry
 * 来源受用户控制」下被信任,与撤销标志同信任级;本矩阵不改变该模型,只钉住
 * 客户端对对抗响应的 fail-closed 行为。「形状合法但内容恶意」的技能属语义级
 * 威胁,控制面是签名信任链与上架审核门,不在响应解析层。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import * as path from 'node:path'
import * as crypto from 'node:crypto'

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }))
vi.mock('node:https', () => ({
  request: (...args: unknown[]) => requestMock(...args),
  default: { request: (...args: unknown[]) => requestMock(...args) },
}))

import {
  ClawHubRegistry,
  normalizeRegistryBaseUrl,
  normalizeRegistryIndex,
  verifyEd25519,
} from '../../electron/skill/ClawHubRegistry'
import { SkillLoader } from '../../electron/skill/SkillLoader'
import { getHost } from '../../electron/platform/runtime'

const SIGNATURE = 'a'.repeat(128)

function rawIndex(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    registry: 'team-registry',
    version: 1,
    updatedAt: 1_800_000_000_000,
    skills: [{
      id: 'pdf-tools',
      name: 'PDF Tools',
      description: 'Process PDF files',
      version: '1.2.0',
      author: 'team',
      category: 'document',
      tags: ['pdf'],
      zipUrl: 'pdf-tools-1.2.0.zip',
      signature: SIGNATURE,
      ...overrides,
    }],
  }
}

const createdRes: any[] = []

function fakeRes(statusCode: number, headers: Record<string, string> = {}) {
  const res = new EventEmitter() as any
  res.statusCode = statusCode
  res.headers = headers
  res.resume = vi.fn()
  res.destroy = vi.fn()
  createdRes.push(res)
  return res
}

/**
 * 打桩 https.request:end() 时同步调用响应回调(与生产在回调内注册 data/end
 * 处理器的时序一致),data/end 事件经微任务异步发出;每次调用的 res 记录在
 * createdRes 供断言 resume/destroy。
 */
function stubResponse(opts: {
  statusCode?: number
  headers?: Record<string, string>
  chunks?: Buffer[]
  emitEnd?: boolean
}) {
  requestMock.mockImplementation((_url: unknown, _opts: unknown, cb: (res: any) => void) => {
    const res = fakeRes(opts.statusCode ?? 200, opts.headers ?? {})
    const req = new EventEmitter() as any
    req.destroy = vi.fn()
    req.setTimeout = vi.fn()
    req.end = vi.fn(() => {
      cb(res)
      queueMicrotask(() => {
        for (const c of opts.chunks ?? []) res.emit('data', c)
        if (opts.emitEnd !== false) res.emit('end')
      })
    })
    return req
  })
}

/** 重定向打桩:第 idx 次调用返回 302 + location(idx)。 */
function stubRedirects(location: (idx: number) => string) {
  let call = 0
  requestMock.mockImplementation((_url: unknown, _opts: unknown, cb: (res: any) => void) => {
    const idx = call++
    const res = fakeRes(302, { location: location(idx) })
    const req = new EventEmitter() as any
    req.destroy = vi.fn()
    req.setTimeout = vi.fn()
    req.end = vi.fn(() => { cb(res) })
    return req
  })
}

function manyEntries(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    id: 'skill-' + i,
    name: 'S' + i,
    version: '1.0.0',
    zipUrl: 's.zip',
    signature: SIGNATURE,
  }))
}

describe('私有技能仓库响应对抗矩阵 (inc-193)', () => {
  beforeEach(() => {
    requestMock.mockReset()
    createdRes.length = 0
    delete process.env.NW_CLAWHUB_REGISTRY
    delete process.env.NW_CLAWHUB_PUBKEY
  })

  afterEach(() => {
    delete process.env.NW_CLAWHUB_REGISTRY
    delete process.env.NW_CLAWHUB_PUBKEY
    vi.restoreAllMocks()
  })

  describe('A 组:索引形态对抗 (normalizeRegistryIndex)', () => {
    it('A1 坏 JSON 字符串 → invalid_index', () => {
      expect(normalizeRegistryIndex('{"skills": [', 'https://h.example')).toMatchObject({
        success: false,
        code: 'invalid_index',
      })
      expect(normalizeRegistryIndex('not json at all', 'https://h.example')).toMatchObject({
        success: false,
        code: 'invalid_index',
      })
    })

    it('A2 根节点是数组 → invalid_index', () => {
      expect(normalizeRegistryIndex([1, 2, 3], 'https://h.example')).toMatchObject({
        success: false,
        code: 'invalid_index',
      })
    })

    it('A3 skills 条目非对象(null/字符串/数组)→ invalid_index', () => {
      for (const bad of [null, 'skill', [1]]) {
        const idx = rawIndex()
        ;(idx.skills as unknown[]) = [bad]
        expect(normalizeRegistryIndex(idx, 'https://h.example')).toMatchObject({
          success: false,
          code: 'invalid_index',
        })
      }
    })

    it('A4 条目数上限:5000 通过、5001 拒绝', () => {
      const ok = rawIndex()
      ok.skills = manyEntries(5000)
      expect(normalizeRegistryIndex(ok, 'https://h.example').success).toBe(true)
      const over = rawIndex()
      over.skills = manyEntries(5001)
      expect(normalizeRegistryIndex(over, 'https://h.example')).toMatchObject({
        success: false,
        code: 'invalid_index',
      })
    })

    it('A5 【inc-193】不安全 id 形态全部拒绝 —— 路径遍历族钉死', () => {
      const evilIds = [
        '../../evil',
        '..\\..\\windows\\temp\\x',
        '.hidden',
        '-dash-start',
        'sp ace',
        'x'.repeat(65),
        'ünïcode',
        'tab\tid',
      ]
      for (const evil of evilIds) {
        const r = normalizeRegistryIndex(rawIndex({ id: evil }), 'https://h.example')
        expect(r.success, 'id 应被拒绝: ' + JSON.stringify(evil)).toBe(false)
        if (r.success) continue
        expect(r.code).toBe('invalid_index')
        expect(r.error).toContain('不安全')
      }
      const goodIds = ['pdf-tools', 'a', 'A1.b_c-d', 'y'.repeat(64)]
      for (const good of goodIds) {
        expect(normalizeRegistryIndex(rawIndex({ id: good }), 'https://h.example').success,
          '合法 id 应通过: ' + good).toBe(true)
      }
    })

    it('A6 zipUrl 协议与凭据对抗: http/file/ftp/带凭据 https 全部拒绝', () => {
      const badUrls = [
        'http://h.example/x.zip',
        'https://user:pass@h.example/x.zip',
        'https://user@h.example/x.zip',
        'file:///etc/x.zip',
        'ftp://h.example/x.zip',
      ]
      for (const u of badUrls) {
        expect(normalizeRegistryIndex(rawIndex({ zipUrl: u }), 'https://h.example'),
          '应拒绝: ' + u).toMatchObject({ success: false, code: 'invalid_index' })
      }
    })

    it('A7 tags:非数组归空、超 100 截断', () => {
      for (const bad of ['not-array', 42, null]) {
        const r = normalizeRegistryIndex(rawIndex({ tags: bad }), 'https://h.example')
        expect(r.success).toBe(true)
        if (r.success) expect(r.index.skills[0].tags).toEqual([])
      }
      const many = Array.from({ length: 150 }, (_, i) => 't' + i)
      const r = normalizeRegistryIndex(rawIndex({ tags: many }), 'https://h.example')
      expect(r.success).toBe(true)
      if (r.success) {
        expect(r.index.skills[0].tags).toHaveLength(100)
        expect(r.index.skills[0].tags[0]).toBe('t0')
      }
    })

    it('A8 revoked 畸形值族按未撤销处理,不拒整份索引', () => {
      for (const bad of [1, 'true', {}, null, []]) {
        const r = normalizeRegistryIndex(rawIndex({ revoked: bad }), 'https://h.example')
        expect(r.success, 'revoked=' + JSON.stringify(bad)).toBe(true)
        if (r.success) {
          expect(r.index.skills[0].revoked).toBeUndefined()
          expect('revoked' in r.index.skills[0]).toBe(false)
        }
      }
    })

    it('A9 __proto__ 污染字段不泄漏到归一输出', () => {
      const poison = '{"registry":"t","version":1,"updatedAt":0,"skills":[{"id":"pdf-tools",'
        + '"name":"P","version":"1.0.0","signature":"' + SIGNATURE + '","zipUrl":"p.zip",'
        + '"__proto__":{"polluted":true}}]}'
      const r = normalizeRegistryIndex(poison, 'https://h.example')
      expect(r.success).toBe(true)
      if (!r.success) return
      expect(Object.prototype.hasOwnProperty.call(r.index.skills[0], 'polluted')).toBe(false)
      expect(({} as any).polluted).toBeUndefined()
    })

    it('A10 id/name/version trim 后判缺失;空白 name 拒绝', () => {
      const trimmed = normalizeRegistryIndex(rawIndex({ id: '  pdf-tools  ' }), 'https://h.example')
      expect(trimmed.success).toBe(true)
      if (trimmed.success) expect(trimmed.index.skills[0].id).toBe('pdf-tools')
      expect(normalizeRegistryIndex(rawIndex({ name: '   ' }), 'https://h.example')).toMatchObject({
        success: false,
        code: 'invalid_index',
      })
    })
  })

  describe('B 组:registry 基址对抗 (normalizeRegistryBaseUrl)', () => {
    it('B1 裸用户名凭据拒绝', () => {
      expect(normalizeRegistryBaseUrl('https://user@skills.example.com/p')).toBeNull()
    })

    it('B2 hash 与 search 剥离、尾斜杠收敛', () => {
      expect(normalizeRegistryBaseUrl('https://skills.example.com/p#frag'))
        .toBe('https://skills.example.com/p')
      expect(normalizeRegistryBaseUrl('https://skills.example.com/p?x=1'))
        .toBe('https://skills.example.com/p')
    })

    it('B3 非字符串与空值拒绝', () => {
      for (const bad of [null, 42, {}, '', '   ']) {
        expect(normalizeRegistryBaseUrl(bad as unknown)).toBeNull()
      }
    })

    it('B4 javascript:/data: 协议拒绝', () => {
      expect(normalizeRegistryBaseUrl('javascript:alert(1)')).toBeNull()
      expect(normalizeRegistryBaseUrl('data:text/html,x')).toBeNull()
    })
  })

  describe('C 组:Ed25519 验签 fail-closed (verifyEd25519)', () => {
    it('C1 真密钥对往返:合法签名通过、篡改内容拒绝', () => {
      const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
      const pubHex = publicKey.export({ type: 'spki', format: 'der' }).toString('hex')
      const content = Buffer.from('skill-zip-bytes')
      const sig = crypto.sign(null, content, privateKey)
      expect(verifyEd25519(content, sig.toString('hex'), pubHex)).toBe(true)
      const tampered = Buffer.from('skill-zip-bytesX')
      expect(verifyEd25519(tampered, sig.toString('hex'), pubHex)).toBe(false)
    })

    it('C2 垃圾公钥一律拒绝不抛出', () => {
      for (const badPub of ['zz', '', '302a', 'ff'.repeat(20)]) {
        expect(verifyEd25519(Buffer.from('x'), SIGNATURE, badPub)).toBe(false)
      }
    })

    it('C3 垃圾签名一律拒绝不抛出', () => {
      const { publicKey } = crypto.generateKeyPairSync('ed25519')
      const pubHex = publicKey.export({ type: 'spki', format: 'der' }).toString('hex')
      for (const badSig of ['zz', '', 'ab cd']) {
        expect(verifyEd25519(Buffer.from('x'), badSig, pubHex)).toBe(false)
      }
    })

    it('C4 形状合法但伪造的签名拒绝', () => {
      const { publicKey } = crypto.generateKeyPairSync('ed25519')
      const pubHex = publicKey.export({ type: 'spki', format: 'der' }).toString('hex')
      const forged = crypto.randomBytes(64).toString('hex')
      expect(verifyEd25519(Buffer.from('x'), forged, pubHex)).toBe(false)
    })
  })

  describe('D 组:传输层响应防御 (httpGet)', () => {
    it('D1 content-length 超预算提前拒绝,身体不读', async () => {
      const reg = ClawHubRegistry.getInstance() as any
      stubResponse({ statusCode: 200, headers: { 'content-length': '99999' }, emitEnd: false })
      const err = await reg.httpGet('https://h.example/index.json', false, 1024)
        .then(() => null)
        .catch((e: Error) => e)
      expect(err).toBeInstanceOf(Error)
      expect((err as any).code).toBe('response_too_large')
      expect((err as Error).message).toContain('响应超过 1024 bytes')
      expect(createdRes[0].resume).toHaveBeenCalled()
      expect(requestMock).toHaveBeenCalledTimes(1)
    })

    it('D2 流式身体超预算拒绝并 destroy', async () => {
      const reg = ClawHubRegistry.getInstance() as any
      stubResponse({
        statusCode: 200,
        chunks: [Buffer.alloc(8, 1), Buffer.alloc(8, 2)],
        emitEnd: false,
      })
      const err = await reg.httpGet('https://h.example/pkg.zip', true, 10)
        .then(() => null)
        .catch((e: Error) => e)
      expect(err).toBeInstanceOf(Error)
      expect((err as any).code).toBe('response_too_large')
      expect(createdRes[0].destroy).toHaveBeenCalled()
    })

    it('D2b 恰好上限通过,asBuffer 返回完整 Buffer', async () => {
      const reg = ClawHubRegistry.getInstance() as any
      stubResponse({
        statusCode: 200,
        chunks: [Buffer.alloc(5, 7), Buffer.alloc(5, 9)],
      })
      const buf = await reg.httpGet('https://h.example/pkg.zip', true, 10)
      expect(Buffer.isBuffer(buf)).toBe(true)
      expect(buf).toHaveLength(10)
      expect(createdRes[0].destroy).not.toHaveBeenCalled()
    })

    it('D3 重定向降级到 http 拒绝', async () => {
      const reg = ClawHubRegistry.getInstance() as any
      stubRedirects(() => 'http://evil.example/x')
      const err = await reg.httpGet('https://h.example/index.json', false, 1024)
        .then(() => null)
        .catch((e: Error) => e)
      expect(err).toBeInstanceOf(Error)
      expect((err as any).code).toBe('https_required')
      expect(requestMock).toHaveBeenCalledTimes(1)
    })

    it('D4 重定向洪泛:最多 5 跳后拒绝', async () => {
      const reg = ClawHubRegistry.getInstance() as any
      stubRedirects(() => 'https://h.example/loop')
      const err = await reg.httpGet('https://h.example/index.json', false, 1024)
        .then(() => null)
        .catch((e: Error) => e)
      expect(err).toBeInstanceOf(Error)
      expect((err as Error).message).toContain('重定向次数过多')
      expect(requestMock).toHaveBeenCalledTimes(5)
    })

    it('D5 错误状态码失败', async () => {
      const reg = ClawHubRegistry.getInstance() as any
      stubResponse({ statusCode: 500, emitEnd: false })
      const err = await reg.httpGet('https://h.example/index.json', false, 1024)
        .then(() => null)
        .catch((e: Error) => e)
      expect(err).toBeInstanceOf(Error)
      expect((err as Error).message).toContain('HTTP 500')
    })

    it('D6 直接非 HTTPS 目标在发请求前拒绝', async () => {
      const reg = ClawHubRegistry.getInstance() as any
      const err = await reg.httpGet('http://h.example/index.json', false, 1024)
        .then(() => null)
        .catch((e: Error) => e)
      expect(err).toBeInstanceOf(Error)
      expect((err as any).code).toBe('https_required')
      expect(requestMock).not.toHaveBeenCalled()
    })
  })

  describe('E 组:安装链对抗', () => {
    it('E1 【inc-193】不安全 id 索引在归一层拒绝,zip 从未被请求', async () => {
      process.env.NW_CLAWHUB_REGISTRY = 'https://registry.example.com/team'
      const reg = ClawHubRegistry.getInstance() as any
      const evilIndex = JSON.stringify(rawIndex({ id: '../../evil' }))
      const requested: string[] = []
      const spy = vi.spyOn(reg, 'httpGet').mockImplementation(async (url: string) => {
        requested.push(String(url))
        return evilIndex
      })
      const list = await reg.listResult()
      expect(list.success).toBe(false)
      expect(list.code).toBe('invalid_index')
      const r = await reg.install('pdf-tools')
      expect(r.success).toBe(false)
      expect(r.error).toContain('不安全')
      // 关键:两次调用都只请求了 index.json,zip 下载从未发生
      expect(requested).toHaveLength(2)
      for (const u of requested) expect(u.endsWith('index.json')).toBe(true)
      spy.mockRestore()
    })

    it('E2 合法签名端到端:安装成功且临时文件 containment 在 clawhub-tmp 内', async () => {
      const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
      const pubHex = publicKey.export({ type: 'spki', format: 'der' }).toString('hex')
      const zipBytes = Buffer.from('fake-zip-bytes-for-inc193')
      const sigHex = crypto.sign(null, zipBytes, privateKey).toString('hex')
      process.env.NW_CLAWHUB_REGISTRY = 'https://registry.example.com/team'
      process.env.NW_CLAWHUB_PUBKEY = pubHex
      const reg = ClawHubRegistry.getInstance() as any
      const spy = vi.spyOn(reg, 'httpGet').mockImplementation(
        async (url: string, _asBuffer: boolean, _maxBytes: number) => {
          return String(url).endsWith('index.json')
            ? JSON.stringify(rawIndex({ signature: sigHex }))
            : zipBytes
        },
      )
      const importSpy = vi.spyOn(SkillLoader.getInstance(), 'importSkillFromZip')
        .mockResolvedValue({ success: true, skillId: 'imported_pdf_tools_1' } as any)
      const r = await reg.install('pdf-tools')
      expect(r.success).toBe(true)
      expect(importSpy).toHaveBeenCalledTimes(1)
      const tmpPath = importSpy.mock.calls[0][0] as string
      const tmpDir = path.join(getHost().getPath('userData'), 'clawhub-tmp')
      expect(path.dirname(tmpPath)).toBe(tmpDir)
      expect(path.basename(tmpPath)).toMatch(/^pdf-tools-\d+\.zip$/)
      spy.mockRestore()
      importSpy.mockRestore()
    })
  })
})
