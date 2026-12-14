/**
 * New World - 启动音频 CLI 自动诊断(inc-348, openclaw doctor 启动等价)
 * ═══════════════════════════════════════════════════════════════
 * openclaw gateway doctor / 启动健康检查纪律融合:
 *   - 启动 fire-and-forget 跑一次 diagnoseAudioCli, 结果进程级缓存;
 *   - pull-or-run: 有缓存直接回, 无缓存(启动未跑/早期拉取)补跑一次 ——
 *     在飞共享同一 Promise, 启动 wire(main.ts)与 IPC 拉取面共享同一结果;
 *   - 成功缓存, 失败不缓存(在飞标记清除, 下次可重试 —— 诚实重试语义, 不吞错误);
 *   - runner 注入缝: 单测注入可控诊断实现, 无需 vi.mock 真实检测模块。
 *   - 配置变更失效(inc-353): generation 代际计数; reset(测试隔离 / 生产失效接线)
 *     递增, 旧代际在飞结果晚到自动作废不回写缓存(k8s observedGeneration 等价)。
 *   - 历史持久化接缝(inc-354): setAudioCliDiagnosticHistoryRecorder 注册记录器,
 *     fresh 已提交结果同步记入历史面(尽力而为, 失败不影响诊断与缓存)。
 *   - 来源标签(inc-356): options.source 携带触发来源(startup/recheck/pull),
 *     recorder 随条目落盘 provenance 维度(k8s Event Source/ReportingController 等价)。
 *   - 时间戳面(inc-369): 缓存提交时刻 storedAt(Date.now())随结果落盘; peekStartupAudioCliDiagnosticAt
 *     暴露; IPC 信封 ranAt 伴随维度(data 契约不变, openclaw ScanResult.checkedAt 等价)。
 *   - 防抖窗口拉取语义面(inc-378): 待定防抖复核注册接缝 + 窗口感知拉取 —— 窗口内拉取
 *     共享待定复核而非另起绕过防抖的运行(singleflight duplicate caller 窗口合并);
 *     reset 不清除待定(窗口幸存失效, 加入者经代际守卫重试透传收敛)。
 *
 * diagnoseAudioCli 永不抛(findCliOnPath 吞全部 spawn 失败); 此处防御仅覆盖
 * 失败清缓存路径, 不吞不改错误 —— 错误信封由 handler 侧承载。
 */
import type { AudioCliDiagnostic } from './AudioCliDetection'
import type { AudioCliDiagnosticHistorySource } from './AudioCliDiagnosticHistory';
import { diagnoseAudioCli } from './AudioCliDetection'
import type { CliSpawnImpl } from './AudioCliTranscription'

/** 启动诊断运行选项(透传 diagnoseAudioCli; runner 为测试注入缝)。 */
export interface StartupDiagnosticOptions {
  spawnImpl?: CliSpawnImpl
  homeDir?: string
  /** 诊断实现缝: 默认 diagnoseAudioCli; 单测注入可控实现。 */
  runner?: (opts: { spawnImpl?: CliSpawnImpl; homeDir?: string }) => Promise<AudioCliDiagnostic>
  /** inc-356: 诊断触发来源(历史条目 provenance 维度, k8s Event Source 等价);
   * 未指定时缺省 'pull'(pull-or-run 缓存缺位补跑)。 */
  source?: AudioCliDiagnosticHistorySource
}

let stored: AudioCliDiagnostic | null = null

/** inc-369: 缓存提交时刻(epoch ms; 未成功提交为 null) —— IPC 信封 ranAt 来源。 */
let storedAt: number | null = null
let inflight: Promise<AudioCliDiagnostic> | null = null

/** inc-353: 代际计数 —— reset(测试隔离 / 配置变更失效)递增;
 * 旧代际在飞结果晚到自动作废, 不回写缓存(k8s observedGeneration 等价)。 */
let generation = 0

/** inc-354: 历史记录器接缝 —— main.ts 接线注册; fresh 已提交诊断结果同步记入。
 * inc-356: 携带触发来源(k8s Event Source 等价), 历史条目 provenance 维度随条目落盘。 */
let historyRecorder: ((d: AudioCliDiagnostic, source: AudioCliDiagnosticHistorySource) => void) | null = null

/** inc-354: 注册/清除诊断历史记录器(传 null 清除; 测试隔离与生产接线共用此入口)。 */
export function setAudioCliDiagnosticHistoryRecorder(
  fn: ((d: AudioCliDiagnostic, source: AudioCliDiagnosticHistorySource) => void) | null,
): void {
  historyRecorder = fn
}

/**
 * 跑一次启动诊断(进程级缓存 + 重入守卫):
 * - 有缓存 → 直接回;
 * - 在飞 → 共享同一 Promise(并发调用只跑一次);
 * - 未跑 → 跑一次; 成功缓存; 失败清在飞标记(可重试)并原样上抛。
 * - 代际守卫(inc-353): reset 后旧代际在飞结果晚到不入缓存, 自动以最新世代重试。
 * - inc-369: 成功提交缓存时打点 storedAt(诊断完成时刻); 失败/作废不打点(诚实)。
 */
