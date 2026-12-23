/**
 * New World - ScheduleNotifier 单测 (inc-429「调度产品化三件套」之二 · 主进程通知发射器)
 *
 * 四语义 + 开关门 + zh/en 格式化 + 三路发射 + fail-closed 的行为级证据:
 *   · 开关矩阵:fail/expire/success 各读自己的 ConfigStore 键,缺键回退默认
 *     (fail/expire 开、success 关);开关关时该 kind 意图完全不发射(缓冲/广播/系统通知三路皆静默);
 *     cancel 无用户开关恒发意图,但永不弹系统通知。
 *   · 格式化:app.locale='en-US' → 英文文案;缺失/非法值 → zh-CN 兜底;
 *     fail 的 reason 走 humanizeScheduleError(与渲染端 humanizeError 同口径),空 reason 落兜底句;
 *     success 带 missed 时取补执行文案变体。
 *   · 三路:环形缓冲(上限 50 / listIntents 副本 / clearIntents 复位)+ 广播全部窗口
 *     (单窗失败不影响其余)+ 系统通知(isSupported=false 静默降级)。
 *   · fail-closed:任一路抛异常(如 ConfigStore 读取失败)→ notify 不抛、无意图、只记日志。
 *   · 计数路(保真修正):failCount24h 由注入的运行历史 provider 派生(独立于推送开关),
 *     fail 时先广播 'schedule:fail-count'(开关关也广播,角标/横幅仍可见)。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  throwOnGet: false,
  sent: [] as Array<{ channel: string; intent: unknown }>,
  osShown: [] as Array<{ title: string; body: string }>,
  osSupported: true,
  windows: [] as Array<{ isDestroyed: () => boolean; webContents: { send: (channel: string, intent: unknown) => void } }>,
  logs: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock('electron', () => ({
  Notification: class {
    static isSupported() { return state.osSupported }
    private options: { title: string; body: string }
    constructor(options: { title: string; body: string }) { this.options = options }
    show() { state.osShown.push(this.options) }
  },
  BrowserWindow: {
    getAllWindows: () => state.windows,
  },
}))

vi.mock('../../electron/core/ConfigStore', () => ({
  ConfigStore: {
    getInstance: () => ({
      get: (key: string) => {
        if (state.throwOnGet) throw new Error('config store unavailable')
        return state.config[key]
      },
    }),
  },
}))

vi.mock('../../electron/core/LogManager', () => ({
  LogManager: { getInstance: () => state.logs },
}))

import { ScheduleNotifier } from '../../electron/task/ScheduleNotifier'

const TASK = { id: 'task_a', name: '任务A' }

function makeWindow(failSend = false) {
  return {
    isDestroyed: () => false,
    webContents: {
      send: (channel: string, intent: unknown) => {
        if (failSend) throw new Error('window gone')
        state.sent.push({ channel, intent })
      },
    },
  }
}

/** 取(必要时新建)单例并复位发射记录;开关在调用前写入 state.config。 */
function freshNotifier(): ScheduleNotifier {
  const instance = ScheduleNotifier.getInstance()
  instance.clearIntents()
  state.sent = []
  state.osShown = []
  return instance
}

beforeEach(() => {
  vi.clearAllMocks()
  state.config = {}
  state.throwOnGet = false
  state.sent = []
  state.osShown = []
  state.osSupported = true
  state.windows = [makeWindow()]
  ;(ScheduleNotifier as any).instance = undefined
})

