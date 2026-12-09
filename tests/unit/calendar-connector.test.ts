/**
 * CalendarConnector 测试
 *
 * 【这个测试守的是什么】
 * 此前的实现对所有 verb 都返回 `ok: true` + 硬编码的假日程
 * （"今日会议 10:00-11:00"、"午休"、"项目复盘"）。
 *
 * 危险之处在于：D3RemoteCommand 会调它，用户问"今天有什么安排"，
 * 得到的是一份**编造的日程**，且界面完全没有提示这是假的。
 * 返回 ok:true 还会让上层的模型把它当成真实结果继续推理。
 *
 * 所以这里锁死一条底线：**未接入真实 API 时，必须显式失败，绝不返回数据。**
 * 将来接了真实日历，把 ok:false 的断言改成 mock provider 的结果即可，
 * 但"不许伪造"这条不能松。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-test') },
}))

// inc-38：CalendarConfigStore 内存 mock —— 未配置用例走默认空配置；
// 配置用例在用例内写入 mocks.config，afterEach 复位。
const mocks = vi.hoisted(() => ({
  config: { sources: [] } as { sources: Array<Record<string, unknown>> },
}))

vi.mock('../../electron/connector/CalendarConfigStore', () => ({
  CalendarConfigStore: {
    getInstance: () => ({
      get: () => mocks.config,
    }),
  },
}))
const { CalendarConnector } = await import('../../electron/connector/CalendarConnector')

describe('CalendarConnector 未接入时的行为', () => {
  const connector = new CalendarConnector()
  const ctx = { userId: 'u1' } as never

  const verbs = ['list_today', 'list_upcoming', 'add_event', 'find_free_slot'] as const

  for (const verb of verbs) {
    it(`${verb} → 显式失败，不返回任何数据`, async () => {
      const r = await connector.execute({ verb, args: {} } as never, ctx)
      expect(r.ok, `${verb} 未接入时必须 ok:false`).toBe(false)
      expect(r.data, `${verb} 不得返回伪造数据`).toBeUndefined()
      expect(r.error).toBeTruthy()
      expect(r.error).toContain('日历未接入')
    })
  }

  it('错误信息告诉用户该怎么做（不是干巴巴的报错）', async () => {
    const r = await connector.execute({ verb: 'list_today', args: {} } as never, ctx)
    expect(r.error).toContain('设置')
  })

  it('未知 verb 仍然报错', async () => {
    const r = await connector.execute({ verb: 'nonsense', args: {} } as never, ctx)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('unknown verb')
  })

  it('回归护栏：不得出现"今日会议/午休/项目复盘"这类硬编码假日程', () => {
    // 直接读源码断言 —— 有人把假数据加回来会立刻失败。
    // 必须先剥掉注释：说明性注释里提到这些词是正常的（本文件头部就写了
    // "此前的实现是硬编码的今日会议/午休/项目复盘"），只有**代码里**出现才算回归。
    const raw = require('node:fs').readFileSync(
      require('node:path').resolve(__dirname, '../../electron/connector/CalendarConnector.ts'),
      'utf8',
    )
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    for (const fake of ['今日会议', '午休', '项目复盘', 'W8+ stub']) {
      expect(code.includes(fake), `代码里出现了伪造数据"${fake}"`).toBe(false)
    }
  })
})

describe('CalendarConnector 配置 ICS 订阅源后（inc-37）', () => {
  const ctx = { userId: 'u1' } as never
  const connector = new CalendarConnector()

  afterEach(() => {
    vi.unstubAllGlobals()
    mocks.config = { sources: [] }
  })

  /** 今天 hour 点的本地 Date（分秒归零） */
  function todayAt(hour: number): Date {
    const d = new Date()
    d.setHours(hour, 0, 0, 0)
    return d
  }

  /** 浮空 ICS 时间串（本地口径） */
  function floating(d: Date): string {
    const p = (n: number): string => String(n).padStart(2, '0')
    return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + 'T' + p(d.getHours()) + p(d.getMinutes()) + '00'
  }

  /** 组装含多个 VEVENT 块的最小 ICS 文档 */
  function icsOfEvents(events: string[][]): string {
    const out = ['BEGIN:VCALENDAR', 'VERSION:2.0']
    for (const lines of events) {
      out.push('BEGIN:VEVENT', ...lines, 'END:VEVENT')
    }
    out.push('END:VCALENDAR')
    return out.join('\r\n')
  }

  it('list_today：只收录今天的真实日程', async () => {
    mocks.config = {
      sources: [{ url: 'https://cal.example.com/today.ics', label: '工作日历' }],
    }
    const today = todayAt(10)
    const tomorrow = new Date(today.getTime() + 86400_000)
    const ics = icsOfEvents([
      ['SUMMARY:今日评审', 'DTSTART:' + floating(today), 'DTEND:' + floating(new Date(today.getTime() + 3600_000))],
      ['SUMMARY:明日安排', 'DTSTART:' + floating(tomorrow), 'DTEND:' + floating(new Date(tomorrow.getTime() + 3600_000))],
    ])
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, status: 200, body: null, text: async () => ics,
    })))
    const r = await connector.execute({ verb: 'list_today', args: {} } as never, ctx)
    expect(r.ok).toBe(true)
    const data = r.data as Array<{ title: string; start: string; end: string; date?: string }>
    expect(data).toHaveLength(1)
    expect(data[0].title).toBe('今日评审')
    expect(data[0].start).toBe('10:00')
    expect(data[0].end).toBe('11:00')
    expect(data[0].date).toBeUndefined()
  })

  it('list_upcoming：days 窗口聚合并带 date', async () => {
    mocks.config = { sources: [{ url: 'https://cal.example.com/upcoming.ics' }] }
    const today = todayAt(10)
    const tomorrow = new Date(today.getTime() + 86400_000)
    const ics = icsOfEvents([
      ['SUMMARY:今天', 'DTSTART:' + floating(today), 'DTEND:' + floating(new Date(today.getTime() + 3600_000))],
      ['SUMMARY:明天', 'DTSTART:' + floating(tomorrow), 'DTEND:' + floating(new Date(tomorrow.getTime() + 3600_000))],
    ])
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true, status: 200, body: null, text: async () => ics,
    })))
    const r = await connector.execute({ verb: 'list_upcoming', args: { days: 2 } } as never, ctx)
    expect(r.ok).toBe(true)
    const data = r.data as Array<{ title: string; date?: string }>
    expect(data.map((e) => e.title)).toEqual(['今天', '明天'])
    expect(data[0].date).toMatch(/^\d{1,2}-\d{2}$/)
  })

  it('TTL 缓存：同一订阅源窗口内不重复拉取', async () => {
    mocks.config = { sources: [{ url: 'https://cal.example.com/cache.ics' }] }
    const today = todayAt(10)
    const ics = icsOfEvents([['SUMMARY:缓存', 'DTSTART:' + floating(today), 'DTEND:' + floating(new Date(today.getTime() + 3600_000))]])
    const fetchMock = vi.fn(async () => ({
      ok: true, status: 200, body: null, text: async () => ics,
    }))
    vi.stubGlobal('fetch', fetchMock)
    const r1 = await connector.execute({ verb: 'list_today', args: {} } as never, ctx)
    const r2 = await connector.execute({ verb: 'list_today', args: {} } as never, ctx)
    expect(r1.ok).toBe(true)
    expect(r2.ok).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('全部订阅源失败 → 显式 ok:false，不返回空列表', async () => {
    mocks.config = { sources: [{ url: 'https://cal.example.com/bad.ics' }] }
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: false, status: 500, body: null, text: async () => '',
    })))
    const r = await connector.execute({ verb: 'list_today', args: {} } as never, ctx)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('日历订阅全部拉取失败')
  })

  it('部分订阅源失败不影响其它源', async () => {
    mocks.config = {
      sources: [
        { url: 'https://cal.example.com/ok.ics', label: '好源' },
        { url: 'https://cal.example.com/bad-partial.ics', label: '坏源' },
      ],
    }
    const today = todayAt(10)
    const ics = icsOfEvents([['SUMMARY:保留', 'DTSTART:' + floating(today), 'DTEND:' + floating(new Date(today.getTime() + 3600_000))]])
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('bad-partial')) {
        return { ok: false, status: 500, body: null, text: async () => '' }
      }
      return { ok: true, status: 200, body: null, text: async () => ics }
    }))
    const r = await connector.execute({ verb: 'list_today', args: {} } as never, ctx)
    expect(r.ok).toBe(true)
    const data = r.data as Array<{ title: string }>
    expect(data.map((e) => e.title)).toEqual(['保留'])
  })

  it('订阅源账号口令进 Basic Auth 头', async () => {
    mocks.config = {
      sources: [{ url: 'https://cal.example.com/auth.ics', username: 'u', password: 'p' }],
    }
    const fetchMock = vi.fn(async (_url: string, _init: unknown) => ({
      ok: true, status: 200, body: null, text: async () => '',
    }))
    vi.stubGlobal('fetch', fetchMock)
    const r = await connector.execute({ verb: 'list_today', args: {} } as never, ctx)
    expect(r.ok).toBe(true)
    const init = fetchMock.mock.calls[0][1] as { headers: Record<string, string> }
    expect(init.headers.Authorization).toBe('Basic ' + Buffer.from('u:p', 'utf8').toString('base64'))
  })

  it('已配置订阅源时 add_event 明确告知只读', async () => {
    mocks.config = { sources: [{ url: 'https://cal.example.com/ro.ics' }] }
    const r = await connector.execute({ verb: 'add_event', args: {} } as never, ctx)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('日历订阅 v1 只读')
  })

  it('enabled:false 时维持「日历未接入」语义', async () => {
    mocks.config = {
      enabled: false,
      sources: [{ url: 'https://cal.example.com/disabled.ics' }],
    }
    const r = await connector.execute({ verb: 'list_today', args: {} } as never, ctx)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('日历未接入')
  })
})

