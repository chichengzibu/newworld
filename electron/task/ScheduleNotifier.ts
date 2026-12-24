/**
 * New World - 调度通知器（主进程单例 · inc-429「调度产品化三件套」之二）
 *
 * 【要解决的缺口】此前 ScheduleTask 用四处硬编码中文 showNotification 直接弹
 * Electron 系统通知:成功/补执行/取消/失败各一句中文,无开关、无国际化、无渲染端
 * 消费面、无运行历史同源。本通知器把「调度结果 → 用户可感知信号」收拢成单一出口:
 *
 *   四语义 kind(对齐已批准效果图④):
 *     · fail    红,唯一必达 —— 带「查看详情 / 立即重试」双按钮语义(按钮在渲染端
 *               toast 承载,系统通知本身只有标题+正文)
 *     · expire  橙,一次性 —— 语义是「去管理」而非「重试」(任务已停用)
 *     · success 绿,静默降级 —— 默认关(只写运行历史),开启后才发
 *     · cancel  灰,最低优先级 —— 仅确认用户意志;无用户开关,意图恒发但**不弹系统
 *               通知**(用户刚亲手取消,再弹系统是噪音)
 *
 *   发射三路(任一路失败都 fail-closed,catch + 日志,绝不抛崩调度循环):
 *     (a) Electron Notification —— 受各 kind 开关约束(cancel 恒不发)
 *     (b) webContents.send('schedule:notification', intent) 广播全部窗口
 *     (c) 进程内 lastIntents 环形数组(上限 50)+ ipc 'schedule:notifications:list'
 *         供 e2e 探针与渲染端浮面/回放同源读取
 * 另有独立于开关的计数路:fail 时 webContents.send('schedule:fail-count', { count })
 * 广播近 24h 持久失败计数(rail 角标与顶部横幅同源,见【计数源】)。
 *
 * 【开关】ConfigStore 键(默认值在 ConfigStore.getDefaultConfig 与 DEFAULT_SWITCH 双处
 * 声明,读取时以 ConfigStore 为准、缺键回退 DEFAULT_SWITCH):
 *     schedule.notify.fail    = true
 *     schedule.notify.expire  = true
 *     schedule.notify.success = false(成功默认静默 = 只写运行历史)
 * 关闭某语义开关时该 kind 的意图**不发射**(e2e 钉「开关关时不发对应 intent」);
 * 运行历史与 TaskLog 由 ScheduleTask 始终写入,与本开关解耦。
 *
 * 【计数源 · 残余修正】rail 角标/顶部横幅的「近 24h 失败」计数(failCount24h)由
 * 专用持久失败日志(schedule.failLog,失败时间戳数组)派生,与推送开关解耦:
 * fail 开关关闭只抑制推送/浮面,计数路照走 —— 对齐已批准效果图「关闭后仅 rail
 * 角标与失败横幅可见」。不再取自 schedule.history:该历史在内存与持久化两端都按
 * 100 条截断,24h 内运行 >100 次时计数会偏低;failLog 独立按「24h 窗口 + 2h 余量」
 * 与 5000 条上限修剪,免疫历史面板截断。
 * 旧版本升级迁移:failLog 键缺失(注意:ConfigStore 默认值有意不含该键,「缺失」
 * 即迁移触发信号)时,首用路径一次性从旧 schedule.history 的 failed 条目派生
 * 时间戳种子(保留窗/上限同 recordFailure 口径)并落盘,迁移只发生一次。
 *
 * 【文案语言】主进程读不到 vue-i18n 打包 AST,故自带 zh/en 消息小字典(有意例外,
 * 见 humanizeScheduleError.ts 头注)。locale 真源 = ConfigStore 键 app.locale,由渲染
 * 进程 setLocale/initializeLocale 经既有 config:set 通道同步写入。intent 携带主进程
 * 已格式化的 title/text,渲染端直接显示,避免双份字典。
 */

import { Notification, BrowserWindow } from 'electron'
import { LogManager } from '../core/LogManager'
import { ConfigStore } from '../core/ConfigStore'
import { humanizeScheduleError } from './humanizeScheduleError'
import type { ScheduleTask } from './ScheduleTask'

