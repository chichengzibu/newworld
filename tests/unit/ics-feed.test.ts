/**
 * IcsFeed 测试（inc-37 日历连接器第一层：ICS 订阅解析与抓取）
 *
 * 【这个测试守的是什么】
 * ICS 解析与重复展开是纯函数，用固定样本做确定性验证：
 *   · 折行展开、反转义、UTC/TZID/浮空/全日四种时间口径
 *   · 缺 DTSTART 的坏事件被丢弃且不影响其它事件（红线：解析失败只丢那一件）
 *   · RRULE 展开：DAILY/COUNT、WEEKLY/BYDAY、MONTHLY 月末钳制、UNTIL、YEARLY 退化
 *   · 抓取：非 http 拒绝、HTTP 错误、超时中断、体积上限、Basic Auth
 */
import { describe, it, expect, vi, afterEach } from 'vitest'

const { parseIcs, materializeInRange, fetchIcsText } = await import('../../electron/connector/ics/IcsFeed')

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

/** 今天 hour 点的本地 Date（分秒归零） */
function todayAt(hour: number): Date {
  const d = new Date()
  d.setHours(hour, 0, 0, 0)
  return d
}

/** 浮空 ICS 时间串（本地口径，无 Z 无 TZID）：YYYYMMDDTHHMMSS00 */
function floating(d: Date): string {
  return (
    '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) +
    'T' + pad2(d.getHours()) + pad2(d.getMinutes()) + '00'
  )
}

/** 组装一份含多个 VEVENT 块的最小 ICS 文档 */
function icsOfEvents(events: string[][]): string {
  const out = ['BEGIN:VCALENDAR', 'VERSION:2.0']
  for (const lines of events) {
    out.push('BEGIN:VEVENT', ...lines, 'END:VEVENT')
  }
  out.push('END:VCALENDAR')
  return out.join('\r\n')
}