describe('ScheduleNotifier: 开关矩阵', () => {
  it('fail 默认开:意图 + 广播 + 系统通知三路齐发', () => {
    const n = freshNotifier()
    n.notify('fail', TASK, { reason: 'ENOENT: no such file', logId: 'log_9' })
    const intents = n.listIntents()
    expect(intents).toHaveLength(1)
    expect(intents[0].kind).toBe('fail')
    expect(intents[0].taskId).toBe('task_a')
    expect(intents[0].taskName).toBe('任务A')
    expect(intents[0].params).toEqual({ reason: 'ENOENT: no such file', logId: 'log_9' })
    // 计数路与意图路分线:fail 时先 schedule:fail-count(角标/横幅同源),再 schedule:notification
    const countSends = state.sent.filter((s) => s.channel === 'schedule:fail-count')
    const notifySends = state.sent.filter((s) => s.channel === 'schedule:notification')
    expect(countSends).toHaveLength(1)
    expect(notifySends).toHaveLength(1)
    expect(state.osShown).toHaveLength(1)
    expect(state.osShown[0].title).toContain('任务A')
  })

  it('fail 开关关 → 意图不发射、系统通知不弹;但计数广播仍发(角标/横幅可见)', () => {
    state.config['schedule.notify.fail'] = false
    const n = freshNotifier()
    n.setHistoryProvider(() => [
      { status: 'failed', startTime: Date.now() },
      { status: 'success', startTime: Date.now() },
    ])
    n.notify('fail', TASK, { reason: 'x' })
    expect(n.listIntents()).toHaveLength(0)
    expect(state.osShown).toHaveLength(0)
    // 意图线静默、计数线照走:保真修正的钉 point —— 推送关时仅 rail 角标与失败横幅可见
    expect(state.sent.filter((s) => s.channel === 'schedule:notification')).toHaveLength(0)
    const countSend = state.sent.find((s) => s.channel === 'schedule:fail-count')
    expect(countSend).toBeDefined()
    expect((countSend?.intent as { count: number }).count).toBe(1)
  })

  it('expire 开关关 → 不发;默认开 → 发', () => {
    state.config['schedule.notify.expire'] = false
    const off = freshNotifier()
    off.notify('expire', TASK)
    expect(off.listIntents()).toHaveLength(0)
    // 移除开关键回到缺省(fail-closed 到默认开),同一单例再次验证
    delete state.config['schedule.notify.expire']
    const on = freshNotifier()
    on.notify('expire', TASK)
    expect(on.listIntents()).toHaveLength(1)
    expect(on.listIntents()[0].kind).toBe('expire')
  })

  it('success 默认静默(不发);开关打开后发', () => {
    const quiet = freshNotifier()
    quiet.notify('success', TASK)
    expect(quiet.listIntents()).toHaveLength(0)
    state.config['schedule.notify.success'] = true
    const loud = freshNotifier()
    loud.notify('success', TASK)
    expect(loud.listIntents()).toHaveLength(1)
    expect(loud.listIntents()[0].kind).toBe('success')
  })

  it('cancel 无开关恒发意图但不弹系统通知;不受其他开关影响', () => {
    state.config['schedule.notify.fail'] = false
    state.config['schedule.notify.expire'] = false
    const n = freshNotifier()
    n.notify('cancel', TASK)
    const intents = n.listIntents()
    expect(intents).toHaveLength(1)
    expect(intents[0].kind).toBe('cancel')
    expect(state.sent).toHaveLength(1)
    expect(state.osShown).toHaveLength(0)
  })
})

describe('ScheduleNotifier: zh/en 格式化', () => {
  it('缺省 locale → 中文标题/正文(reason 人话化)', () => {
    const n = freshNotifier()
    n.notify('fail', TASK, { reason: 'ENOENT' })
    const intent = n.listIntents()[0]
    expect(intent.title).toBe('任务A · 执行失败')
    expect(intent.text).toBe('找不到资源（文件 / API / 页面）')
  })

  it('app.locale=en-US → 英文标题/正文', () => {
    state.config['app.locale'] = 'en-US'
    const n = freshNotifier()
    n.notify('fail', TASK, { reason: 'ENOENT' })
    const intent = n.listIntents()[0]
    expect(intent.title).toBe('任务A · Failed')
    expect(intent.text).toBe('Resource not found (file / API / page)')
  })

  it('非法 locale 值 → zh-CN 兜底', () => {
    state.config['app.locale'] = 'fr-FR'
    const n = freshNotifier()
    n.notify('expire', TASK)
    expect(n.listIntents()[0].title).toBe('任务A · 已到期停用')
  })

  it('fail 空 reason → 兜底句', () => {
    const n = freshNotifier()
    n.notify('fail', TASK, {})
    expect(n.listIntents()[0].text).toBe('执行失败，详情见运行记录')
  })

  it('success 带 missed → 补执行文案变体(zh/en)', () => {
    state.config['schedule.notify.success'] = true
    const zh = freshNotifier()
    zh.notify('success', TASK, { missed: true })
    expect(zh.listIntents()[0].text).toBe('已补执行错过的计划，本次执行成功。')
    state.config['app.locale'] = 'en-US'
    const en = freshNotifier()
    en.notify('success', TASK, { missed: true })
    expect(en.listIntents()[0].text).toBe('A missed run was caught up and completed successfully.')
  })
})

