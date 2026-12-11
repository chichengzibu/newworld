/**
 * New World - SSRF 主机级安全守卫 (inc-158)
 * ═══════════════════════════════════════════════════════════════
 * 【背景】攻击面盘点目录缺口总账 #4(表面 11 网络策略面):
 *   web_fetch 此前只有协议白名单(http/https),无主机级技术边界 ——
 *   回环/链路本地/内网地址直达可达,且 redirect:'follow' 允许公网 URL
 *   302 跳内网。恶意或被攻陷网页可借提示注入让模型抓取内网管理端点或
 *   云元数据端点(169.254.169.254)。
 *
 * 【本守卫】三层契约,assertSafeFetchUrl 是唯一入口:
 *   ① 协议白名单:仅 http/https(file:/ftp:/data: 等即拒);
 *   ② 地址分类:字面量 IP 直接分类(IPv4 / IPv6,含 IPv4-mapped /
 *      IPv4-compatible / 6to4 / NAT64 等嵌入式 v4 形态);非公网可达
 *      地址(回环/私有/链路本地/组播/保留/未指定及废弃专用段)默认阻断;
 *   ③ DNS 解析检查:非字面量主机名解析全部地址并逐一分类 —— 堵住
 *      「域名看着正常但解析到内网」的形态;解析失败或空结果 fail-closed
 *      (宁可误拦不可漏过)。
 *
 * 【重定向必须逐跳校验】调用方必须用 redirect:'manual' 并在每一跳
 *   fetch 之前再次调用本守卫 —— 302 跳内网是最常见的 SSRF 绕过形态,
 *   逐跳校验是关键收口点(WebFetchTool 已接线)。
 *
 * 【显式配置放行】allowPrivate 选项由 ConfigStore 键
 *   network.webFetchAllowPrivateNetwork 接线(默认 false = 阻断内网)。
 *   开启时跳过地址分类(协议白名单仍生效) —— 供本地开发抓 localhost
 *   服务等合法场景;这是显式用户动作,不是默认行为。
 *
 * 【诚实残余风险】DNS 检查与实际连接是两次独立解析(TOCTOU 窗口),
 *   攻击者控制的 DNS + TTL=0 重绑定理论上可穿插。本守卫是纵深防御
 *   (confirm 门、协议白名单、不可信内容包装均在),彻底根治需连接期
 *   IP 固定(需兼容 SNI/证书校验),属后续批次候选。详见缺口总账 #4。
 *
 * 【可测试性】DNS 解析经 resolveHostname 注入(默认 node:dns lookup
 *   all:true);单测注入假解析器,绝不打真实网络。
 */
import { promises as dnsPromises } from 'node:dns'

/** 阻断原因码(协议 / 地址分类 / 解析失败) */
export type SsrfBlockCode =
  | 'protocol'
  | 'loopback'
  | 'private'
  | 'link-local'
  | 'multicast'
  | 'reserved'
  | 'unspecified'
  | 'resolve-failed'

/** 地址分类/解析失败码(protocol 之外的子集):分类函数永不产生 protocol */
export type AddressBlockCode = Exclude<SsrfBlockCode, 'protocol'>

/** 阻断时抛出;code 供测试断言,message 面向模型与用户 */
export class SsrfBlockedError extends Error {
  constructor(
    readonly code: SsrfBlockCode,
    message: string,
  ) {
    super(message)
    this.name = 'SsrfBlockedError'
  }
}

/** DNS 解析注入点:返回全部解析地址(与 dns.lookup({all:true}) 同语义) */
export type ResolveHostname = (hostname: string) => Promise<Array<{ address: string; family: number }>>

export const defaultResolveHostname: ResolveHostname = (hostname) =>
  dnsPromises.lookup(hostname, { all: true })

/** 允许的协议白名单(与工具既有契约同一红线) */
export const ALLOWED_PROTOCOLS = new Set(['http:', 'https:'])

export interface SsrfGuardOptions {
  /** 显式放行内网(默认 false;true 时跳过地址分类,协议白名单仍生效) */
  allowPrivate?: boolean
  /** DNS 解析注入点(默认 node:dns lookup all:true;单测注入假解析器) */
  resolveHostname?: ResolveHostname
}