describe('parseIcs', () => {
  it('浮空时间按本地时区解析', () => {
    const start = todayAt(10)
    const text = icsOfEvents([[
      'SUMMARY:评审',
      'DTSTART:' + floating(start),
      'DTEND:' + floating(new Date(start.getTime() + 3600_000)),
    ]])
    const events = parseIcs(text)
    expect(events).toHaveLength(1)
    expect(events[0].title).toBe('评审')
    expect(events[0].allDay).toBe(false)
    expect(events[0].start.getHours()).toBe(10)
    expect(events[0].end.getHours()).toBe(11)
  })

  it('RFC 5545 折行展开（空格与 Tab 续行）', () => {
    const text = icsOfEvents([[
      'SUMMARY:很长很长的一',
      ' 个标题被折成',
      '\t两行再加一行',
      'DTSTART:20261209T100000Z',
    ]])
    const events = parseIcs(text)
    expect(events).toHaveLength(1)
    expect(events[0].title).toBe('很长很长的一个标题被折成两行再加一行')
  })

  it('全日事件：VALUE=DATE 本地零点，DTEND 缺失兜底 +1 天', () => {
    const text = icsOfEvents([['SUMMARY:假期', 'DTSTART;VALUE=DATE:20261209']])
    const events = parseIcs(text)
    expect(events).toHaveLength(1)
    expect(events[0].allDay).toBe(true)
    expect(events[0].start.getFullYear()).toBe(2026)
    expect(events[0].start.getMonth()).toBe(11)
    expect(events[0].start.getDate()).toBe(9)
    expect(events[0].start.getHours()).toBe(0)
    expect(events[0].end.getTime() - events[0].start.getTime()).toBe(86400_000)
  })

  it('UTC 时间（Z 后缀）转绝对时刻', () => {
    const text = icsOfEvents([['SUMMARY:UTC', 'DTSTART:20261209T100000Z']])
    expect(parseIcs(text)[0].start.toISOString()).toBe('2026-12-09T10:00:00.000Z')
  })

  it('TZID 经 Intl 换算（Asia/Shanghai 10:00 → UTC 02:00）', () => {
    const text = icsOfEvents([['SUMMARY:沪', 'DTSTART;TZID=Asia/Shanghai:20261209T100000']])
    expect(parseIcs(text)[0].start.toISOString()).toBe('2026-12-09T02:00:00.000Z')
  })

  it('缺 DTSTART 的坏事件被丢弃，不影响其它事件', () => {
    const text = [
      'BEGIN:VCALENDAR',
      'BEGIN:VEVENT',
      'SUMMARY:坏事件',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'SUMMARY:好事件',
      'DTSTART:20261209T100000Z',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\n')
    const events = parseIcs(text)
    expect(events).toHaveLength(1)
    expect(events[0].title).toBe('好事件')
  })

  it('文本反转义（反斜杠与换行）', () => {
    const bs = String.fromCharCode(92)
    const text = icsOfEvents([[
      'SUMMARY:甲' + bs + bs + '乙' + bs + 'n戊',
      'DTSTART:20261209T100000Z',
    ]])
    const events = parseIcs(text)
    expect(events[0].title).toBe('甲' + bs + '乙' + String.fromCharCode(10) + '戊')
  })

  it('无冒号的行被跳过，不破坏解析', () => {
    const text = icsOfEvents([[
      'SUMMARY:正常',
      '这行没有冒号',
      'DTSTART:20261209T100000Z',
    ]])
    const events = parseIcs(text)
    expect(events).toHaveLength(1)
    expect(events[0].title).toBe('正常')
  })

  it('RRULE 原文保留', () => {
    const text = icsOfEvents([[
      'SUMMARY:周会',
      'DTSTART:20261209T100000Z',
      'RRULE:FREQ=WEEKLY;BYDAY=MO,WE',
    ]])
    expect(parseIcs(text)[0].rrule).toBe('FREQ=WEEKLY;BYDAY=MO,WE')
  })
})

describe('materializeInRange', () => {
  it('无 RRULE：与窗口重叠即收录，不重叠排除', () => {
    const ev = {
      title: 'x',
      start: new Date(2026, 11, 9, 10, 0),
      end: new Date(2026, 11, 9, 11, 0),
      allDay: false,
    }
    const inWindow = materializeInRange([ev], new Date(2026, 11, 9, 0, 0), new Date(2026, 11, 10, 0, 0))
    expect(inWindow).toHaveLength(1)
    const outWindow = materializeInRange([ev], new Date(2026, 11, 10, 0, 0), new Date(2026, 11, 11, 0, 0))
    expect(outWindow).toHaveLength(0)
  })

  it('RRULE DAILY + COUNT=3：窗口再宽也只展开 3 次', () => {
    const ev = {
      title: 'd',
      start: new Date(2026, 11, 9, 10, 0),
      end: new Date(2026, 11, 9, 11, 0),
      allDay: false,
      rrule: 'FREQ=DAILY;COUNT=3',
    }
    const out = materializeInRange([ev], new Date(2026, 11, 9, 0, 0), new Date(2026, 11, 19, 0, 0))
    expect(out.map((e) => e.start.getDate())).toEqual([9, 10, 11])
    expect(out[2].end.getTime() - out[2].start.getTime()).toBe(3600_000)
  })

  it('RRULE WEEKLY + BYDAY=MO,WE：按周内偏移展开', () => {
    const ev = {
      title: 'w',
      start: new Date(2026, 11, 7, 9, 0), // 2026-12-07 是周一
      end: new Date(2026, 11, 7, 10, 0),
      allDay: false,
      rrule: 'FREQ=WEEKLY;BYDAY=MO,WE',
    }
    const out = materializeInRange([ev], new Date(2026, 11, 7, 0, 0), new Date(2026, 11, 14, 0, 0))
    expect(out.map((e) => e.start.getDate())).toEqual([7, 9])
  })

  it('RRULE MONTHLY：1 月 31 日钳制到 2 月 28 日', () => {
    const ev = {
      title: 'm',
      start: new Date(2026, 0, 31, 10, 0),
      end: new Date(2026, 0, 31, 11, 0),
      allDay: false,
      rrule: 'FREQ=MONTHLY',
    }
    const out = materializeInRange([ev], new Date(2026, 0, 1, 0, 0), new Date(2026, 2, 1, 0, 0))
    expect(out).toHaveLength(2)
    expect(out[1].start.getMonth()).toBe(1)
    expect(out[1].start.getDate()).toBe(28)
    expect(out[1].start.getHours()).toBe(10)
  })

  it('RRULE UNTIL：超过截止日不再展开', () => {
    const ev = {
      title: 'u',
      start: new Date(2026, 11, 9, 10, 0),
      end: new Date(2026, 11, 9, 11, 0),
      allDay: false,
      rrule: 'FREQ=DAILY;UNTIL=20261210T100000',
    }
    const out = materializeInRange([ev], new Date(2026, 11, 9, 0, 0), new Date(2026, 11, 19, 0, 0))
    expect(out.map((e) => e.start.getDate())).toEqual([9, 10])
  })

  it('不支持的 FREQ（YEARLY）退化为单事件，不崩溃', () => {
    const ev = {
      title: 'y',
      start: new Date(2026, 11, 9, 10, 0),
      end: new Date(2026, 11, 9, 11, 0),
      allDay: false,
      rrule: 'FREQ=YEARLY',
    }
    const out = materializeInRange([ev], new Date(2026, 11, 9, 0, 0), new Date(2026, 11, 10, 0, 0))
    expect(out).toHaveLength(1)
  })
})

describe('fetchIcsText', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('非 http(s) 地址直接拒绝', async () => {
    await expect(fetchIcsText('ftp://example.com/a.ics')).rejects.toThrow('http(s)')
  })

  it('成功返回文本', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, status: 200, body: null, text: async () => 'ICS-TEXT',
    })))
    await expect(fetchIcsText('https://example.com/a.ics')).resolves.toBe('ICS-TEXT')
  })

  it('HTTP 非 2xx 抛错', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false, status: 404, body: null, text: async () => '',
    })))
    await expect(fetchIcsText('https://example.com/a.ics')).rejects.toThrow('404')
  })

  it('订阅源账号口令进 Basic Auth 头', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: unknown) => ({
      ok: true, status: 200, body: null, text: async () => 'x',
    }))
    vi.stubGlobal('fetch', fetchMock)
    await fetchIcsText('https://example.com/a.ics', { username: 'u', password: 'p' })
    const init = fetchMock.mock.calls[0][1] as { headers: Record<string, string> }
    expect(init.headers.Authorization).toBe('Basic ' + Buffer.from('u:p', 'utf8').toString('base64'))
  })

  it('响应体超过上限即中断（reader 路径）', async () => {
    const cancel = vi.fn(async () => undefined)
    const releaseLock = vi.fn()
    const chunk = new Uint8Array(600).fill(65)
    let readCount = 0
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, status: 200,
      body: {
        getReader: () => ({
          read: async () => {
            readCount += 1
            return readCount === 1 ? { done: false, value: chunk } : { done: true, value: undefined }
          },
          cancel,
          releaseLock,
        }),
      },
    })))
    await expect(fetchIcsText('https://example.com/a.ics', { maxBytes: 100 })).rejects.toThrow('上限')
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('超时中断', async () => {
    vi.stubGlobal('fetch', vi.fn(
      (_url: string, init: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    ))
    await expect(fetchIcsText('https://example.com/a.ics', { timeoutMs: 50 })).rejects.toThrow('aborted')
  })
})
