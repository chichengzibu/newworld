/**
 * New World - Connector / ics / IcsFeed（ICS 订阅解析与抓取，inc-37）
 *
 * 【为什么是 ICS 订阅】
 * 日历连接器的第一层真实能力。P0-9 要求「仅有连接器骨架不计入办公平台能力」，
 * 而 OAuth 全家桶（飞书/Google/微软）不是一轮能落地的。ICS 订阅是各家日历
 * （腾讯企业邮箱/阿里邮箱/Google/Outlook/iCloud）都支持的只读导出格式：
 *   · 用户粘贴一个订阅 URL（可带 Basic Auth 账号口令）即可读到**真实日程**
 *   · 纯客户端出站拉取，无 OAuth、无公网回调，本机直接可用
 *   · 解析是纯函数，可用固定 ICS 样本做确定性单测
 *
 * 【支持范围（如实声明，不假装全支持）】
 *   · 单 VEVENT：SUMMARY/LOCATION/DESCRIPTION/DTSTART/DTEND/UID
 *   · 时间：UTC(Z)、TZID（经 Intl 两轮换算，含 DST 修正）、浮空时间（按本地）、全日（VALUE=DATE）
 *   · 折行：按 RFC 5545 展开（CRLF/LF + 空格/Tab 续行）
 *   · RRULE：DAILY/WEEKLY(BYDAY)/MONTHLY(按基准日) × INTERVAL × COUNT/UNTIL；
 *     YEARLY 与 BYMONTHDAY/BYSETDAY 等高级部件不展开（退化为单事件，不崩溃）
 *   · 日/周推进用毫秒算术，跨 DST 时区会有小时级漂移（中国场景无 DST，如实声明）
 *   · 写入（add_event）与闲忙查询（find_free_slot）需要服务商 API + OAuth，本层不做
 *
 * 【红线】
 *   · 解析失败只丢那一件事件/那条订阅，绝不影响其它
 *   · 抓取有超时与体积上限，防异常订阅源撑爆内存
 *   · 口令只进 Basic 头，绝不进日志
 */

import { LogManager } from '../../core/LogManager'

// ── 类型 ──────────────────────────────────────────────

/** 一条解析出来的日历事件（RRULE 保留原文，由 materializeInRange 展开） */
export interface IcsEvent {
  uid?: string
  title: string
  location?: string
  description?: string
  start: Date
  end: Date
  /** 全日事件（VALUE=DATE 或无时间部分） */
  allDay: boolean
  /** RRULE 原文（如 "FREQ=WEEKLY;BYDAY=MO,WE"），无则 undefined */
  rrule?: string
}

export interface IcsFetchOptions {
  /** Basic Auth 用户名（与 password 同时非空才生效） */
  username?: string
  password?: string
  /** 连接+读取超时（默认 10s） */
  timeoutMs?: number
  /** 响应体上限字节（默认 2MB） */
  maxBytes?: number
}

/** 单个 ICS 属性：值 + 参数（TZID/VALUE 等在分号段里） */
interface IcsField {
  value: string
  params: Record<string, string>
}

// ── 解析 ──────────────────────────────────────────────

/** RFC 5545 折行展开：续行以空格/Tab 开头，去掉续行首字符后拼接到上一行 */
function unfoldLines(text: string): string[] {
  const raw = text.split(/\r\n|\n|\r/)
  const out: string[] = []
  for (const line of raw) {
    if ((line.startsWith(' ') || line.startsWith('\t')) && out.length > 0) {
      out[out.length - 1] += line.slice(1)
    } else {
      out.push(line)
    }
  }
  return out
}

/** ICS 文本值反转义：\\ \; \, \n（\N 也按换行） */
function unescapeText(value: string): string {
  return value.replace(/\\([\\;,:nN])/g, (_m, ch: string) => {
    if (ch === '\\') return '\\'
    if (ch === ';' || ch === ',' || ch === ':') return ch
    return '\n' // n / N
  })
}

/** 属性参数段（分号后）解析：TZID=Asia/Shanghai;VALUE=DATE → 键值对（去引号） */
function parseParams(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const seg of raw.split(';')) {
    const idx = seg.indexOf('=')
    if (idx <= 0) continue
    const key = seg.slice(0, idx).trim().toUpperCase()
    const val = seg.slice(idx + 1).trim().replace(/^"(.*)"$/, '$1')
    if (key) out[key] = val
  }
  return out
}
// ── 时间解析 ────────────────────────────────────────

