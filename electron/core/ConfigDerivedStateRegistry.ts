/**
 * New World - 配置派生态刷新通用接线面(inc-379, ConfigDerivedStateRegistry)
 * ═══════════════════════════════════════════════════════════════
 * 配置变更使缓存派生态陈旧时的统一「命中即失效 + 防抖刷新」接线面:
 *   - registerConfigDerivedState(opts): 注册一个派生态(name/matches/invalidate/refresh + 窗口钩子),
 *     返回 unregister 闭包(幂等); 重复名注册 throw(VS Code IRegistry.add Assert 先例);
 *   - 懒订阅: 首注册才订阅 ConfigStore.onDidChange, entries 空置退订(注册卫生);
 *   - 命中即失效: invalidate 每命中同步调用(异常 log.warn 隔离, 不阻塞其他注册);
 *   - leading 防抖窗口(inc-353 契约不变): 窗口内首次命中开共享刷新窗口, 后续命中仅
 *     失效不开新窗口(窗口内多次变更共享一次刷新);
 *   - 窗口 promise 诚实上抛: window.refresh 成功 settle / 失败 reject(消费者自挂 catch;
 *     registry 预挂 noop catch, 无加入者拒绝不打 unhandledRejection);
 *   - onWindowOpen 调度时同步调用(带窗口状态); onWindowClose 防抖刷新开始前调用
 *     (清 pending 等, 等价旧接线定时器触发 setPending(null));
 *   - 生命周期诚实: unregister/dispose 取消待定窗口, 窗口 promise 以显式 cause 拒绝
 *     (加入者不挂起)。
 * 先例: microsoft/vscode IRegistry 重复 id 拒绝 + Spring Cloud RefreshScope 事件失效
 * + groupcache singleflight 窗口合并(详见 inc-379 调研报告)。
 */
import { LogManager } from './LogManager'
import { ConfigStore, type ConfigChangeRecord } from './ConfigStore'

/** 派生态窗口状态: refresh 为防抖窗口内共享的刷新 promise。 */
export interface ConfigDerivedWindowState<T> {
  readonly refresh: Promise<T>
}

/** 派生态注册选项(inc-353 手动接线迁移为首个注册者, 契约等价)。 */
export interface ConfigDerivedStateOptions<T = void> {
  /** 唯一名; 重复注册 throw(VS Code IRegistry.add Assert 先例)。 */
  readonly name: string
  /** 本次变更是否命中(等价 VS Code affectsConfiguration, 键过滤归注册者)。 */
  readonly matches: (change: ConfigChangeRecord) => boolean
  /** 命中即同步调用, 立即失效陈旧派生态(异常 log.warn 隔离)。 */
  readonly invalidate: () => void
  /** 防抖刷新: 窗口到时跑一次, 结果 settle 到 window.refresh; 同步 throw 亦转拒绝。 */
  readonly refresh: () => Promise<T> | T
  /** 窗口调度时同步调用(注册待定复核等)。 */
  readonly onWindowOpen?: (window: ConfigDerivedWindowState<T>) => void
  /** 防抖刷新开始前调用(清 pending 等; 等价旧接线定时器触发 setPending(null))。 */
  readonly onWindowClose?: () => void
}

interface EntryState {
  readonly opts: ConfigDerivedStateOptions<any>
  timer: ReturnType<typeof setTimeout> | null
  windowFail: ((reason: unknown) => void) | null
}

/** 防抖窗口宽度(inc-353 leading 窗口契约: 窗口内多次变更共享一次刷新)。 */
const DEBOUNCE_MS = 300

const log = LogManager.getInstance()

const entries = new Map<string, EntryState>()
let unsubscribeChange: (() => void) | null = null

function ensureSubscribed(): void {
  if (unsubscribeChange) return
  unsubscribeChange = ConfigStore.getInstance().onDidChange((change) => {
    dispatchChange(change)
  })
}

function maybeUnsubscribe(): void {
  if (!unsubscribeChange || entries.size > 0) return
  unsubscribeChange()
  unsubscribeChange = null
}

function dispatchChange(change: ConfigChangeRecord): void {
  for (const entry of entries.values()) {
    let matched = false
    try {
      matched = entry.opts.matches(change)
    } catch (e) {
      log.warn('[ConfigDerivedState] matches threw for ' + entry.opts.name + ' (non-fatal)', e)
      continue
    }
    if (!matched) continue
    try {
      entry.opts.invalidate()
    } catch (e) {
      log.warn('[ConfigDerivedState] invalidate threw for ' + entry.opts.name + ' (non-fatal)', e)
    }
    // leading 窗口: 窗口已开时后续命中仅失效, 不开新窗口(共享一次刷新)。
    if (entry.timer !== null) continue
    openWindow(entry)
  }
}

function openWindow(entry: EntryState): void {
  let settle!: (value: any) => void
  let fail!: (reason: unknown) => void
  const refreshPromise = new Promise<unknown>((resolve, reject) => {
    settle = resolve
    fail = reject
  })
  // 无加入者时拒绝不打 unhandledRejection(加入者仍收原拒绝; 错误诚实上抛)。
  refreshPromise.catch(() => {})
  entry.windowFail = fail
  try {
    entry.opts.onWindowOpen?.({ refresh: refreshPromise as Promise<any> })
  } catch (e) {
    log.warn('[ConfigDerivedState] onWindowOpen threw for ' + entry.opts.name + ' (non-fatal)', e)
  }
  entry.timer = setTimeout(() => {
    entry.timer = null
    entry.windowFail = null
    try {
      entry.opts.onWindowClose?.()
    } catch (e) {
      log.warn('[ConfigDerivedState] onWindowClose threw for ' + entry.opts.name + ' (non-fatal)', e)
    }
    // 同步 throw 亦转拒绝; settle/fail 诚实上抛结果(registry 不记业务结果日志, 归消费者)。
    void Promise.resolve()
      .then(() => entry.opts.refresh())
      .then(
        (value) => settle(value),
        (reason) => fail(reason),
      )
  }, DEBOUNCE_MS)
}

/**
 * 注册派生态(返回 unregister 闭包, 幂等)。重复名注册 throw(VS Code IRegistry.add
 * Assert 先例); 懒订阅: 首注册订阅, entries 空置退订。
 */
export function registerConfigDerivedState<T = void>(
  opts: ConfigDerivedStateOptions<T>,
): () => void {
  if (entries.has(opts.name)) {
    throw new Error('derived state already registered: ' + opts.name)
  }
  const entry: EntryState = {
    opts: opts as ConfigDerivedStateOptions<any>,
    timer: null,
    windowFail: null,
  }
  entries.set(opts.name, entry)
  ensureSubscribed()
  let unregistered = false
  return () => {
    if (unregistered) return
    unregistered = true
    entries.delete(opts.name)
    terminateWindow(entry, 'derived state unregistered: ' + opts.name)
    maybeUnsubscribe()
  }
}

/** 处置全部派生态(测试隔离/退出卫生): 取消待定窗口并以显式 cause 诚实终结。 */
export function disposeConfigDerivedState(): void {
  for (const entry of entries.values()) {
    terminateWindow(entry, 'derived state disposed')
  }
  entries.clear()
  maybeUnsubscribe()
}

/** 窗口终结: 清定时器 + 窗口 promise 以显式 cause 拒绝(加入者不挂起; 生命周期诚实)。 */
function terminateWindow(entry: EntryState, cause: string): void {
  if (entry.timer !== null) {
    clearTimeout(entry.timer)
    entry.timer = null
  }
  const fail = entry.windowFail
  entry.windowFail = null
  if (fail) fail(new Error(cause))
}