describe('ScheduleNotifier: 环形缓冲与三路发射', () => {
  it('环形缓冲上限 50;listIntents 返回副本;clearIntents 复位', () => {
    state.config['schedule.notify.success'] = true
    const n = freshNotifier()
    for (let i = 0; i < 55; i++) n.notify('success', TASK)
    const listed = n.listIntents()
    expect(listed).toHaveLength(50)
    // 新→旧:at 单调不增
    expect(listed[0].at).toBeGreaterThanOrEqual(listed[49].at)
    // 副本语义:改动返回数组不影响内部缓冲
    listed.length = 1
    expect(n.listIntents()).toHaveLength(50)
    n.clearIntents()
    expect(n.listIntents()).toHaveLength(0)
  })

  it('广播到全部窗口;单窗发送失败不影响其余窗口', () => {
    state.windows = [makeWindow(true), makeWindow()]
    const n = freshNotifier()
    n.notify('cancel', TASK)
    expect(state.sent).toHaveLength(1)
    expect(state.logs.warn).toHaveBeenCalled()
  })

  it('isSupported=false → 系统通知静默降级,意图仍发射', () => {
    state.osSupported = false
    const n = freshNotifier()
    n.notify('fail', TASK, { reason: 'x' })
    expect(n.listIntents()).toHaveLength(1)
    expect(state.osShown).toHaveLength(0)
  })
})

describe('ScheduleNotifier: fail-closed', () => {
  it('ConfigStore 读取异常 → notify 不抛、无意图、只记日志', () => {
    state.throwOnGet = true
    const n = freshNotifier()
    expect(() => n.notify('fail', TASK, { reason: 'x' })).not.toThrow()
    expect(n.listIntents()).toHaveLength(0)
    expect(state.logs.error).toHaveBeenCalled()
  })
})


describe('ScheduleNotifier: 持久失败计数(角标/横幅计数源)', () => {
  it('无 provider → 计数为 0(回退)', () => {
    const n = freshNotifier()
    expect(n.failCount24h()).toBe(0)
  })

  it('由运行历史派生:只数 24h 窗口内的 failed', () => {
    const now = Date.now()
    const n = freshNotifier()
    n.setHistoryProvider(() => [
      { status: 'failed', startTime: now - 60_000 }, // 窗口内 → 计
      { status: 'failed', startTime: now - 23 * 60 * 60 * 1000 }, // 窗口近缘 → 计
      { status: 'failed', startTime: now - 24 * 60 * 60 * 1000 - 60_000 }, // 窗口外 → 不计
      { status: 'success', startTime: now - 1_000 },
      { status: 'cancelled', startTime: now - 1_000 },
      { status: 'running', startTime: now - 1_000 },
    ])
    expect(n.failCount24h()).toBe(2)
  })

  it('failed 条目缺 startTime → 视为窗口外(不误计)', () => {
    const n = freshNotifier()
    n.setHistoryProvider(() => [{ status: 'failed' }])
    expect(n.failCount24h()).toBe(0)
  })

  it('provider 异常 → fail-closed 到 0,notify 不抛', () => {
    const n = freshNotifier()
    n.setHistoryProvider(() => {
      throw new Error('history unavailable')
    })
    expect(n.failCount24h()).toBe(0)
    expect(() => n.notify('fail', TASK, { reason: 'x' })).not.toThrow()
  })

  it('非 fail kind 不广播计数;fail 才广播', () => {
    const n = freshNotifier()
    n.notify('success', TASK)
    n.notify('expire', TASK)
    n.notify('cancel', TASK)
    expect(state.sent.filter((s) => s.channel === 'schedule:fail-count')).toHaveLength(0)
    n.notify('fail', TASK, { reason: 'x' })
    expect(state.sent.filter((s) => s.channel === 'schedule:fail-count')).toHaveLength(1)
  })

  it('计数广播逐窗 fail-closed:单窗异常不影响其余窗口', () => {
    state.windows = [makeWindow(true), makeWindow()]
    const n = freshNotifier()
    n.notify('fail', TASK, { reason: 'x' })
    const countSends = state.sent.filter((s) => s.channel === 'schedule:fail-count')
    expect(countSends).toHaveLength(1) // 仅健康窗口收到
    expect(state.logs.warn).toHaveBeenCalled()
  })
})