/** 某时刻在指定时区的偏移（毫秒，东正西负）；时区非法返回 null */
function zoneOffsetMs(timeZone: string, atMs: number): number | null {
  try {
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone, hour12: false,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    })
    const parts = dtf.formatToParts(new Date(atMs))
    const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value ?? '0')
    const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'))
    return asUtc - atMs
  } catch {
    return null
  }
}

/** 把「墙上时间」换算成 UTC 毫秒；两轮迭代修正 DST 边界 */
function wallTimeToUtc(y: number, mo: number, d: number, hh: number, mi: number, ss: number, timeZone: string): number | null {
  const guess = Date.UTC(y, mo - 1, d, hh, mi, ss)
  const off1 = zoneOffsetMs(timeZone, guess)
  if (off1 === null) return null
  const utc1 = guess - off1
  const off2 = zoneOffsetMs(timeZone, utc1)
  if (off2 === null) return utc1
  return off2 === off1 ? utc1 : guess - off2
}

/**
 * 解析 ICS 日期时间值。支持：
 *   · 20261209T100000Z —— UTC
 *   · 20261209T100000 —— 浮空时间（按本地时区）
 *   · 20261209 / VALUE=DATE —— 全日（本地零点）
 * TZID 经 Intl 换算；非法 TZID 回落本地。无法识别返回 null（调用方丢该事件）。
 */
function parseIcsDateTime(value: string, params: Record<string, string>): { date: Date; allDay: boolean } | null {
  const v = value.trim()
  if (/^\d{8}$/.test(v) || (params.VALUE === 'DATE' && /^\d{8}$/.test(v))) {
    const y = Number(v.slice(0, 4))
    const mo = Number(v.slice(4, 6))
    const d = Number(v.slice(6, 8))
    if (!y || !mo || !d) return null
    return { date: new Date(y, mo - 1, d, 0, 0, 0, 0), allDay: true }
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(v)
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const hh = Number(m[4])
  const mi = Number(m[5])
  const se = Number(m[6])
  if (m[7] === 'Z') {
    return { date: new Date(Date.UTC(y, mo - 1, d, hh, mi, se)), allDay: false }
  }
  if (params.TZID) {
    const utcMs = wallTimeToUtc(y, mo, d, hh, mi, se, params.TZID)
    if (utcMs !== null) return { date: new Date(utcMs), allDay: false }
    LogManager.getInstance().warn('[IcsFeed] 非法 TZID，按本地时区解析: ' + params.TZID)
  }
  return { date: new Date(y, mo - 1, d, hh, mi, se), allDay: false }
}

// ── RRULE ─────────────────────────────────────────────

export interface RruleParts {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | null
  interval: number
  count?: number
  until?: Date
  /** 周几点重复（0=周日..6=周六，JS getDay 口径），仅 WEEKLY 用 */
  byDay?: number[]
}

/** 解析 RRULE；FREQ 不是 DAILY/WEEKLY/MONTHLY 返回 null（调用方退化为单事件） */
function parseRrule(rule: string): RruleParts | null {
  const parts: Record<string, string> = {}
  for (const seg of rule.split(';')) {
    const idx = seg.indexOf('=')
    if (idx > 0) parts[seg.slice(0, idx).trim().toUpperCase()] = seg.slice(idx + 1).trim()
  }
  const freqRaw = (parts.FREQ ?? '').toUpperCase()
  const freq = freqRaw === 'DAILY' || freqRaw === 'WEEKLY' || freqRaw === 'MONTHLY' ? freqRaw : null
  if (!freq) return null
  const interval = Math.max(1, Math.floor(Number(parts.INTERVAL)) || 1)
  const countRaw = Number(parts.COUNT)
  const count = Number.isFinite(countRaw) && countRaw > 0 ? Math.floor(countRaw) : undefined
  let until: Date | undefined
  if (parts.UNTIL) {
    const u = parseIcsDateTime(parts.UNTIL, {})
    if (u) until = u.date
  }
  let byDay: number[] | undefined
  if (parts.BYDAY) {
    const map: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 }
    const days = parts.BYDAY.split(',').map((s) => map[s.trim().toUpperCase()])
      .filter((n): n is number => typeof n === 'number' && n >= 0 && n <= 6)
    if (days.length > 0) byDay = [...new Set(days)].sort((a, b) => a - b)
  }
  return { freq, interval, count, until, byDay }
}
// ── 重复展开 ───────────────────────────────────────

