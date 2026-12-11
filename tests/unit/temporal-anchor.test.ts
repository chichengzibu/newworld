/**
 * 时间锚点测试(inc-229) —— TemporalAnchor 纯函数 + ChatManager 注入。
 *
 * 【守的是什么】
 *   ① 解析: epoch 往返/日期时间格式/星期(Zeller 独立算法交叉验证, 非同源自证)/
 *      UTC 偏移标签(宿主重算对照)/IANA 回落;
 *   ② 防御: 缺位/非有限/越界 nowMs 回落当前时刻(锚点恒为合法时刻);
 *   ③ 渲染: 三行结构(标题/当前时刻/换算基准声明)+ epoch 直给;
 *   ④ ChatManager 注入: sendMessage 旧通道的系统提示含时间上下文段。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as os from 'os'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => os.tmpdir()), getAppPath: () => os.tmpdir(), getVersion: () => '0.0.0', getName: () => 'newworld', on: vi.fn(), off: vi.fn() },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  dialog: {},
  shell: {},
  globalShortcut: { register: () => true, unregister: () => {} },
  Menu: { buildFromTemplate: () => ({}), setApplicationMenu: () => {} },
  Tray: class { setToolTip() {} setContextMenu() {} on() {} },
  screen: { getPrimaryDisplay: () => ({ workAreaSize: { width: 1920, height: 1080 } }) },
}))
vi.mock('electron-log', () => ({
  default: {
    info: () => {}, warn: () => {}, error: () => {}, debug: () => {},
    transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } },
  },
}))

const { ChatManager } = await import('../../electron/chat/ChatManager')
const { resolveTemporalAnchor, formatTemporalAnchorBlock } = await import('../../electron/core/TemporalAnchor')
const { InstructionGenerator } = await import('../../electron/task/InstructionGenerator')

/** Zeller 同余 —— 独立星期算法(交叉验证实现的 getDay 映射, 避免同源自证)。返回 getDay 口径 0=周日。 */
function zellerWeekday(y: number, m: number, d: number): number {
  let yy = y, mm = m
  if (mm < 3) { mm += 12; yy -= 1 }
  const K = yy % 100, J = Math.floor(yy / 100)
  const h = (d + Math.floor((13 * (mm + 1)) / 5) + K + Math.floor(K / 4) + Math.floor(J / 4) + 5 * J) % 7
  // h: 0=六 1=日 2=一 3=二 4=三 5=四 6=五 → getDay: 0=日..6=六
  return [6, 0, 1, 2, 3, 4, 5][h]
}