// ─────────────────────────────────────────────────────────────────────────────
// IP 字面量解析与分类
// ─────────────────────────────────────────────────────────────────────────────

/** 严格解析点分十进制 IPv4(拒前导零形态 0177.0.0.1,防八进制语义歧义);返回 4 字节或 null */
function parseIpv4(host: string): Uint8Array | null {
  const parts = host.split('.')
  if (parts.length !== 4) return null
  const out = new Uint8Array(4)
  for (let i = 0; i < 4; i++) {
    const p = parts[i]
    if (!/^\d{1,3}$/.test(p)) return null
    if (p.length > 1 && p.startsWith('0')) return null
    const v = Number(p)
    if (v > 255) return null
    out[i] = v
  }
  return out
}

/** 解析 IPv6(可含结尾点分十进制段如 ::ffff:127.0.0.1,方括号由调用方剥除)→ 16 字节或 null */
function parseIpv6(host: string): Uint8Array | null {
  if (!host.includes(':')) return null
  // 结尾点分十进制段(IPv4 嵌入形态)→ 转两个十六进制 hextet
  let working = host
  const lastColon = working.lastIndexOf(':')
  const tail = working.slice(lastColon + 1)
  if (tail.includes('.')) {
    const v4 = parseIpv4(tail)
    if (!v4) return null
    const hi = ((v4[0] << 8) | v4[1]).toString(16)
    const lo = ((v4[2] << 8) | v4[3]).toString(16)
    working = working.slice(0, lastColon + 1) + `${hi}:${lo}`
  }
  // 至多一个 :: 展开
  const dbl = working.indexOf('::')
  let groups: string[]
  if (dbl >= 0) {
    if (working.indexOf('::', dbl + 1) >= 0) return null
    const head = working.slice(0, dbl)
    const rest = working.slice(dbl + 2)
    const headParts = head ? head.split(':') : []
    const restParts = rest ? rest.split(':') : []
    const missing = 8 - headParts.length - restParts.length
    if (missing < 0) return null
    groups = [...headParts, ...Array.from({ length: missing }, () => '0'), ...restParts]
  } else {
    groups = working.split(':')
  }
  if (groups.length !== 8) return null
  const out = new Uint8Array(16)
  for (let i = 0; i < 8; i++) {
    const g = groups[i]
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null
    const v = parseInt(g, 16)
    out[i * 2] = v >> 8
    out[i * 2 + 1] = v & 0xff
  }
  return out
}

/** 字节前缀匹配(bits 可为任意位宽,支持 /7 /10 /12 等非字节对齐前缀) */
function matchesPrefix(bytes: Uint8Array, prefix: number[], bits: number): boolean {
  if (prefix.length * 8 < bits) {
    throw new Error('matchesPrefix: 前缀数组长度不足(编程错误,拒绝静默补零)')
  }
  let remaining = bits
  for (let i = 0; i < bytes.length && remaining > 0; i++) {
    const take = Math.min(8, remaining)
    const mask = take === 8 ? 0xff : (0xff << (8 - take)) & 0xff
    const p = i < prefix.length ? prefix[i] : 0
    if ((bytes[i] & mask) !== (p & mask)) return false
    remaining -= take
  }
  return true
}

function isZeroPrefix(bytes: Uint8Array, byteLen: number): boolean {
  for (let i = 0; i < byteLen; i++) {
    if (bytes[i] !== 0) return false
  }
  return true
}