/** 加 n 个月并钳制到目标月天数（1-31 → 2 月没有 31 日则取月末） */
function addMonthsClamped(base: Date, months: number): Date {
  const d = new Date(base)
  const day = base.getDate()
  d.setDate(1)
  d.setMonth(d.getMonth() + months)
  const daysInMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
  d.setDate(Math.min(day, daysInMonth))
  d.setHours(base.getHours(), base.getMinutes(), base.getSeconds(), base.getMilliseconds())
  return d
}

/** 单条规则展开的硬上限（防异常 RRULE 在宽窗口里爆量） */
const MAX_OCCURRENCES = 1000

/**
 * 把事件物化到 [rangeStart, rangeEnd) 窗口内。
 * 无 RRULE：与窗口重叠即收录；有 RRULE：按频率惰性展开窗口内 occurrence
 * （每个 occurrence 保留原事件时长），COUNT/UNTIL/窗口/硬上限四重截断。
 * 不支持的 FREQ（如 YEARLY）退化为单事件收录，不崩溃。
 */
export function materializeInRange(events: IcsEvent[], rangeStart: Date, rangeEnd: Date): IcsEvent[] {
  const out: IcsEvent[] = []
  const rangeStartMs = rangeStart.getTime()
  const rangeEndMs = rangeEnd.getTime()
  for (const ev of events) {
    const overlapSingle = (): boolean => ev.start.getTime() < rangeEndMs && ev.end.getTime() > rangeStartMs
    if (!ev.rrule) {
      if (overlapSingle()) out.push(ev)
      continue
    }
    const rule = parseRrule(ev.rrule)
    if (!rule || !rule.freq) {
      if (overlapSingle()) out.push(ev)
      continue
    }
    const durationMs = Math.max(0, ev.end.getTime() - ev.start.getTime())
    let produced = 0
    /** 收录一个 occurrence；返回 false 表示应停止推进（UNTIL/COUNT/越窗） */
    const pushOccurrence = (startMs: number): boolean => {
      if (rule.until && startMs > rule.until.getTime()) return false
      if (rule.count !== undefined && produced >= rule.count) return false
      if (startMs >= rangeEndMs) return false
      if (startMs + durationMs > rangeStartMs) {
        out.push({ ...ev, start: new Date(startMs), end: new Date(startMs + durationMs) })
        produced += 1
      }
      return true
    }
    if (rule.freq === 'DAILY') {
      const stepMs = rule.interval * 86400_000
      for (let k = 0; produced < MAX_OCCURRENCES; k++) {
        const ms = ev.start.getTime() + k * stepMs
        if (ms >= rangeEndMs) break
        if (!pushOccurrence(ms)) break
      }
    } else if (rule.freq === 'MONTHLY') {
      for (let k = 0; produced < MAX_OCCURRENCES; k++) {
        const ms = addMonthsClamped(ev.start, k * rule.interval).getTime()
        if (ms >= rangeEndMs) break
        if (!pushOccurrence(ms)) break
      }
    } else {
      // WEEKLY：按间隔周推进，周内按 BYDAY（缺省=基准日）展开；offset 升序保证全局单调
      const baseDay = ev.start.getDay()
      const offsets = rule.byDay
        ? [...rule.byDay].map((d) => (d - baseDay + 7) % 7).sort((a, b) => a - b)
        : [0]
      const weekMs = rule.interval * 7 * 86400_000
      outer:
      for (let k = 0; produced < MAX_OCCURRENCES; k++) {
        const weekBase = ev.start.getTime() + k * weekMs
        for (const off of offsets) {
          const ms = weekBase + off * 86400_000
          if (ms >= rangeEndMs) break outer
          if (!pushOccurrence(ms)) break outer
        }
      }
    }
  }
  return out
}
// ── VEVENT 组装 ────────────────────────────────────

