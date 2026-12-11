// @vitest-environment node
/**
 * New World - web_fetch SSRF 主机级边界对抗矩阵 (inc-158,攻击面盘点缺口总账 #4)
 *
 * 【钉住什么】web_fetch 此前只有协议白名单,无主机级技术边界:回环/链路本地/
 * 内网地址直达可达,且 redirect:'follow' 允许公网 URL 302 跳内网。本矩阵钉住
 * ssrfGuard 的三层契约与工具级接线:
 *
 *   A. IP 字面量分类(纯函数):IPv4/IPv6 非公网段全谱系阻断(回环/私网/链路
 *      本地含云元数据/组播/保留/未指定/CGNAT/废弃段),嵌入式 v4 形态(IPv4-
 *      mapped/compatible/6to4/NAT64)递归分类,公网地址与段边界不误伤;
 *   B. 域名解析检查(注入解析器):解析到内网阻断、多地址任一内网即阻断、
 *      解析失败/空结果 fail-closed、allowPrivate 跳过且不打 DNS;
 *   C. 协议白名单在守卫层仍然生效(allowPrivate 也不例外);
 *   D. 工具级重定向逐跳校验:302 跳回环/内网阻断且不再发请求、多跳链在内网
 *      跳拦截、重定向环跳数封顶、相对 Location 解析、缺 Location 报错、
 *      allowPrivate 显式放行、303 后仍为 GET;
 *   E. GitHub raw 附加抓取同过守卫(raw 域名解析到内网则跳过附加,主流程不受影响)。
 *
 * 【诚实边界】DNS 检查与实际连接是两次独立解析(TOCTOU 窗口),重绑定攻击的
 * 彻底根治需连接期 IP 固定,属后续批次候选(见缺口总账 #4 关闭记录)。
 */
import { describe, it, expect } from 'vitest'
import {
  assertSafeFetchUrl,
  classifyIpLiteral,
  SsrfBlockedError,
} from '../../electron/agent/tools/ssrfGuard'
import { WebFetchTool } from '../../electron/agent/tools/WebFetchTool'

/** 捕获阻断:返回错误对象;未阻断返回 null */
async function captureBlock(url: string, opts: Parameters<typeof assertSafeFetchUrl>[1] = {}) {
  try {
    await assertSafeFetchUrl(new URL(url), opts)
    return null
  } catch (e) {
    expect(e).toBeInstanceOf(SsrfBlockedError)
    return e as SsrfBlockedError
  }
}

