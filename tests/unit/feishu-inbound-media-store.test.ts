/**
 * inc-322: FeishuInboundMediaStore 测试 —— tenant_access_token 铸造 + 下载编排 + 落盘
 * (openclaw client.ts 凭证缓存 + media.ts saveMessageResourceFeishu 融合等价)
 *
 * 锁住红线:
 *  ① token 铸造(成功缓存 / code!=0 → null / HTTP !ok → null / 凭证缺位不请求 /
 *     appId 变更 → 重铸 / 并发去重 / expire 提前刷新窗口重铸);
 *  ② resolveResources 降级(messageId 缺位/无效 → 键事实; token 失败 → 键事实; 空事实 → 原样);
 *  ③ 真实 fetcher(URL / Authorization / type 参数; Content-Length 预检; HTTP 错误附 status);
 *  ④ 落盘(目录结构; 文件名守卫; 兜底名; 内容正确);
 *  ⑤ 双域(feishu/lark URL 域); 502 file → media 重试。
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  FeishuInboundMediaStore,
  FEISHU_INBOUND_MEDIA_MAX_BYTES,
  type FeishuInboundMediaStoreOptions,
} from '../../electron/channel/FeishuInboundMediaStore'
import type { InboundMediaInfo } from '../../electron/contracts/types'

const tmpRoots: string[] = []
function makeTmpRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-feishu-media-'))
  tmpRoots.push(dir)
  return dir
}
afterEach(() => {
  while (tmpRoots.length > 0) {
    const dir = tmpRoots.pop()
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  }
})

interface StubResponseInit {
  status?: number
  headers?: Record<string, string>
  body?: Buffer
  json?: unknown
}
type StubRouteSync = StubResponseInit | (() => StubResponseInit | Promise<StubResponseInit>)
type StubResourceRoute = StubResponseInit | ((url: string, init?: RequestInit) => StubResponseInit | Promise<StubResponseInit>)

function makeResponse(init: StubResponseInit = {}) {
  const status = init.status ?? 200
  const headers = init.headers ?? {}
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => {
        const key = name.toLowerCase()
        for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === key) return v
        return null
      },
      forEach: (cb: (value: string, key: string) => void) => {
        for (const [k, v] of Object.entries(headers)) cb(v, k)
      },
    },
    arrayBuffer: async () => init.body ?? Buffer.alloc(0),
    json: async () => init.json ?? {},
  }
}

function makeFetch(routes: { token?: StubRouteSync; resource?: StubResourceRoute } = {}): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('tenant_access_token')) {
      const route = typeof routes.token === 'function' ? await routes.token() : routes.token
      return makeResponse(route ?? { json: { code: 0, tenant_access_token: 't-1', expire: 7200 } })
    }
    const route = typeof routes.resource === 'function' ? await routes.resource(url, init) : routes.resource
    return makeResponse(route ?? { body: Buffer.from('ok') })
  }) as unknown as typeof fetch
}

function makeStore(overrides: Partial<FeishuInboundMediaStoreOptions> = {}): FeishuInboundMediaStore {
  return new FeishuInboundMediaStore({
    getCredentials: () => ({ appId: 'cli_1', appSecret: 'secret_1' }),
    mediaRoot: makeTmpRoot(),
    fetchImpl: makeFetch(),
    ...overrides,
  })
}

describe('FeishuInboundMediaStore —— tenant_access_token 铸造(openclaw clientCache 凭证纪律等价)', () => {
  it('铸造成功 → 缓存命中, 二次调用不再请求', async () => {
    let tokenCalls = 0
    const store = makeStore({
      fetchImpl: makeFetch({
        token: () => {
          tokenCalls += 1
          return { json: { code: 0, tenant_access_token: 't-1', expire: 7200 } }
        },
      }),
    })
    expect(await store.getAccessToken()).toBe('t-1')
    expect(await store.getAccessToken()).toBe('t-1')
    expect(tokenCalls).toBe(1)
  })

  it('code != 0 → null; HTTP !ok → null', async () => {
    const store1 = makeStore({ fetchImpl: makeFetch({ token: { json: { code: 1, msg: 'bad' } } }) })
    expect(await store1.getAccessToken()).toBeNull()
    const store2 = makeStore({ fetchImpl: makeFetch({ token: { status: 500, json: {} } }) })
    expect(await store2.getAccessToken()).toBeNull()
  })

  it('凭证缺位 → null(不触发请求)', async () => {
    let calls = 0
    const store = makeStore({
      getCredentials: () => undefined,
      fetchImpl: makeFetch({
        token: () => {
          calls += 1
          return { json: {} }
        },
      }),
    })
    expect(await store.getAccessToken()).toBeNull()
    expect(calls).toBe(0)
  })

  it('appId 变更 → 缓存丢弃重铸(openclaw clientCache 凭证核对等价)', async () => {
    let appId = 'cli_1'
    let tokenCalls = 0
    const store = makeStore({
      getCredentials: () => ({ appId, appSecret: 'secret_1' }),
      fetchImpl: makeFetch({
        token: () => {
          tokenCalls += 1
          return { json: { code: 0, tenant_access_token: 't-' + appId, expire: 7200 } }
        },
      }),
    })
    expect(await store.getAccessToken()).toBe('t-cli_1')
    appId = 'cli_2'
    expect(await store.getAccessToken()).toBe('t-cli_2')
    expect(tokenCalls).toBe(2)
  })

  it('并发 getAccessToken → 去重为一次铸造', async () => {
    let tokenCalls = 0
    const store = makeStore({
      fetchImpl: makeFetch({
        token: async () => {
          tokenCalls += 1
          await new Promise((resolve) => setTimeout(resolve, 10))
          return { json: { code: 0, tenant_access_token: 't-1', expire: 7200 } }
        },
      }),
    })
    const [a, b] = await Promise.all([store.getAccessToken(), store.getAccessToken()])
    expect(a).toBe('t-1')
    expect(b).toBe('t-1')
    expect(tokenCalls).toBe(1)
  })

  it('expire 到期(提前刷新窗口内) → 重铸', async () => {
    let tokenCalls = 0
    const store = makeStore({
      fetchImpl: makeFetch({
        token: () => {
          tokenCalls += 1
          return { json: { code: 0, tenant_access_token: 't-' + tokenCalls, expire: -1 } }
        },
      }),
    })
    expect(await store.getAccessToken()).toBe('t-1')
    expect(await store.getAccessToken()).toBe('t-2')
    expect(tokenCalls).toBe(2)
  })
})

describe('FeishuInboundMediaStore —— resolveResources 下载编排(inc-322 真实接线)', () => {
  const imageFacts = (): InboundMediaInfo[] => [{ kind: 'image', key: 'img_1' }]

  it('messageId 缺位/无效 → 键事实原样(不触发 token 请求)', async () => {
    let calls = 0
    const store = makeStore({
      fetchImpl: makeFetch({
        token: () => {
          calls += 1
          return { json: { code: 0, tenant_access_token: 't-1', expire: 7200 } }
        },
      }),
    })
    expect(await store.resolveResources({ facts: imageFacts() })).toEqual(imageFacts())
    expect(await store.resolveResources({ messageId: '../evil', facts: imageFacts() })).toEqual(imageFacts())
    expect(calls).toBe(0)
  })

  it('token 失败 → 键事实保留(诚实降级, 不抛)', async () => {
    const store = makeStore({ fetchImpl: makeFetch({ token: { json: { code: 1 } } }) })
    expect(await store.resolveResources({ messageId: 'om_1', facts: imageFacts() })).toEqual(imageFacts())
  })

  it('空事实 → 原样返回', async () => {
    const store = makeStore()
    expect(await store.resolveResources({ messageId: 'om_1', facts: [] })).toEqual([])
  })

  it('成功 → URL/Authorization/type 参数正确 + 落盘内容正确', async () => {
    const mediaRoot = makeTmpRoot()
    let resourceUrl = ''
    let resourceAuth = ''
    const store = makeStore({
      mediaRoot,
      fetchImpl: makeFetch({
        resource: (url, init) => {
          resourceUrl = url
          resourceAuth = String((init?.headers as Record<string, string> | undefined)?.Authorization ?? '')
          return {
            headers: { 'content-type': 'image/png' },
            body: Buffer.from('png-bytes'),
          }
        },
      }),
    })
    const facts = await store.resolveResources({ messageId: 'om_1', facts: imageFacts() })
    expect(facts).toHaveLength(1)
    expect(facts[0].contentType).toBe('image/png')
    expect(facts[0].path).toBeTruthy()
    expect(fs.readFileSync(facts[0].path as string, 'utf8')).toBe('png-bytes')
    expect(resourceUrl).toContain('open.feishu.cn')
    expect(resourceUrl).toContain('/open-apis/im/v1/messages/om_1/resources/img_1?type=image')
    expect(resourceAuth).toBe('Bearer t-1')
    expect((facts[0].path as string).startsWith(path.join(mediaRoot, 'om_1') + path.sep)).toBe(true)
  })

  it('落盘命名: 序号前缀 + 中文文件名保留', async () => {
    const mediaRoot = makeTmpRoot()
    const store = makeStore({
      mediaRoot,
      fetchImpl: makeFetch({
        resource: { headers: { 'content-type': 'image/png' }, body: Buffer.from('x') },
      }),
    })
    const facts = await store.resolveResources({
      messageId: 'om_9',
      facts: [{ kind: 'image', key: 'img_1', fileName: '报告.png' }],
    })
    expect(path.basename(facts[0].path as string)).toBe('1-报告.png')
    expect((facts[0].path as string).startsWith(path.join(mediaRoot, 'om_9') + path.sep)).toBe(true)
  })

  it('文件名守卫失败(斜杠) → 序号兜底名(不编造)', async () => {
    const mediaRoot = makeTmpRoot()
    const store = makeStore({
      mediaRoot,
      fetchImpl: makeFetch({
        resource: { headers: { 'content-type': 'application/octet-stream' }, body: Buffer.from('x') },
      }),
    })
    const facts = await store.resolveResources({
      messageId: 'om_8',
      facts: [{ kind: 'document', key: 'file_1', fileName: 'a/b.png' }],
    })
    expect(path.basename(facts[0].path as string)).toBe('1-resource-1')
  })

  it('Content-Length 超 maxBytes → 早拒, 事实保留', async () => {
    const store = makeStore({
      maxBytes: 1024,
      fetchImpl: makeFetch({
        resource: { headers: { 'content-length': '99999' }, body: Buffer.alloc(0) },
      }),
    })
    expect(await store.resolveResources({ messageId: 'om_1', facts: imageFacts() })).toEqual(imageFacts())
  })

  it('HTTP 错误 → 事实保留(status 附随)', async () => {
    const store = makeStore({
      fetchImpl: makeFetch({ resource: { status: 404, json: {} } }),
    })
    expect(await store.resolveResources({ messageId: 'om_1', facts: imageFacts() })).toEqual(imageFacts())
  })

  it('502 → media 端点重试成功(上游重试纪律)', async () => {
    const seenTypes: string[] = []
    const store = makeStore({
      fetchImpl: makeFetch({
        resource: (url) => {
          seenTypes.push(url.includes('type=media') ? 'media' : 'file')
          if (url.includes('type=media')) return { headers: { 'content-type': 'video/mp4' }, body: Buffer.from('v') }
          return { status: 502, json: {} }
        },
      }),
    })
    const facts = await store.resolveResources({
      messageId: 'om_1',
      facts: [{ kind: 'document', key: 'file_1' }],
    })
    expect(seenTypes).toEqual(['file', 'media'])
    expect(facts[0].path).toBeTruthy()
  })

  it('lark 域 → open.larksuite.com(inc-251 双域同构)', async () => {
    let resourceUrl = ''
    const store = makeStore({
      domain: 'lark',
      fetchImpl: makeFetch({
        resource: (url) => {
          resourceUrl = url
          return { headers: { 'content-type': 'image/png' }, body: Buffer.from('x') }
        },
      }),
    })
    const facts = await store.resolveResources({ messageId: 'om_1', facts: imageFacts() })
    expect(resourceUrl).toContain('open.larksuite.com')
    expect(facts[0].path).toBeTruthy()
  })

  it('FEISHU_INBOUND_MEDIA_MAX_BYTES = 30MB(对齐 FileTransferManager PLATFORM_LIMITS)', () => {
    expect(FEISHU_INBOUND_MEDIA_MAX_BYTES).toBe(30 * 1024 * 1024)
  })
})