/** 把一个 VEVENT 块组装成 IcsEvent；DTSTART 缺失/非法返回 null（丢该事件） */
function buildEvent(cur: Record<string, IcsField>): IcsEvent | null {
  const startF = cur.DTSTART
  if (!startF) return null
  const startParsed = parseIcsDateTime(startF.value, startF.params)
  if (!startParsed) return null
  let end: Date
  if (cur.DTEND) {
    const endParsed = parseIcsDateTime(cur.DTEND.value, cur.DTEND.params)
    if (endParsed && endParsed.date.getTime() > startParsed.date.getTime()) {
      end = endParsed.date
    } else if (startParsed.allDay) {
      end = new Date(startParsed.date.getTime() + 86400_000)
    } else {
      end = new Date(startParsed.date.getTime() + 3600_000) // DTEND 缺失兜底 1 小时
    }
  } else if (startParsed.allDay) {
    end = new Date(startParsed.date.getTime() + 86400_000)
  } else {
    end = new Date(startParsed.date.getTime() + 3600_000) // DTEND 缺失兜底 1 小时
  }
  return {
    uid: cur.UID?.value || undefined,
    title: cur.SUMMARY ? unescapeText(cur.SUMMARY.value) : '',
    location: cur.LOCATION ? unescapeText(cur.LOCATION.value) : undefined,
    description: cur.DESCRIPTION ? unescapeText(cur.DESCRIPTION.value) : undefined,
    start: startParsed.date,
    end,
    allDay: startParsed.allDay,
    rrule: cur.RRULE?.value || undefined,
  }
}

/**
 * 解析 ICS 文本为事件列表。只取 VEVENT 块；解析失败/缺 DTSTART 的块被丢弃，
 * 绝不影响其它事件。非 VCALENDAR 内容（VTIMEZONE 等）自然忽略。
 */
export function parseIcs(text: string): IcsEvent[] {
  const events: IcsEvent[] = []
  let cur: Record<string, IcsField> | null = null
  for (const line of unfoldLines(text)) {
    if (!line.trim()) continue
    const upper = line.toUpperCase()
    if (upper.startsWith('BEGIN:VEVENT')) {
      cur = {}
      continue
    }
    if (upper.startsWith('END:VEVENT')) {
      if (cur) {
        const ev = buildEvent(cur)
        if (ev) events.push(ev)
      }
      cur = null
      continue
    }
    if (!cur) continue
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    const left = line.slice(0, idx)
    const value = line.slice(idx + 1)
    const semi = left.indexOf(';')
    const name = (semi >= 0 ? left.slice(0, semi) : left).trim().toUpperCase()
    if (!name) continue
    cur[name] = { value, params: parseParams(semi >= 0 ? left.slice(semi + 1) : '') }
  }
  return events
}

// ── 抓取 ──────────────────────────────────────────────

/**
 * 拉取一个 ICS 订阅源文本。超时（默认 10s）+ 体积上限（默认 2MB，边读边计超限即断）
 * + 可选 Basic Auth。非 http(s) 地址直接拒绝。
 */
export async function fetchIcsText(url: string, opts: IcsFetchOptions = {}): Promise<string> {
  if (!/^https?:\/\//i.test(url)) throw new Error('订阅地址必须是 http(s) URL')
  const timeoutMs = opts.timeoutMs ?? 10_000
  const maxBytes = opts.maxBytes ?? 2 * 1024 * 1024
  const headers: Record<string, string> = { Accept: 'text/calendar, text/plain;q=0.9, */*;q=0.8' }
  if (opts.username && opts.password) {
    headers.Authorization = 'Basic ' + Buffer.from(opts.username + ':' + opts.password, 'utf8').toString('base64')
  }
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' })
  if (!res.ok) throw new Error('订阅源返回 HTTP ' + res.status)
  // 有界读体：边读边计，超限即取消，防异常订阅源撑爆内存
  if (!res.body) {
    const text = await res.text()
    if (text.length > maxBytes) throw new Error('订阅源超过大小上限 ' + maxBytes + ' 字节')
    return text
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value?.byteLength ?? 0
      if (total > maxBytes) {
        try { await reader.cancel() } catch { /* ignore */ }
        throw new Error('订阅源超过大小上限 ' + maxBytes + ' 字节')
      }
      if (value) chunks.push(value)
    }
  } finally {
    try { reader.releaseLock() } catch { /* ignore */ }
  }
  return Buffer.concat(chunks).toString('utf8')
}