export function runStartupAudioCliDiagnostic(
  opts: StartupDiagnosticOptions = {},
): Promise<AudioCliDiagnostic> {
  if (stored) return Promise.resolve(stored)
  if (!inflight) {
    const gen = generation
    const runner = opts.runner ?? diagnoseAudioCli
    let run: Promise<AudioCliDiagnostic> | null = null
    run = runner({ spawnImpl: opts.spawnImpl, homeDir: opts.homeDir }).then(
      (d) => {
        if (generation !== gen) {
          // inc-353: 运行期间配置变更(generation 已递增) —— 本结果已陈旧:
          // 不入缓存, 以最新世代重试(抖动停止时收敛)。
          if (inflight === run) inflight = null
          return runStartupAudioCliDiagnostic(opts)
        }
        stored = d
        storedAt = Date.now()
        if (historyRecorder) {
          try {
            historyRecorder(d, opts.source ?? 'pull')
          } catch {
            // 历史记录尽力而为: 失败不影响诊断结果与缓存。
          }
        }
        return d
      },
      (err: unknown) => {
        if (inflight === run) inflight = null
        throw err
      },
    )
    inflight = run
  }
  return inflight
}

/** 读取已缓存的启动诊断(未成功跑过为 null); 不触发运行。 */
export function peekStartupAudioCliDiagnostic(): AudioCliDiagnostic | null {
  return stored
}

/** inc-369: 读取缓存提交时刻(epoch ms; 未成功提交为 null); 不触发运行。 */
export function peekStartupAudioCliDiagnosticAt(): number | null {
  return storedAt
}

/** 清空进程级缓存(测试隔离; inc-353 配置变更失效的生产接线复用此入口)。
 *  代际递增: 旧代际在飞结果晚到自动作废, 不回写缓存。 inc-378: 不清除待定防抖复核(接线生命周期; 窗口幸存失效)。 */
export function resetStartupAudioCliDiagnostic(): void {
  generation++
  stored = null
  storedAt = null
  inflight = null
}

/** inc-378: 待定防抖复核接缝 —— 接线注册防抖定时器将触发的复核 Promise;
 * 防抖窗口内拉取经 pullStartupAudioCliDiagnostic 共享之, 而非起绕过防抖的运行
 * (singleflight 窗口合并)。生命周期归接线所有: 调度时注册, 定时器触发时清除;
 * reset 不清除(窗口幸存失效; 加入者经代际守卫重试透传收敛)。 */
let pendingRecheck: Promise<AudioCliDiagnostic> | null = null

/** inc-378: 注册/清除待定防抖复核(传 null 清除; 生产接线与测试隔离共用此入口)。 */
export function setPendingStartupAudioCliRecheck(
  p: Promise<AudioCliDiagnostic> | null,
): void {
  pendingRecheck = p
}

/**
 * inc-378: 防抖窗口感知拉取 —— pull-or-run 的窗口补齐(singleflight 语义):
 * - 有缓存 -> 直接回;
 * - 窗口内有待定防抖复核 -> 共享之(避免窗口内拉取另起绕过防抖的运行, 对突发中途
 *   配置跑检测且结果可能被代际守卫作废 —— singleflight: duplicate caller waits
 *   for the original and receives the same results);
 * - 否则 -> 标准 pull-or-run 补跑。
 * 加入者收敛经代际守卫重试透传: 共享复核运行期间 reset, 旧代际结果作废并以最新
 * 世代重试, 共享 Promise 最终回最新世代结果(k8s observedGeneration 等价)。
 */
export function pullStartupAudioCliDiagnostic(
  opts: StartupDiagnosticOptions = {},
): Promise<AudioCliDiagnostic> {
  if (stored) return Promise.resolve(stored)
  if (pendingRecheck) return pendingRecheck
  return runStartupAudioCliDiagnostic(opts)
}

/** inc-353: 音频 CLI 诊断配置键前缀 —— 该前缀下任一键变更都影响启动诊断结果
 * (除过滤视图态子路径外, inc-364 精化)。 */
export const AUDIO_CLI_CONFIG_KEY_PREFIX = 'nova.audio.cli.'

/** inc-364: 过滤视图态键子路径 —— 纯渲染端视图态, 诊断从不读取,
 * 变更不触发启动诊断缓存失效与防抖复核。 */
export const AUDIO_CLI_FILTER_KEY_PREFIX = 'nova.audio.cli.filter.'

/** inc-366: acknowledged checkId 集键 —— 纯渲染端视图态(allowlist 面), 诊断从不读取,
 * 变更不触发启动诊断缓存失效与防抖复核。 */
export const AUDIO_CLI_ACKNOWLEDGED_KEY = 'nova.audio.cli.acknowledgedCheckIds'

/** inc-353: 配置变更是否影响启动音频 CLI 诊断('*' 整体替换亦影响;
 * 键过滤与 VS Code IConfigurationChangeEvent.affectsConfiguration 同构;
 * inc-364: 排除过滤视图态子路径 —— 该子路径键为纯视图态, 诊断从不读取,
 * 变更触发失效与复核属语义误触);
 * inc-366: 排除 acknowledgedCheckIds 键 —— 同视图态纪律, allowlist 面从不读取诊断)。 */
export function isAudioCliDiagnosticConfigKey(key: string): boolean {
  if (key === '*') return true;
  if (!key.startsWith(AUDIO_CLI_CONFIG_KEY_PREFIX)) return false;
  if (key.startsWith(AUDIO_CLI_FILTER_KEY_PREFIX)) return false;
  if (key === AUDIO_CLI_ACKNOWLEDGED_KEY) return false;
  return true;
}