/** IPv4 阻断段:RFC 6890 专用 + 私网 + 废弃段,全部非公网可达地址 */
const IPV4_BLOCKED_RANGES: Array<{ prefix: number[]; bits: number; code: AddressBlockCode }> = [
  { prefix: [0], bits: 8, code: 'unspecified' },          // 0.0.0.0/8
  { prefix: [10], bits: 8, code: 'private' },             // 10.0.0.0/8 私网
  { prefix: [100, 64], bits: 10, code: 'private' },       // 100.64.0.0/10 CGNAT 共享地址空间
  { prefix: [127], bits: 8, code: 'loopback' },           // 127.0.0.0/8 回环
  { prefix: [169, 254], bits: 16, code: 'link-local' },   // 169.254.0.0/16(含云元数据 169.254.169.254)
  { prefix: [172, 16], bits: 12, code: 'private' },       // 172.16.0.0/12 私网
  { prefix: [192, 0, 0], bits: 24, code: 'reserved' },    // 192.0.0.0/24 IETF 协议分配
  { prefix: [192, 0, 2], bits: 24, code: 'reserved' },    // 192.0.2.0/24 TEST-NET-1
  { prefix: [192, 88, 99], bits: 24, code: 'reserved' },  // 192.88.99.0/24 6to4 relay anycast(废弃)
  { prefix: [192, 168], bits: 16, code: 'private' },      // 192.168.0.0/16 私网
  { prefix: [198, 18], bits: 15, code: 'reserved' },      // 198.18.0.0/15 基准测试
  { prefix: [198, 51, 100], bits: 24, code: 'reserved' }, // 198.51.100.0/24 TEST-NET-2
  { prefix: [203, 0, 113], bits: 24, code: 'reserved' },  // 203.0.113.0/24 TEST-NET-3
  { prefix: [224], bits: 4, code: 'multicast' },          // 224.0.0.0/4 组播
  { prefix: [240], bits: 4, code: 'reserved' },           // 240.0.0.0/4 保留(含广播 255.255.255.255)
]

/** IPv6 阻断段:回环/ULA/链路本地/组播/废弃专用段(嵌入式 v4 形态另行递归) */
const IPV6_BLOCKED_RANGES: Array<{ prefix: number[]; bits: number; code: AddressBlockCode }> = [
  { prefix: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], bits: 128, code: 'unspecified' }, // :: (先于嵌入递归,原因码准确)
  { prefix: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1], bits: 128, code: 'loopback' },  // ::1 (先于嵌入递归)
  { prefix: [0xfc], bits: 7, code: 'private' },                         // fc00::/7 唯一本地
  { prefix: [0xfe, 0x80], bits: 10, code: 'link-local' },               // fe80::/10 链路本地
  { prefix: [0xff], bits: 8, code: 'multicast' },                       // ff00::/8 组播
  { prefix: [0x20, 0x01, 0x0d, 0xb8], bits: 32, code: 'reserved' },     // 2001:db8::/32 文档
  { prefix: [0x20, 0x01, 0x00, 0x00], bits: 32, code: 'reserved' },     // 2001:0::/32 Teredo
  { prefix: [0xfe, 0xc0], bits: 10, code: 'reserved' },                 // fec0::/10 site-local(废弃)
  { prefix: [0x3f, 0xfe], bits: 16, code: 'reserved' },                 // 3ffe::/16 6bone(废弃)
  { prefix: [0x5f], bits: 8, code: 'reserved' },                        // 5f00::/8 6to4 替代
]

/** IPv4 4 字节 → 阻断原因码;公网地址返回 null */
function blockedReasonV4(b: Uint8Array): AddressBlockCode | null {
  for (const r of IPV4_BLOCKED_RANGES) {
    if (matchesPrefix(b, r.prefix, r.bits)) return r.code
  }
  return null
}

/** IPv6 16 字节 → 阻断原因码;公网地址返回 null */
function blockedReasonV6(b: Uint8Array): AddressBlockCode | null {
  for (const r of IPV6_BLOCKED_RANGES) {
    if (matchesPrefix(b, r.prefix, r.bits)) return r.code
  }
  // IPv4-mapped ::ffff:a.b.c.d → 嵌入式 v4 递归分类
  if (matchesPrefix(b, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff], 96)) return blockedReasonV4(b.subarray(12))
  // IPv4-compatible ::a.b.c.d(废弃形态)→ 嵌入式 v4 递归分类
  if (isZeroPrefix(b, 12)) return blockedReasonV4(b.subarray(12))
  // 64:ff9b::/96 NAT64 知名前缀 → 嵌入式 v4 递归分类
  if (matchesPrefix(b, [0, 0x64, 0xff, 0x9b, 0, 0, 0, 0, 0, 0, 0, 0], 96)) return blockedReasonV4(b.subarray(12))
  // 2002::/16 6to4 → 嵌入式 v4 在字节 2-6
  if (matchesPrefix(b, [0x20, 0x02], 16)) return blockedReasonV4(b.subarray(2, 6))
  return null
}

