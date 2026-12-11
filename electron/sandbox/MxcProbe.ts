/**
 * MXC 支持探测（Microsoft eXecution Containers）
 * ═══════════════════════════════════════════════════════════════
 * 【这个文件解决的是什么】
 *
 * IsolationHardening.selfCheck() 里写死了「不支持容器级隔离」。
 * 这个结论是**读文档得出的**，用户没法验证 —— 看起来像推脱。
 *
 * MXC 是微软的进程沙箱 SDK（Windows 默认后端 ProcessContainer，
 * 内核就是 AppContainer），理论上能给 Windows 一个真实的隔离边界。
 * 已支持 OpenAI Codex、OpenClaw、GitHub Copilot 等。
 *
 * 门槛：Win11 24H2 (build 26100.9278+) 或 25H2 (build 26200.9278+)
 *
 * 【探测要回答的不是"能不能用"，是"为什么不能用"】
 *
 *   推脱的说法：不支持
 *   探测的说法：不可用 —— 当前 Windows 10 build 19045，
 *              要求 Win11 build 26100 以上，升级后重试即可
 *
 * 后者可验证、可行动。用户升级完重跑，它会自己变成可用。
 *
 * 【能力边界，必须写清】
 * 探测 ≠ 接入。本模块只判断"这台机器够不够格"，
 * **不实现** MXC 的实际调用（那需要 MXC SDK + 策略文件 + 版本适配）。
 * 所以 available:true 只代表"环境满足"，不代表"隔离已生效"。
 */

import * as os from 'node:os'
import { LogManager } from '../core/LogManager'

export interface MxcProbeResult {
  /** 环境是否满足 MXC 要求 */
  available: boolean
  /** 人类可读的结论（不可用时说明原因和升级要求） */
  reason: string
  /** 当前系统描述，如 "Windows 10 (10.0.19045)" */
  current: string
  /** 解析出的 build 号；解析失败为 0 */
  build: number
  /** 满足条件所需的最低 build */
  requiredBuild: number
  /**
   * 修订号是否已确认。
   * 【为什么单独标记】MXC 要求 build 26100.**9278**+，
   * 而 Node 的 os.release() 只给到 build（没有 .9278 这一段）。
   * 拿不到修订号时这里为 false —— 不假装知道。
   */
  revisionConfirmed: boolean
}

/** MXC 要求的最低 build（Win11 24H2） */
export const MXC_MIN_BUILD = 26100

/**
 * 探测当前环境是否支持 MXC。
 *
 * 【为什么接受可注入的版本参数】
 * ESM 下无法 mock node:os 的导出（模块命名空间不可配置），
 * 硬去 mock 整个模块会让测试与真实行为脱节。
 * 所以把「读版本」这一步做成参数：不传就读真实系统，
 * 传了就按传入值判断 —— 测试可以直接构造各种版本场景。
 *
 * 【为什么不硬要修订号】
 * Node 标准库拿不到 Windows 的 UBR（Update Build Revision）。
 * 可以读注册表，但那要调用 reg.exe 或引入 winreg 依赖 ——
 * 为一个辅助信息引入依赖不值得，且 reg.exe 可能被安全策略拦。
 *
 * 所以策略是：
 *   · build >= 26100 → 认为满足基础要求，但明确标注「修订号未确认」
 *   · build <  26100 → 明确不可用，给出升级目标
 *
 * 宁可标注不确定，也不猜一个修订号出来。
 */
export function probeMxc(input?: { release?: string; versionLabel?: string; platform?: NodeJS.Platform }): MxcProbeResult {
  const log = LogManager.getInstance()
  const platform = input?.platform ?? process.platform

  if (platform !== 'win32') {
    return {
      available: false,
      reason: `MXC 仅支持 Windows（当前平台 ${platform}）`,
      current: `${platform} ${process.arch}`,
      build: 0,
      requiredBuild: MXC_MIN_BUILD,
      revisionConfirmed: false,
    }
  }

  const release = input?.release ?? os.release() // 形如 "10.0.19045"
  const versionLabel = input?.versionLabel ?? os.version?.() ?? ''
  const parts = release.split('.').map((n) => Number(n))
  const build = Number.isFinite(parts[2]) ? parts[2] : 0

  const current = `Windows (${release})${versionLabel ? ` ${versionLabel}` : ''}`

  if (build === 0) {
    return {
      available: false,
      reason: `无法解析 Windows build 号（os.release() 返回 "${release}"）`,
      current,
      build: 0,
      requiredBuild: MXC_MIN_BUILD,
      revisionConfirmed: false,
    }
  }

  if (build < MXC_MIN_BUILD) {
    // 区分 Win10 与"较旧的 Win11"，给出的建议不同
    const isWin10 = build < 22000 // Win11 起点是 build 22000
    const advice = isWin10
      ? 'MXC 需要 Windows 11，当前为 Windows 10'
      : 'Windows 11 版本过低，需升级到 24H2 及以上'
    const reason =
      `${advice}。当前 build ${build}，要求 ${MXC_MIN_BUILD}+（24H2，修订号 9278+）。` +
      '升级系统后重新检测即可生效。'
    log.info('[MxcProbe] 不支持', { build, requiredBuild: MXC_MIN_BUILD })
    return {
      available: false,
      reason,
      current,
      build,
      requiredBuild: MXC_MIN_BUILD,
      revisionConfirmed: false,
    }
  }

  // build 达标，但修订号无法确认
  log.info('[MxcProbe] build 达标', { build })
  return {
    available: true,
    reason:
      `系统 build ${build} 满足 MXC 基础要求（${MXC_MIN_BUILD}+）。` +
      '注意：MXC 还要求修订号 9278+，该值无法自动读取，' +
      '若功能实际不可用请更新系统补丁。',
    current,
    build,
    requiredBuild: MXC_MIN_BUILD,
    revisionConfirmed: false,
  }
}

/**
 * 渲染成给用户看的一段话。
 * 用于设置页 / selfCheck 输出 —— 必须能看懂、能行动。
 */
export function describeMxcProbe(r: MxcProbeResult = probeMxc()): string {
  const lines = [r.available ? '✓ MXC 环境满足' : '✗ MXC 不可用']
  lines.push(`  当前系统：${r.current}`)
  if (!r.available || !r.revisionConfirmed) {
    lines.push(`  要求：Windows 11 build ${r.requiredBuild}+（24H2 / 25H2）`)
  }
  lines.push(`  说明：${r.reason}`)
  if (r.available) {
    // 必须说清"环境满足"≠"隔离已生效"
    lines.push('  注意：环境满足不等于隔离已启用 —— 本项目尚未接入 MXC 调用。')
  }
  return lines.join('\n')
}