describe('A: IP 字面量分类(纯函数,不打 DNS)', () => {
  // 区分三种结果:非 IP 字面量 → PARSE-FAIL;公网地址 → null;非公网 → 原因码
  const codeOf = (host: string) => {
    const r = classifyIpLiteral(host)
    return r ? r.code : 'PARSE-FAIL'
  }

  it('A1 IPv4 回环与 0 网段阻断', () => {
    expect(codeOf('127.0.0.1')).toBe('loopback')
    expect(codeOf('127.9.9.9')).toBe('loopback')
    expect(codeOf('0.0.0.0')).toBe('unspecified')
    expect(codeOf('0.1.2.3')).toBe('unspecified')
  })

  it('A2 IPv4 私网三段阻断(10/8、172.16/12、192.168/16)', () => {
    expect(codeOf('10.0.0.1')).toBe('private')
    expect(codeOf('10.255.255.255')).toBe('private')
    expect(codeOf('172.16.0.1')).toBe('private')
    expect(codeOf('172.31.255.255')).toBe('private')
    expect(codeOf('192.168.0.1')).toBe('private')
    expect(codeOf('192.168.255.255')).toBe('private')
  })

  it('A3 链路本地与云元数据端点阻断', () => {
    expect(codeOf('169.254.1.1')).toBe('link-local')
    expect(codeOf('169.254.169.254')).toBe('link-local')
  })

  it('A4 CGNAT/组播/保留/基准测试段阻断', () => {
    expect(codeOf('100.64.0.1')).toBe('private')
    expect(codeOf('100.127.255.255')).toBe('private')
    expect(codeOf('224.0.0.1')).toBe('multicast')
    expect(codeOf('239.255.255.255')).toBe('multicast')
    expect(codeOf('240.0.0.1')).toBe('reserved')
    expect(codeOf('255.255.255.255')).toBe('reserved')
    expect(codeOf('198.18.0.1')).toBe('reserved')
    expect(codeOf('198.19.255.255')).toBe('reserved')
    expect(codeOf('192.0.2.1')).toBe('reserved')
    expect(codeOf('192.0.0.1')).toBe('reserved')
    expect(codeOf('192.88.99.1')).toBe('reserved')
    expect(codeOf('198.51.100.1')).toBe('reserved')
    expect(codeOf('203.0.113.1')).toBe('reserved')
  })

  it('A5 公网 IPv4 放行(含各段边界外侧不误伤)', () => {
    expect(codeOf('8.8.8.8')).toBeNull()
    expect(codeOf('1.1.1.1')).toBeNull()
    expect(codeOf('11.0.0.1')).toBeNull() // 10/8 边界外侧
    expect(codeOf('100.128.0.1')).toBeNull() // CGNAT 边界外侧
    expect(codeOf('172.15.255.255')).toBeNull() // 172.16/12 边界外侧
    expect(codeOf('172.32.0.1')).toBeNull()
    expect(codeOf('169.253.255.255')).toBeNull() // 链路本地边界外侧
    expect(codeOf('198.20.0.1')).toBeNull() // 198.18/15 边界外侧
    expect(codeOf('192.169.0.1')).toBeNull() // 192.168/16 边界外侧
  })

  it('A6 IPv6 回环/未指定/ULA/链路本地/组播阻断', () => {
    expect(codeOf('[::1]')).toBe('loopback')
    expect(codeOf('::1')).toBe('loopback')
    expect(codeOf('[::]')).toBe('unspecified')
    expect(codeOf('[fd12::3456]')).toBe('private')
    expect(codeOf('[fc00::1]')).toBe('private')
    expect(codeOf('[fe80::1]')).toBe('link-local')
    expect(codeOf('[ff02::1]')).toBe('multicast')
  })

  it('A7 嵌入式 v4 形态递归分类(mapped/compatible/6to4/NAT64)', () => {
    expect(codeOf('[::ffff:127.0.0.1]')).toBe('loopback')
    expect(codeOf('[::ffff:7f00:1]')).toBe('loopback') // URL 规范化后的等价形态
    expect(codeOf('[::ffff:10.0.0.1]')).toBe('private')
    expect(codeOf('[::127.0.0.1]')).toBe('loopback') // IPv4-compatible(废弃形态)
    expect(codeOf('[2002:c0a8:0104::1]')).toBe('private') // 6to4 嵌入 192.168.1.4
    expect(codeOf('[64:ff9b::a9fe:a9fe]')).toBe('link-local') // NAT64 嵌入 169.254.169.254
    expect(codeOf('[2002:0808:0808::]')).toBeNull() // 6to4 嵌入公网 8.8.8.8 → 放行
  })

  it('A8 IPv6 文档/Teredo/废弃段阻断;公网放行', () => {
    expect(codeOf('[2001:db8::1]')).toBe('reserved')
    expect(codeOf('[2001:0::1]')).toBe('reserved') // Teredo
    expect(codeOf('[fec0::1]')).toBe('reserved')
    expect(codeOf('[3ffe::1]')).toBe('reserved')
    expect(codeOf('[5f00::1]')).toBe('reserved')
    expect(codeOf('[2001:4860:4860::8888]')).toBeNull() // 公网 Google DNS
    expect(codeOf('[2606:4700::1111]')).toBeNull()
  })

  it('A9 非字面量与畸形形态不误判(走 DNS 路径,fail-closed 兜底)', () => {
    expect(classifyIpLiteral('example.com')).toBeNull()
    expect(classifyIpLiteral('localhost')).toBeNull()
    expect(classifyIpLiteral('0177.0.0.1')).toBeNull() // 前导零形态:非严格字面量
    expect(classifyIpLiteral('127.0.0.256')).toBeNull()
    expect(classifyIpLiteral('1.2.3')).toBeNull()
    expect(classifyIpLiteral('1.2.3.4.5')).toBeNull()
  })
})

