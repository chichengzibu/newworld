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
 *   · 计数路(残余修正):failCount24h 由专用持久失败日志派生(schedule.failLog:
 *     fail 时追加+即时持久化,独立于推送开关,免疫 schedule.history 的 100 条截断;
 *     键缺失时一次性从旧 history 派生种子迁移,见【迁移】组),
 *     fail 时先广播 'schedule:fail-count'(开关关也广播,角标/横幅仍可见)。
 *   · OS 通知可观测(残余B):showOsNotification 的已发出/跳过决策落 info 日志
 *     (带 kind/taskId/title),是 e2e 日志证据路断言面。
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
      set: (key: string, value: unknown) => {
        state.config[key] = value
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
    // 【残余B】OS 通知调用点落 info 日志(日志文件是 e2e/线上排查的可观测面)
    expect(state.logs.info).toHaveBeenCalledWith(
      expect.stringContaining('[ScheduleNotifier] 系统通知已发出'),
      expect.objectContaining({ title: expect.any(String) }),
    )
  })

  it('fail 开关关 → 意图不发射、系统通知不弹;但计数广播仍发(角标/横幅可见)', () => {
    state.config['schedule.notify.fail'] = false
    // 预置一条窗口内失败:验证开关关时「读旧日志 + 追加本次」都照走(计数 = 旧1 + 新1)
    state.config['schedule.failLog'] = [Date.now() - 60_000]
    const n = freshNotifier()
    n.notify('fail', TASK, { reason: 'x' })
    expect(n.listIntents()).toHaveLength(0)
    expect(state.osShown).toHaveLength(0)
    // 意图线静默、计数线照走:保真修正的钉 point —— 推送关时仅 rail 角标与失败横幅可见
    expect(state.sent.filter((s) => s.channel === 'schedule:notification')).toHaveLength(0)
    const countSend = state.sent.find((s) => s.channel === 'schedule:fail-count')
    expect(countSend).toBeDefined()
    expect((countSend?.intent as { count: number }).count).toBe(2)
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
    // 【残余B】跳过决策同样落日志(e2e 按 sent|skipped 任一决策行钉「调用点被到达」)
    expect(state.logs.info).toHaveBeenCalledWith(
      expect.stringContaining('[ScheduleNotifier] 系统通知跳过'),
      expect.objectContaining({ title: expect.any(String) }),
    )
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
  it('failLog 缺键/为空 → 计数为 0', () => {
    const n = freshNotifier()
    expect(n.failCount24h()).toBe(0)
  })

  it('由 failLog 派生:只数 24h 窗口内的时间戳', () => {
    const now = Date.now()
    state.config['schedule.failLog'] = [
      now - 60_000, // 窗口内 → 计
      now - 23 * 60 * 60 * 1000, // 窗口近缘 → 计
      now - 24 * 60 * 60 * 1000 - 60_000, // 窗口外 → 不计
    ]
    const n = freshNotifier()
    expect(n.failCount24h()).toBe(2)
  })

  it('脏条目(非正有限数)与非数组存储 → 过滤/视空日志', () => {
    const now = Date.now()
    state.config['schedule.failLog'] = ['abc', null, undefined, -5, 0, NaN, now - 1_000]
    const n = freshNotifier()
    expect(n.failCount24h()).toBe(1)
    // 非数组(存储损坏)→ 视空日志,不抛
    ;(ScheduleNotifier as any).instance = undefined
    state.config['schedule.failLog'] = { garbage: true }
    expect(ScheduleNotifier.getInstance().failCount24h()).toBe(0)
  })

  it('ConfigStore 读取异常 → failCount24h fail-closed 到 0,notify 不抛且不覆写持久数据', () => {
    state.config['schedule.failLog'] = [Date.now() - 1_000]
    state.throwOnGet = true
    const n = freshNotifier()
    expect(n.failCount24h()).toBe(0)
    expect(() => n.notify('fail', TASK, { reason: 'x' })).not.toThrow()
    // 读失败不得触发回写:旧持久日志原样保留(防「看似为空的日志」覆盖真实数据)
    expect(state.config['schedule.failLog']).toHaveLength(1)
  })

  it('历史截断免疫:24h 内 150 次失败全部计数(旧实现按 100 条截断会少计)', () => {
    const now = Date.now()
    // 150 条间隔 1 分钟的失败(~2.5h 跨度,全部在窗):schedule.history 会在此截到 100 条,
    // failLog 是独立专用日志,应全数计入;追加第 151 次失败后计数与持久化同步 +1
    state.config['schedule.failLog'] = Array.from({ length: 150 }, (_, i) => now - i * 60_000)
    const n = freshNotifier()
    expect(n.failCount24h()).toBe(150)
    n.notify('fail', TASK, { reason: 'x' })
    expect(n.failCount24h()).toBe(151)
    expect(state.config['schedule.failLog']).toHaveLength(151)
  })

  it('重启持久化:单例重建后从持久 failLog 读回计数,新失败继续累加', () => {
    const n1 = freshNotifier()
    n1.notify('fail', TASK, { reason: 'x' })
    expect(n1.failCount24h()).toBe(1)
    // 模拟应用重启:重建单例(新实例缓存为空,必须从 ConfigStore 重读)
    ;(ScheduleNotifier as any).instance = undefined
    const n2 = ScheduleNotifier.getInstance()
    expect(n2.failCount24h()).toBe(1)
    n2.notify('fail', TASK, { reason: 'y' })
    expect(n2.failCount24h()).toBe(2)
    expect(state.config['schedule.failLog']).toHaveLength(2)
  })

  it('修剪:超出 24h+2h 保留窗的条目在追加时丢弃;上限 5000 条', () => {
    const now = Date.now()
    const stale = now - (24 * 60 * 60 * 1000 + 3 * 60 * 60 * 1000) // 27h 前,超保留窗
    // 升序种子(旧→新,与生产追加序一致):~14.2h 跨度,全在计数窗内
    const recent = Array.from({ length: 5099 }, (_, i) => now - (5098 - i) * 10_000)
    state.config['schedule.failLog'] = [stale, ...recent]
    const n = freshNotifier()
    n.notify('fail', TASK, { reason: 'x' })
    const persisted = state.config['schedule.failLog'] as number[]
    expect(persisted).toHaveLength(5000) // 5099+1=5100 → slice(-5000) 裁掉最旧 100 条
    expect(persisted).not.toContain(stale) // 保留窗外条目被修剪
    expect(persisted[0]).toBeGreaterThan(stale)
    expect(persisted[persisted.length - 1]).toBeGreaterThanOrEqual(now)
    expect(n.failCount24h()).toBe(5000) // 余下 5000 条全在 24h 计数窗内
  })

  it('【迁移A】缺键+有 history → 从 history 派生种子,计数含种子并落盘', () => {
    const now = Date.now()
    state.config['schedule.history'] = [
      { status: 'failed', startTime: now - 60_000 }, // 保留窗+计数窗内 → 种子
      { status: 'failed', startTime: now - 27 * 60 * 60 * 1000 }, // 超 24h+2h 保留窗 → 不种子
      { status: 'failed' }, // 缺 startTime → 不种子
      { status: 'success', startTime: now - 1_000 }, // 非 failed → 不种子
    ]
    const n = freshNotifier()
    // 只有 1 条落在 24h 计数窗内 → 计数含种子
    expect(n.failCount24h()).toBe(1)
    // 种子已落盘(键从此存在):「重启」重建后仍计 1,不再重复迁移
    expect(state.config['schedule.failLog']).toEqual([now - 60_000])
    ;(ScheduleNotifier as any).instance = undefined
    expect(ScheduleNotifier.getInstance().failCount24h()).toBe(1)
    // 迁移后新失败走正常追加路:计数 +1,种子不丢
    n.notify('fail', TASK, { reason: 'x' })
    expect(n.failCount24h()).toBe(2)
    expect(state.config['schedule.failLog']).toHaveLength(2)
  })

  it('【迁移A】键存在(含空数组)→ 不迁移,history 不参与计数', () => {
    const now = Date.now()
    state.config['schedule.history'] = [
      { status: 'failed', startTime: now - 60_000 },
      { status: 'failed', startTime: now - 2 * 60_000 },
    ]
    // 空数组 = 合法空日志(非「缺失」):不得迁移,history 不得渗入
    state.config['schedule.failLog'] = []
    const n = freshNotifier()
    expect(n.failCount24h()).toBe(0)
    expect(state.config['schedule.failLog']).toEqual([])
    // 键存在且非空:计数只来自 failLog
    state.config['schedule.failLog'] = [now - 30_000]
    ;(ScheduleNotifier as any).instance = undefined
    expect(ScheduleNotifier.getInstance().failCount24h()).toBe(1)
  })

  it('【迁移A】缺键且 history 缺失 → 空日志不炸,空种子仍落盘保幂等', () => {
    const n = freshNotifier()
    expect(n.failCount24h()).toBe(0)
    // 空种子也落盘(键存在 → 下次启动不再迁移,幂等标记)
    expect(state.config['schedule.failLog']).toEqual([])
    // 后续 fail 路不受影响:追加 → 计数 1
    n.notify('fail', TASK, { reason: 'x' })
    expect(n.failCount24h()).toBe(1)
  })

  it('【迁移A】损坏存储(非数组且非缺失)→ 视空日志,不迁移不覆写', () => {
    state.config['schedule.failLog'] = { garbage: true }
    state.config['schedule.history'] = [{ status: 'failed', startTime: Date.now() }]
    const n = freshNotifier()
    expect(n.failCount24h()).toBe(0)
    // 损坏形态 ≠ 缺失:不迁移、不覆写(防迁移把损坏数据「洗白」成合法状态)
    expect(state.config['schedule.failLog']).toEqual({ garbage: true })
  })

  it('非 fail kind 不广播计数;fail 才广播', () => {
    const n = freshNotifier()
    n.notify('success', TASK)
    n.notify('expire', TASK)
    n.notify('cancel', TASK)
    expect(state.sent.filter((s) => s.channel === 'schedule:fail-count')).toHaveLength(0)
    // 非 fail kind 也不写失败日志(计数只在 fail 时追加)
    expect(state.config['schedule.failLog']).toBeUndefined()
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

/**
 * 【inc-438】任务级失败推送开关:ScheduleTask.notifyOnFailure=false 只抑制该任务的
 * fail 意图(缓冲/广播/系统通知三路皆静默),计数路(fail-count 广播 + failLog 持久化)
 * 照走 —— 与全局开关的「计数路照走」纪律同款;true/缺省行为不变(旧数据向后兼容)。
 */
describe('ScheduleNotifier 任务级失败推送开关 (inc-438)', () => {
  beforeEach(() => {
    state.windows = [makeWindow()]
  })

  it('notifyOnFailure=false:fail 意图不发射,计数路仍走', () => {
    const n = freshNotifier()
    n.notify('fail', { ...TASK, notifyOnFailure: false }, { reason: 'boom' })
    expect(state.sent.filter((s) => s.channel === 'schedule:notification')).toHaveLength(0)
    expect(state.osShown).toHaveLength(0)
    expect(n.listIntents()).toHaveLength(0)
    // 计数路:fail-count 广播 + failLog 持久化(角标/横幅不受任务级开关影响)
    expect(state.sent.filter((s) => s.channel === 'schedule:fail-count')).toHaveLength(1)
    expect(Array.isArray(state.config['schedule.failLog'])).toBe(true)
  })

  it('notifyOnFailure=true 与缺省:照常发射(向后兼容)', () => {
    const n = freshNotifier()
    n.notify('fail', { ...TASK, notifyOnFailure: true }, { reason: 'boom' })
    n.notify('fail', TASK, { reason: 'boom' })
    expect(state.sent.filter((s) => s.channel === 'schedule:notification')).toHaveLength(2)
    expect(state.osShown).toHaveLength(2)
  })

  it('任务级开关不越权:expire/success 不受 notifyOnFailure 影响', () => {
    const n = freshNotifier()
    state.config['schedule.notify.success'] = true
    n.notify('success', { ...TASK, notifyOnFailure: false })
    n.notify('expire', { ...TASK, notifyOnFailure: false })
    const kinds = state.sent
      .filter((s) => s.channel === 'schedule:notification')
      .map((s) => (s.intent as { kind: string }).kind)
    expect(kinds).toEqual(['success', 'expire'])
  })
})