/** 四种通知语义(对齐效果图④;cancel 为意图级,不弹系统通知)。 */
export type ScheduleNotificationKind = 'fail' | 'expire' | 'success' | 'cancel'

/**
 * 通知意图 —— 主进程与渲染端/e2e 的唯一数据契约。
 * title/text 已由主进程按 app.locale 格式化好,渲染端直接显示(避免双份字典)。
 * 注:规格里提到过 titleKey?,此处有意不落 titleKey —— 既然文案已在主进程格式化
 * 完毕,再带 key 会诱导渲染端二次查表形成双份字典,与「避免双份字典」相悖。
 */
export interface ScheduleNotificationIntent {
  id: string
  kind: ScheduleNotificationKind
  taskId: string
  taskName: string
  /** 已格式化标题 = 任务名 + 状态词(如「竞品动态跟踪 · 执行失败」)。 */
  title: string
  /** 已格式化正文(人性化,≤2 行预算)。 */
  text: string
  /** 原始参数(fail 携带 reason/logId;success 携带 missed;保留供扩展与测试断言)。 */
  params: Record<string, unknown>
  at: number
}

/** 各 kind 的开关 ConfigStore 键(cancel 无开关,见 kindSwitchEnabled)。 */
const SWITCH_KEYS: Partial<Record<ScheduleNotificationKind, string>> = {
  fail: 'schedule.notify.fail',
  expire: 'schedule.notify.expire',
  success: 'schedule.notify.success',
}

/** 开关缺键回退默认(与 ConfigStore.getDefaultConfig 的 schedule.notify 一致)。 */
const DEFAULT_SWITCH: Record<ScheduleNotificationKind, boolean> = {
  fail: true,
  expire: true,
  success: false,
  cancel: true,
}

/** 「近 24h 失败」窗口:角标(SideNav)与顶部横幅(Schedule)共用口径。 */
const FAIL_WINDOW_MS = 24 * 60 * 60 * 1000

/** 专用持久失败日志的 ConfigStore 键:number[] 失败时间戳(重启后仍在)。 */
const FAIL_LOG_KEY = 'schedule.failLog'

/** 失败日志上限:每次追加后 slice(-5000),持久体积有界(每分钟 1 次失败也够 ~3.5 天)。 */
const MAX_FAIL_LOG_ENTRIES = 5000

/** 失败日志保留窗:24h 计数窗 + 2h 余量;追加时修剪窗外旧条目,数组不无限增长。 */
const FAIL_LOG_KEEP_MS = FAIL_WINDOW_MS + 2 * 60 * 60 * 1000

/** 主进程侧 zh/en 消息小字典(有意独立于 vue-i18n bundle,见头注)。 */
const MESSAGES: Record<'zh-CN' | 'en-US', Record<string, string>> = {
  'zh-CN': {
    failTitle: '{name} · 执行失败',
    failBody: '{reason}',
    failBodyEmpty: '执行失败，详情见运行记录',
    expireTitle: '{name} · 已到期停用',
    expireBody: '任务已达有效期，自动停止调度。可在定时任务中查看或调整。',
    successTitle: '{name} · 执行成功',
    successBody: '本次执行已成功完成。',
    successMissedBody: '已补执行错过的计划，本次执行成功。',
    cancelTitle: '{name} · 已取消',
    cancelBody: '已按你的操作取消本次执行。',
  },
  'en-US': {
    failTitle: '{name} · Failed',
    failBody: '{reason}',
    failBodyEmpty: 'Execution failed; see the run history for details',
    expireTitle: '{name} · Expired',
    expireBody: 'This task reached its expiry and stopped scheduling. Review or adjust it in Scheduled Tasks.',
    successTitle: '{name} · Succeeded',
    successBody: 'This run completed successfully.',
    successMissedBody: 'A missed run was caught up and completed successfully.',
    cancelTitle: '{name} · Cancelled',
    cancelBody: 'Cancelled as requested.',
  },
}

function titleKeyFor(kind: ScheduleNotificationKind): string {
  if (kind === 'fail') return 'failTitle'
  if (kind === 'expire') return 'expireTitle'
  if (kind === 'success') return 'successTitle'
  return 'cancelTitle'
}

/** {name}/{reason} 占位符替换(只认这两个,其余原样保留)。 */
function format(template: string, params: Record<string, string>): string {
  return template.replace(/\{(name|reason)\}/g, (_m, key: string) => params[key] ?? '')
}