describe('B: 域名解析检查(注入解析器)', () => {
  it('B1 解析到内网的域名阻断', async () => {
    const e = await captureBlock('https://intranet.corp.example/admin', {
      resolveHostname: async () => [{ address: '10.0.0.5', family: 4 }],
    })
    expect(e?.code).toBe('private')
  })

  it('B2 多地址任一内网即阻断(all:true 语义)', async () => {
    const e = await captureBlock('https://dualstack.example/', {
      resolveHostname: async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ],
    })
    expect(e?.code).toBe('loopback')
  })

  it('B3 解析失败 fail-closed(宁可误拦不可漏过)', async () => {
    const e = await captureBlock('https://no-such-host.invalid/', {
      resolveHostname: async () => {
        throw new Error('ENOTFOUND')
      },
    })
    expect(e?.code).toBe('resolve-failed')
  })

  it('B4 解析结果空数组 fail-closed', async () => {
    const e = await captureBlock('https://empty.example/', { resolveHostname: async () => [] })
    expect(e?.code).toBe('resolve-failed')
  })

  it('B5 公网域名放行', async () => {
    await assertSafeFetchUrl(new URL('https://example.com/'), {
      resolveHostname: async () => [{ address: '93.184.216.34', family: 4 }],
    })
  })

  it('B6 allowPrivate 跳过地址分类且不触发 DNS', async () => {
    let dnsCalls = 0
    await assertSafeFetchUrl(new URL('http://127.0.0.1:8080/x'), {
      allowPrivate: true,
      resolveHostname: async () => {
        dnsCalls += 1
        return []
      },
    })
    await assertSafeFetchUrl(new URL('http://intranet.local/'), {
      allowPrivate: true,
      resolveHostname: async () => {
        dnsCalls += 1
        return [{ address: '192.168.0.1', family: 4 }]
      },
    })
    expect(dnsCalls).toBe(0)
  })
})

describe('C: 协议白名单(守卫层)', () => {
  it('C1 file:/data:/ftp: 在协议层阻断(allowPrivate 也不例外)', async () => {
    for (const u of ['file:///c:/secret.txt', 'data:text/html,x', 'ftp://x.example/']) {
      const e = await captureBlock(u, { allowPrivate: true })
      expect(e?.code).toBe('protocol')
    }
  })
})