describe('CalendarConnector 时间范围与闲忙（inc-52）', () => {
  const ctx = { userId: 'u1' } as never
  const connector = new CalendarConnector()

  afterEach(() => {
    vi.unstubAllGlobals()
    mocks.config = { sources: [] }
  })

  /** 今天 hour 点的本地 Date（分秒归零） */
  function todayAt(hour: number): Date {
    const d = new Date()
    d.setHours(hour, 0, 0, 0)
    return d
  }

  /** 浮空 ICS 时间串（本地口径） */
  function floating(d: Date): string {
    const p = (n: number): string => String(n).padStart(2, '0')
    return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + 'T' + p(d.getHours()) + p(d.getMinutes()) + '00'
  }

  /** 组装含多个 VEVENT 块的最小 ICS 文档 */
  function icsOfEvents(events: string[][]): string {
    const out = ['BEGIN:VCALENDAR', 'VERSION:2.0']
    for (const lines of events) {
      out.push('BEGIN:VEVENT', ...lines, 'END:VEVENT')
    }
    out.push('END:VCALENDAR')
    return out.join('\r\n')
  }

  /** 本地 YYYY-MM-DD */
  function ymd(d: Date): string {
    const p = (n: number): string => String(n).padStart(2, '0')
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
  }

  /** 今天午夜 / 明天午夜（feedCache 模块级，各用例用不同订阅源 URL 防串扰） */
  function dayBounds(): { d0: Date; d1: Date } {
    const d0 = new Date()
    d0.setHours(0, 0, 0, 0)
    return { d0, d1: new Date(d0.getTime() + 86400_000) }
  }

  it('list_range：只收录 [start, end) 窗口内的真实日程（end 开区间上界）', async () => {
    mocks.config = { sources: [{ url: 'https://cal.example.com/range.ics' }] }
    const { d0, d1 } = dayBounds()
    const today = todayAt(10)
    const tomorrow = new Date(today.getTime() + 86400_000)
    const ics = icsOfEvents([
      ['SUMMARY:今日评审', 'DTSTART:' + floating(today), 'DTEND:' + floating(new Date(today.getTime() + 3600_000))],
      ['SUMMARY:明日安排', 'DTSTART:' + floating(tomorrow), 'DTEND:' + floating(new Date(tomorrow.getTime() + 3600_000))],
    ])
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, body: null, text: async () => ics })))
    const r = await connector.execute({ verb: 'list_range', args: { start: ymd(d0), end: ymd(d1) } } as never, ctx)
    expect(r.ok).toBe(true)
    const data = r.data as Array<{ title: string; start: string; date?: string }>
    expect(data).toHaveLength(1)
    expect(data[0].title).toBe('今日评审')
    expect(data[0].start).toBe('10:00')
    expect(data[0].date).toMatch(/^\d{1,2}-\d{2}$/)
  })

  it('list_range：缺 start/end、无法解析、空窗口都显式拒绝', async () => {
    mocks.config = { sources: [{ url: 'https://cal.example.com/range-validate.ics' }] }
    const { d0 } = dayBounds()
    const noStart = await connector.execute({ verb: 'list_range', args: { end: ymd(d0) } } as never, ctx)
    expect(noStart.ok).toBe(false)
    expect(noStart.error).toContain('缺少 start')
    const noEnd = await connector.execute({ verb: 'list_range', args: { start: ymd(d0) } } as never, ctx)
    expect(noEnd.ok).toBe(false)
    expect(noEnd.error).toContain('缺少 end')
    const badParse = await connector.execute({ verb: 'list_range', args: { start: 'not-a-date', end: ymd(d0) } } as never, ctx)
    expect(badParse.ok).toBe(false)
    expect(badParse.error).toContain('无法解析')
    const reversed = await connector.execute({ verb: 'list_range', args: { start: ymd(d0), end: ymd(d0) } } as never, ctx)
    expect(reversed.ok).toBe(false)
    expect(reversed.error).toContain('必须晚于')
  })

  it('find_free_slot：按真实事件计算工作时间窗内的空闲时段', async () => {
    mocks.config = { sources: [{ url: 'https://cal.example.com/freeslot.ics' }] }
    const { d0, d1 } = dayBounds()
    const busy1 = todayAt(10)
    const busy2 = todayAt(11)
    const ics = icsOfEvents([
      ['SUMMARY:会一', 'DTSTART:' + floating(busy1), 'DTEND:' + floating(new Date(busy1.getTime() + 30 * 60_000))],
      ['SUMMARY:会二', 'DTSTART:' + floating(busy2), 'DTEND:' + floating(new Date(busy2.getTime() + 60 * 60_000))],
    ])
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, body: null, text: async () => ics })))
    const r = await connector.execute({
      verb: 'find_free_slot',
      args: { start: ymd(d0), end: ymd(d1), durationMinutes: 30, workStart: '09:00', workEnd: '18:00' },
    } as never, ctx)
    expect(r.ok).toBe(true)
    const data = r.data as { durationMinutes: number; eventCount: number; slots: Array<{ start: string; end: string }> }
    expect(data.durationMinutes).toBe(30)
    expect(data.eventCount).toBe(2)
    expect(data.slots).toEqual([
      { start: '09:00', end: '10:00' },
      { start: '10:30', end: '11:00' },
      { start: '12:00', end: '18:00' },
    ])
  })

  it('find_free_slot：全日事件挡住整天（工作时间窗内无空档）', async () => {
    mocks.config = { sources: [{ url: 'https://cal.example.com/freeslot-allday.ics' }] }
    const { d0, d1 } = dayBounds()
    const ics = icsOfEvents([
      ['SUMMARY:公司外训', 'DTSTART;VALUE=DATE:' + floating(d0).slice(0, 8), 'DTEND;VALUE=DATE:' + floating(d1).slice(0, 8)],
    ])
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, body: null, text: async () => ics })))
    const r = await connector.execute({
      verb: 'find_free_slot',
      args: { start: ymd(d0), end: ymd(d1), workStart: '09:00', workEnd: '18:00' },
    } as never, ctx)
    expect(r.ok).toBe(true)
    const data = r.data as { eventCount: number; slots: unknown[] }
    expect(data.eventCount).toBe(1)
    expect(data.slots).toHaveLength(0)
  })

  it('find_free_slot：durationMinutes 非法、workStart 无效、workEnd<=workStart 显式拒绝', async () => {
    mocks.config = { sources: [{ url: 'https://cal.example.com/freeslot-validate.ics' }] }
    const { d0, d1 } = dayBounds()
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, body: null, text: async () => 'BEGIN:VCALENDAR\r\nEND:VCALENDAR' })))
    const badDuration = await connector.execute({ verb: 'find_free_slot', args: { start: ymd(d0), end: ymd(d1), durationMinutes: 0 } } as never, ctx)
    expect(badDuration.ok).toBe(false)
    expect(badDuration.error).toContain('durationMinutes 必须是')
    const badClock = await connector.execute({ verb: 'find_free_slot', args: { start: ymd(d0), end: ymd(d1), workStart: '9am' } } as never, ctx)
    expect(badClock.ok).toBe(false)
    expect(badClock.error).toContain('workStart 参数无效')
    const badWork = await connector.execute({ verb: 'find_free_slot', args: { start: ymd(d0), end: ymd(d1), workStart: '18:00', workEnd: '09:00' } } as never, ctx)
    expect(badWork.ok).toBe(false)
    expect(badWork.error).toContain('workEnd 必须晚于')
  })

  it('find_free_slot：全部订阅源失败 → 显式失败，不返回空列表', async () => {
    mocks.config = { sources: [{ url: 'https://cal.example.com/freeslot-bad.ics' }] }
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, body: null, text: async () => '' })))
    const { d0, d1 } = dayBounds()
    const r = await connector.execute({ verb: 'find_free_slot', args: { start: ymd(d0), end: ymd(d1) } } as never, ctx)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('日历订阅全部拉取失败')
  })
})