export class ScheduleNotifier {
  private static instance: ScheduleNotifier
  private log = LogManager.getInstance()
  private configStore = ConfigStore.getInstance()
  /** 环形缓冲:最近发射的意图(新→旧),上限 50;ipc 'schedule:notifications:list' 暴露。 */
  private lastIntents: ScheduleNotificationIntent[] = []
  private static readonly MAX_INTENTS = 50
  /**
   * 专用持久失败日志的内存缓存(首用时自 schedule.failLog 懒加载,见 loadFailLog)。
   * 角标/横幅计数的唯一来源:fail 时追加并即时持久化,独立于推送开关、重启后仍在,
   * 且不受 schedule.history 的 100 条截断影响。
   */
  private failLog: number[] | null = null

  private constructor() {}

  public static getInstance(): ScheduleNotifier {
    if (!ScheduleNotifier.instance) {
      ScheduleNotifier.instance = new ScheduleNotifier()
    }
    return ScheduleNotifier.instance
  }

  /** 当前文案语言:只认 'en-US',其余(含缺键/非法值)一律落 zh-CN 兜底。 */
  private resolveLocale(): 'zh-CN' | 'en-US' {
    const value = this.configStore.get('app.locale')
    return value === 'en-US' ? 'en-US' : 'zh-CN'
  }

  /**
   * 该 kind 的意图是否应发射(开关门)。fail/expire/success 读各自开关;
   * cancel 无用户开关,意图恒发(它只是确认用户意志的数据记录,系统通知另在
   * showOsNotification 处对 cancel 恒跳过)。
   */
  private kindSwitchEnabled(kind: ScheduleNotificationKind): boolean {
    if (kind === 'cancel') return true
    const key = SWITCH_KEYS[kind]
    if (!key) return DEFAULT_SWITCH[kind]
    const value = this.configStore.get(key)
    return typeof value === 'boolean' ? value : DEFAULT_SWITCH[kind]
  }

  /**
   * 发射一条通知意图。fail-closed:整个流程包在 try/catch 内,任一路(开关读取/
   * 格式化/广播/系统通知)失败都只记日志,绝不向调度循环抛出。
   */
  public notify(
    kind: ScheduleNotificationKind,
    task: Pick<ScheduleTask, 'id' | 'name'> & { notifyOnFailure?: boolean },
    params: Record<string, unknown> = {},
  ): void {
    try {
      // 【计数路】先于开关门:fail 时先追加失败日志并持久化,再广播计数(角标/横幅
      // 开关关也可见);意图发射仍受下方开关约束(e2e 钉「开关关时不发意图」)。
      if (kind === 'fail') {
        this.recordFailure()
        this.broadcastFailCount()
      }
      // 【inc-438】任务级失败推送开关:false 只抑制 fail 意图(计数路已在上方走过,
      // 角标/横幅不受影响);缺省/true 走全局开关,旧数据行为不变。
      if (kind === 'fail' && task.notifyOnFailure === false) return
      if (!this.kindSwitchEnabled(kind)) return
      const intent = this.buildIntent(kind, task, params)
      this.recordIntent(intent)
      this.broadcast(intent)
      // cancel 恒不弹系统通知(用户刚亲手取消);其余 kind 受开关约束(此处开关已开)。
      if (kind !== 'cancel') this.showOsNotification(intent)
    } catch (error) {
      this.log.error('[ScheduleNotifier] 通知发射失败', error)
    }
  }