describe('甲 解析: resolveTemporalAnchor', () => {
  it('固定时刻: epoch 往返 + 日期时间格式', () => {
    const now = new Date(2026, 11, 12, 5, 47, 32).getTime()
    const a = resolveTemporalAnchor(now)
    expect(a.epochMs).toBe(now)
    expect(a.date).toBe('2026-12-12')
    expect(a.time).toBe('05:47:32')
  })

  it('星期与 Zeller 独立算法交叉验证(含闰日/世纪日/跨月边界)', () => {
    const samples: Array<[number, number, number]> = [
      [2026, 12, 12], [2026, 1, 1], [2026, 2, 28], [2024, 2, 29], [2000, 3, 1], [1999, 12, 31], [2026, 3, 9],
    ]
    for (const [y, m, d] of samples) {
      const now = new Date(y, m - 1, d, 12, 0, 0).getTime()
      const a = resolveTemporalAnchor(now)
      const expectWd = ['日', '一', '二', '三', '四', '五', '六'][zellerWeekday(y, m, d)]
      expect(a.weekday, `${y}-${m}-${d}`).toBe(`周${expectWd}`)
    }
  })

  it('UTC 偏移标签与宿主时区重算对照', () => {
    const now = new Date(2026, 11, 12, 5, 47, 32).getTime()
    const a = resolveTemporalAnchor(now)
    const off = -new Date(now).getTimezoneOffset()
    let expectLabel: string
    if (off === 0) {
      expectLabel = 'UTC'
    } else {
      const sign = off > 0 ? '+' : '-'
      const abs = Math.abs(off)
      const h = Math.floor(abs / 60)
      const m = abs % 60
      expectLabel = `UTC${sign}${h}${m > 0 ? `:${String(m).padStart(2, '0')}` : ''}`
    }
    expect(a.utcOffsetLabel).toBe(expectLabel)
    expect(a.utcOffsetLabel).toMatch(/^UTC([+-]\d{1,2}(:\d{2})?)?$/)
  })

  it('IANA 时区名与 Intl 解析一致', () => {
    const a = resolveTemporalAnchor()
    const host = Intl.DateTimeFormat().resolvedOptions().timeZone
    expect(a.ianaTimeZone).toBe(typeof host === 'string' && host.trim() ? host : 'UTC')
  })

  it('缺位/非有限/越界 nowMs 回落当前时刻(锚点恒为合法时刻)', () => {
    const t0 = Date.now()
    const bads: Array<number | undefined> = [undefined, NaN, Infinity, -Infinity, 1e20]
    for (const bad of bads) {
      const a = resolveTemporalAnchor(bad)
      expect(Math.abs(a.epochMs - t0), `bad=${String(bad)}`).toBeLessThan(5000)
      expect(a.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    }
  })
})

describe('乙 渲染: formatTemporalAnchorBlock', () => {
  it('三行结构: 标题/当前时刻/换算基准声明', () => {
    const now = new Date(2026, 11, 12, 5, 47, 32).getTime()
    const block = formatTemporalAnchorBlock(now)
    const lines = block.split('\n')
    expect(lines.length).toBe(3)
    expect(lines[0]).toBe('## 时间上下文')
    expect(lines[1]).toContain('当前时间: 2026-12-12 05:47:32')
    expect(lines[1]).toContain(`epoch ms ${now}`)
    expect(lines[2]).toContain('以此时刻为基准换算')
  })

  it('默认调用: 锚点为当前时刻(epoch 直给零换算)', () => {
    const t0 = Date.now()
    const block = formatTemporalAnchorBlock()
    expect(block).toContain('## 时间上下文')
    const m = block.match(/epoch ms (\d+)/)
    expect(m).toBeTruthy()
    expect(Math.abs(Number(m![1]) - t0)).toBeLessThan(5000)
  })
})

describe('丙 ChatManager 注入: 时间锚点进系统提示', () => {
  let cm: any

  beforeEach(() => {
    ChatManager.destroy()
    cm = ChatManager.getInstance()
  })

  it('sendMessage 旧通道: 系统提示含时间上下文段(模型获得换算基准)', async () => {
    vi.spyOn((cm as any).modelManager, 'getAllProviders').mockReturnValue([
      { id: 'provider-a', type: 'openai', enabled: true, apiKey: 'test', baseUrl: 'https://api.example.com/v1' },
    ])
    vi.spyOn((cm as any).modelManager, 'getProvider').mockReturnValue({
      id: 'provider-a', name: 'Provider A', type: 'openai', enabled: true, baseUrl: 'https://api.example.com/v1',
    })
    // 旧管道旁路: 无步骤 -> handled=false -> 回落普通对话流(本用例主题是注入)
    vi.spyOn(InstructionGenerator.getInstance(), 'generateTaskSteps').mockResolvedValue([])
    // 提炼链路旁路(本用例主题是注入, 不是学习信号): 空回复蒸馏必然无产出, 直接短路
    vi.spyOn((cm as any).learning, 'distillMemories').mockResolvedValue([])
    const spy = vi.spyOn(cm, 'streamModelResponse').mockResolvedValue(undefined as any)
    const conv = cm.createConversation({ title: 'temporal-anchor' })
    await cm.sendMessage(conv.id, '今天几号?', 'provider-a', 'model-a')
    expect(spy).toHaveBeenCalled()
    const messages = spy.mock.calls[0][4]
    const sys = messages.find((m: any) => m.role === 'system')
    expect(sys.content).toContain('## 时间上下文')
    expect(sys.content).toContain('当前时间:')
    expect(sys.content).toContain('epoch ms')
    expect(sys.content).toContain('以此时刻为基准换算')
  })
})