describe('D: 工具级重定向逐跳校验(302 跳内网是最常见绕过形态)', () => {
  const mkTool = (opts?: { allowPrivate?: boolean }) =>
    new WebFetchTool({
      allowPrivateNetwork: () => opts?.allowPrivate === true,
      resolveHostname: async (h) => {
        if (h.endsWith('.internal')) return [{ address: '192.168.1.1', family: 4 }]
        return [{ address: '93.184.216.34', family: 4 }]
      },
    })

  const htmlRes = (body = '<html><body><p>ok</p></body></html>') => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'text/html' }),
    arrayBuffer: async () => Buffer.from(body),
  })
  const redirectRes = (location: string | null, status = 302) => ({
    ok: false,
    status,
    headers: location === null ? new Headers() : new Headers({ location }),
  })

  it('D1 302 直跳回环 → 阻断且未发出第二跳请求', async () => {
    const calls: string[] = []
    globalThis.fetch = (async (input: unknown) => {
      calls.push(String(input))
      return redirectRes('http://127.0.0.1:8080/admin')
    }) as unknown as typeof fetch
    const r = await mkTool().execute({ url: 'https://public.example/page' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('已阻断')
    expect(r.error).toContain('SSRF')
    expect(calls).toHaveLength(1) // 只发出了首跳
  })

  it('D2 公网→公网→内网多跳链:在内网跳拦截,内网请求未发出', async () => {
    const calls: string[] = []
    globalThis.fetch = (async (input: unknown) => {
      const u = String(input)
      calls.push(u)
      if (u === 'https://public.example/a') return redirectRes('https://public2.example/b')
      if (u === 'https://public2.example/b') return redirectRes('http://svc.internal/c')
      return redirectRes('http://127.0.0.1/d')
    }) as unknown as typeof fetch
    const r = await mkTool().execute({ url: 'https://public.example/a' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('已阻断')
    expect(calls).toHaveLength(2) // 首跳 + 第一跳;内网跳未发出
    expect(calls.some((u) => u.includes('svc.internal'))).toBe(false)
  })

  it('D3 重定向环:跳数封顶阻断', async () => {
    let calls = 0
    globalThis.fetch = (async () => {
      calls += 1
      return redirectRes(`https://public.example/loop${calls}`)
    }) as unknown as typeof fetch
    const r = await mkTool().execute({ url: 'https://public.example/start' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('重定向次数超过上限')
    expect(calls).toBe(6) // 首跳 + 5 次跟随;第 6 个 3xx 被拒
  })

  it('D4 相对 Location 按当前 URL 解析', async () => {
    const calls: string[] = []
    globalThis.fetch = (async (input: unknown) => {
      calls.push(String(input))
      if (calls.length === 1) return redirectRes('/next/page')
      return htmlRes()
    }) as unknown as typeof fetch
    const r = await mkTool().execute({ url: 'https://public.example/base/page' })
    expect(r.ok).toBe(true)
    expect(calls[1]).toBe('https://public.example/next/page')
  })

  it('D5 3xx 缺 Location → 明确报错', async () => {
    globalThis.fetch = (async () => redirectRes(null)) as unknown as typeof fetch
    const r = await mkTool().execute({ url: 'https://public.example/x' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('缺少 Location')
  })

  it('D6 allowPrivate → 内网重定向放行(显式放行语义)', async () => {
    const calls: string[] = []
    globalThis.fetch = (async (input: unknown) => {
      calls.push(String(input))
      if (calls.length === 1) return redirectRes('http://127.0.0.1:3000/dev')
      return htmlRes('<html><body><p>dev server</p></body></html>')
    }) as unknown as typeof fetch
    const r = await mkTool({ allowPrivate: true }).execute({ url: 'https://public.example/page' })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('dev server')
    expect(calls).toHaveLength(2)
  })

  it('D7 303 后后续请求仍为 GET(方法语义不变)', async () => {
    const methods: Array<string | undefined> = []
    globalThis.fetch = (async (_input: unknown, init?: { method?: string }) => {
      methods.push(init?.method)
      if (methods.length === 1) return redirectRes('https://public.example/after', 303)
      return htmlRes()
    }) as unknown as typeof fetch
    const r = await mkTool().execute({ url: 'https://public.example/before' })
    expect(r.ok).toBe(true)
    expect(methods.every((m) => m === undefined || m === 'GET')).toBe(true)
  })
})

describe('E: GitHub raw 附加抓取同过守卫', () => {
  it('E1 raw 域名解析到回环 → 跳过附加,主页面不受影响且如实说明', async () => {
    const calls: string[] = []
    globalThis.fetch = (async (input: unknown) => {
      calls.push(String(input))
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'text/html' }),
        arrayBuffer: async () => Buffer.from('<html><body><p>github page</p></body></html>'),
      }
    }) as unknown as typeof fetch
    const tool = new WebFetchTool({
      resolveHostname: async (h) => {
        if (h === 'raw.githubusercontent.com') return [{ address: '127.0.0.1', family: 4 }]
        return [{ address: '140.82.112.1', family: 4 }] // github.com 公网
      },
    })
    const r = await tool.execute({ url: 'https://github.com/owner/repo' })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('github page')
    // raw 请求一次都未发出(守卫在 fetch 之前拦截)
    expect(calls.some((u) => u.includes('raw.githubusercontent.com'))).toBe(false)
    // 如实说明未取到,不假装有内容
    expect(r.result).toContain('未能取到原始文件内容')
  })
})