  private buildIntent(
    kind: ScheduleNotificationKind,
    task: Pick<ScheduleTask, 'id' | 'name'>,
    params: Record<string, unknown>,
  ): ScheduleNotificationIntent {
    const locale = this.resolveLocale()
    const table = MESSAGES[locale]
    const title = format(table[titleKeyFor(kind)], { name: task.name })
    const text = this.buildBody(kind, params, locale, table)
    return {
      id: `notif_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      kind,
      taskId: task.id,
      taskName: task.name,
      title,
      text,
      params,
      at: Date.now(),
    }
  }

  private buildBody(
    kind: ScheduleNotificationKind,
    params: Record<string, unknown>,
    locale: 'zh-CN' | 'en-US',
    table: Record<string, string>,
  ): string {
    if (kind === 'fail') {
      // 失败原因走人话化口径(与渲染端 humanizeError 同签名分类);空原因给兜底句。
      const raw = typeof params.reason === 'string' ? params.reason : ''
      const reason = raw ? humanizeScheduleError(raw, locale) : ''
      return format(table.failBody, { reason }) || table.failBodyEmpty
    }
    if (kind === 'success') {
      return params.missed ? table.successMissedBody : table.successBody
    }
    if (kind === 'expire') return table.expireBody
    return table.cancelBody
  }

  private recordIntent(intent: ScheduleNotificationIntent): void {
    this.lastIntents.unshift(intent)
    if (this.lastIntents.length > ScheduleNotifier.MAX_INTENTS) {
      this.lastIntents.length = ScheduleNotifier.MAX_INTENTS
    }
  }

  /** (b) 广播到全部存活窗口;单窗口失败不影响其余窗口(fail-closed 逐窗 try)。 */
  private broadcast(intent: ScheduleNotificationIntent): void {
    try {
      for (const win of BrowserWindow.getAllWindows()) {
        try {
          if (!win.isDestroyed()) win.webContents.send('schedule:notification', intent)
        } catch (error) {
          this.log.warn('[ScheduleNotifier] 单窗口广播失败', error)
        }
      }
    } catch (error) {
      this.log.error('[ScheduleNotifier] 广播失败', error)
    }
  }

  /**
   * (a) 系统通知;不支持/异常静默降级(只记日志),不抛崩调用方。
   * 【残余B】发出/跳过两种决策都落 info 日志(带 kind/taskId/title):主进程日志
   * 文件是 e2e 与线上排查证明「OS 通知调用点被到达」的唯一可观测面,零行为变化。
   */
private showOsNotification(intent: ScheduleNotificationIntent): void {
  try {
      if (typeof Notification?.isSupported !== 'function' || !Notification.isSupported()) {
        // taskId/kind 嵌在消息串里(electron-log 对大对象参数会折行渲染,消息串
        // 恒单行 —— e2e 日志证据路按行 grep 依赖这一点);对象 meta 供结构化排查。
        this.log.info(
          `[ScheduleNotifier] 系统通知跳过 task=${intent.taskId} kind=${intent.kind}(Notification 不受支持)`,
          { title: intent.title },
        )
        return
      }
    new Notification({ title: intent.title, body: intent.text }).show()
      this.log.info(
        `[ScheduleNotifier] 系统通知已发出 task=${intent.taskId} kind=${intent.kind}`,
        { title: intent.title },
      )
    } catch (error) {
      this.log.error('[ScheduleNotifier] 系统通知发送失败', error)
    }
  }

  /** (c) 暴露环形缓冲副本给 ipc handler(e2e 探针 + 渲染端浮面/回放同源)。 */
  public listIntents(): ScheduleNotificationIntent[] {
    return [...this.lastIntents]
  }

  /** 清空环形缓冲(测试复位用;幂等)。 */
  public clearIntents(): void {
    this.lastIntents = []
  }

  /**
   * 懒加载失败日志:首用时读 schedule.failLog 并清洗(只留正有限数)。
   * 读异常直接上抛给调用方 fail-closed —— 读失败时**不写缓存**,
   * 避免后续追加用「看似为空」的日志覆盖掉持久化的旧数据。
   *
   * 【残余A 迁移】键缺失(undefined/null = 旧版本升级,尚无 failLog)且不是
   * 损坏形态时,一次性从旧 schedule.history 派生种子并落盘(含空种子也写 [],
   * 使键从此存在 → 迁移幂等只发生一次)。其他非数组(损坏存储)视空日志、
   * **不迁移** —— 无法区分损坏与缺失,也不让派生数据覆盖可疑现状。
   */
  private loadFailLog(): number[] {
    if (this.failLog) return this.failLog
    const stored = this.configStore.get(FAIL_LOG_KEY)
    if (Array.isArray(stored)) {
      const cleaned = stored.filter((t): t is number => typeof t === 'number' && Number.isFinite(t) && t > 0)
      this.failLog = cleaned
      return cleaned
    }
    if (stored === undefined || stored === null) {
      const seeds = this.migrateFailLogSeeds()
      this.failLog = seeds
      // 种子立即落盘保证幂等;写失败只告警:内存种子本会话可用,下次启动键仍
      // 缺失会重新迁移(派生只读 history,幂等无副作用)。
      try {
        this.configStore.set(FAIL_LOG_KEY, seeds)
      } catch (error) {
        this.log.warn('[ScheduleNotifier] failLog 迁移种子写入失败', error)
      }
      return seeds
    }
    this.failLog = []
    return []
  }

  /**
   * 【残余A 迁移】从旧 schedule.history 派生失败时间戳种子:只取 status==='failed'
   * 且 startTime 为合法正数的条目,按 recordFailure 同口径过滤保留窗(24h+2h)
   * 与上限(5000 条,升序后裁旧留新)。history 自身按 100 条截断,种子可能偏低
   * —— 但优于「升级后计数从零重累」;迁移后新失败走 failLog 正常追加路,不再
   * 受 history 截断影响。fail-closed:任何异常(读取失败/条目损坏)落空种子。
   */
  private migrateFailLogSeeds(): number[] {
    try {
      const history = this.configStore.get('schedule.history')
      if (!Array.isArray(history)) return []
      const cutoff = Date.now() - FAIL_LOG_KEEP_MS
      const seeds = history
        .filter(
          (h: any) =>
            h && typeof h === 'object' &&
            h.status === 'failed' &&
            typeof h.startTime === 'number' && Number.isFinite(h.startTime) && h.startTime > 0 &&
            h.startTime >= cutoff,
        )
        .map((h: any) => h.startTime as number)
        .sort((a, b) => a - b)
      return seeds.length > MAX_FAIL_LOG_ENTRIES ? seeds.slice(-MAX_FAIL_LOG_ENTRIES) : seeds
    } catch (error) {
      this.log.warn('[ScheduleNotifier] failLog 迁移派生失败', error)
      return []
    }
  }

  /**
   * 追加一条失败时间戳并即时持久化(notify 内 fail 分支调用,位于开关门之前 ——
   * 独立于推送开关)。追加后按保留窗(24h+2h)与上限(5000 条)修剪,持久数组有界。
   * fail-closed:读写异常只记日志,绝不向调度循环抛出。
   */
  private recordFailure(): void {
    try {
      const now = Date.now()
      const kept = this.loadFailLog().filter((t) => t >= now - FAIL_LOG_KEEP_MS)
      kept.push(now)
      const trimmed = kept.length > MAX_FAIL_LOG_ENTRIES ? kept.slice(-MAX_FAIL_LOG_ENTRIES) : kept
      this.failLog = trimmed
      this.configStore.set(FAIL_LOG_KEY, trimmed)
    } catch (error) {
      this.log.warn('[ScheduleNotifier] 失败日志追加失败', error)
    }
  }

  /**
   * 「近 24h 失败」计数 —— 角标(SideNav)与顶部横幅(Schedule)的唯一计数源。
   * 由专用持久失败日志派生(fail 时追加并即时持久化:独立于推送开关、重启后
   * 仍在,且不受 schedule.history 的 100 条截断影响 —— 24h 内 >100 次运行也
   * 不少计)。加载/派生异常 fail-closed 到 0。
   */
  public failCount24h(): number {
    try {
      const cutoff = Date.now() - FAIL_WINDOW_MS
      return this.loadFailLog().filter((t) => t >= cutoff).length
    } catch (error) {
      this.log.warn('[ScheduleNotifier] 失败计数派生失败', error)
      return 0
    }
  }

  /**
   * 广播持久失败计数到全部窗口('schedule:fail-count',渲染端 store.setFailCount 消费)。
   * 仅 fail 触发:只有失败会改变该计数。逐窗 fail-closed,与意图广播同口径。
   */
  private broadcastFailCount(): void {
    try {
      const count = this.failCount24h()
      for (const win of BrowserWindow.getAllWindows()) {
        try {
          if (!win.isDestroyed()) win.webContents.send('schedule:fail-count', { count })
        } catch (error) {
          this.log.warn('[ScheduleNotifier] 单窗口计数广播失败', error)
        }
      }
    } catch (error) {
      this.log.error('[ScheduleNotifier] 计数广播失败', error)
    }
  }
}