/**
 * IP 字面量分类:返回版本与阻断原因(公网 = null);非 IP 字面量返回 null。
 * 导出供测试与后续守卫复用(如 web_search provider 面)。
 */
export function classifyIpLiteral(
  host: string,
): { version: 4 | 6; code: AddressBlockCode | null } | null {
  let h = host
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1)
  if (!h) return null
  if (h.includes(':')) {
    const v6 = parseIpv6(h)
    if (!v6) return null
    return { version: 6, code: blockedReasonV6(v6) }
  }
  if (h.includes('.')) {
    const v4 = parseIpv4(h)
    if (!v4) return null
    return { version: 4, code: blockedReasonV4(v4) }
  }
  return null
}

const REASON_TEXT: Record<AddressBlockCode, string> = {
  loopback: '目标是回环地址',
  private: '目标是私网/内网地址',
  'link-local': '目标是链路本地地址(含云元数据端点)',
  multicast: '目标是组播地址',
  reserved: '目标是保留/专用地址',
  unspecified: '目标是未指定地址',
  'resolve-failed': '域名解析失败或未返回任何地址',
}

/** 错误消息进模型上下文:去控制字符与空白、限长,保持单行(字符码过滤,不用控制字符正则) */
function oneLineHost(host: string): string {
  let out = ''
  for (const ch of host.slice(0, 400)) {
    const c = ch.charCodeAt(0)
    if (c > 0x20 && c !== 0x7f) out += ch
  }
  return out.slice(0, 200)
}

function blockedMessage(code: AddressBlockCode, hostname: string): string {
  return (
    `已阻断(SSRF 防护):${REASON_TEXT[code]}(${oneLineHost(hostname)})。` +
    '非公网目标默认拒绝;确需抓取内网请显式开启 network.webFetchAllowPrivateNetwork 配置'
  )
}

/**
 * 唯一入口:断言 URL 可安全抓取;不安全抛 SsrfBlockedError。
 * 调用方必须在每一跳重定向 fetch 之前再次调用(redirect:'manual' + 逐跳校验)。
 */
export async function assertSafeFetchUrl(url: URL, opts: SsrfGuardOptions = {}): Promise<void> {
  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    throw new SsrfBlockedError('protocol', `不允许的协议: ${url.protocol}(仅支持 http/https)`)
  }
  // 显式放行:跳过地址分类(协议白名单仍生效)
  if (opts.allowPrivate === true) return

  const hostname = url.hostname
  if (!hostname) {
    throw new SsrfBlockedError('resolve-failed', '已阻断(SSRF 防护):主机名为空,非公网目标默认拒绝')
  }

  // ① 字面量 IP:直接分类,无需 DNS
  const literal = classifyIpLiteral(hostname)
  if (literal) {
    if (literal.code) throw new SsrfBlockedError(literal.code, blockedMessage(literal.code, hostname))
    return
  }

  // ② 域名:解析全部地址逐一分类;失败/空结果 fail-closed(宁可误拦不可漏过)
  const resolve = opts.resolveHostname ?? defaultResolveHostname
  let addresses: Array<{ address: string; family: number }>
  try {
    addresses = await resolve(hostname)
  } catch {
    throw new SsrfBlockedError('resolve-failed', blockedMessage('resolve-failed', hostname))
  }
  if (!addresses || addresses.length === 0) {
    throw new SsrfBlockedError('resolve-failed', blockedMessage('resolve-failed', hostname))
  }
  for (const addr of addresses) {
    const code = classifyIpLiteral(addr.address)?.code ?? null
    if (code) throw new SsrfBlockedError(code, blockedMessage(code, hostname))
  }
}