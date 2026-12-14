/**
 * New World - 启动音频 CLI 自动诊断(inc-348, openclaw doctor 启动等价)
 * ═══════════════════════════════════════════════════════════════
 * openclaw gateway doctor / 启动健康检查纪律融合:
 *   - 启动 fire-and-forget 跑一次 diagnoseAudioCli, 结果进程级缓存;
 *   - pull-or-run: 有缓存直接回, 无缓存(启动未跑/早期拉取)补跑一次 ——
 *     在飞共享同一 Promise, 启动 wire(main.ts)与 IPC 拉取面共享同一结果;
 *   - 成功缓存, 失败不缓存(在飞标记清除, 下次可重试 —— 诚实重试语义, 不吞错误);
 *   - runner 注入缝: 单测注入可控诊断实现, 无需 vi.mock 真实检测模块。
 *
 * diagnoseAudioCli 永不抛(findCliOnPath 吞全部 spawn 失败); 此处防御仅覆盖
 * 失败清缓存路径, 不吞不改错误 —— 错误信封由 handler 侧承载。
 */
import type { AudioCliDiagnostic } from './AudioCliDetection'
import { diagnoseAudioCli } from './AudioCliDetection'
import type { CliSpawnImpl } from './AudioCliTranscription'

/** 启动诊断运行选项(透传 diagnoseAudioCli; runner 为测试注入缝)。 */
export interface StartupDiagnosticOptions {
  spawnImpl?: CliSpawnImpl
  homeDir?: string
  /** 诊断实现缝: 默认 diagnoseAudioCli; 单测注入可控实现。 */
  runner?: (opts: { spawnImpl?: CliSpawnImpl; homeDir?: string }) => Promise<AudioCliDiagnostic>
}

let stored: AudioCliDiagnostic | null = null
let inflight: Promise<AudioCliDiagnostic> | null = null

/**
 * 跑一次启动诊断(进程级缓存 + 重入守卫):
 * - 有缓存 → 直接回;
 * - 在飞 → 共享同一 Promise(并发调用只跑一次);
 * - 未跑 → 跑一次; 成功缓存; 失败清在飞标记(可重试)并原样上抛。
 */
export function runStartupAudioCliDiagnostic(
  opts: StartupDiagnosticOptions = {},
): Promise<AudioCliDiagnostic> {
  if (stored) return Promise.resolve(stored)
  if (!inflight) {
    const runner = opts.runner ?? diagnoseAudioCli
    inflight = runner({ spawnImpl: opts.spawnImpl, homeDir: opts.homeDir }).then(
      (d) => {
        stored = d
        return d
      },
      (err: unknown) => {
        inflight = null
        throw err
      },
    )
  }
  return inflight
}

/** 读取已缓存的启动诊断(未成功跑过为 null); 不触发运行。 */
export function peekStartupAudioCliDiagnostic(): AudioCliDiagnostic | null {
  return stored
}

/** 清空进程级缓存(测试隔离; 未来配置变更失效面)。 */
export function resetStartupAudioCliDiagnostic(): void {
  stored = null
  inflight = null
}