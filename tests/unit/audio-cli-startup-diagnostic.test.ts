/**
 * [inc-348] 启动音频 CLI 自动诊断单测 —— openclaw doctor 启动等价。
 * 覆盖: peek 初始 null / 成功缓存 / 二次命中缓存 / 并发在飞共享 /
 * 失败不缓存可重试 / reset 清空 / 选项透传。假路径一律正斜杠形态。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  runStartupAudioCliDiagnostic,
  peekStartupAudioCliDiagnostic,
  peekStartupAudioCliDiagnosticAt,
  resetStartupAudioCliDiagnostic,
  isAudioCliDiagnosticConfigKey,
  setAudioCliDiagnosticHistoryRecorder,
  pullStartupAudioCliDiagnostic,
  setPendingStartupAudioCliRecheck,
} from '../../electron/llm/AudioCliStartupDiagnostic'
import type { AudioCliDiagnostic } from '../../electron/llm/AudioCliDetection'
import type { CliSpawnImpl } from '../../electron/llm/AudioCliTranscription'

function makeDiagnostic(over: Partial<AudioCliDiagnostic> = {}): AudioCliDiagnostic {
  return {
    configured: false,
    command: null,
    commandFound: false,
    commandPath: null,
    wavRequired: false,
    ffmpegFound: false,
    findings: [],
    ...over,
  }
}

describe('[inc-348] 启动音频 CLI 自动诊断', () => {
  beforeEach(() => {
    resetStartupAudioCliDiagnostic()
  })

  it('peek 初始为 null', () => {
    expect(peekStartupAudioCliDiagnostic()).toBeNull()
  })

  it('成功运行后缓存结果且 peek 可得', async () => {
    const d = makeDiagnostic({ configured: true, command: 'whisper-cli' })
    const res = await runStartupAudioCliDiagnostic({ runner: async () => d })
    expect(res).toBe(d)
    expect(peekStartupAudioCliDiagnostic()).toBe(d)
  })

  it('二次运行命中缓存: runner 只被调用一次', async () => {
    let calls = 0
    const d = makeDiagnostic()
    const runner = async () => {
      calls += 1
      return d
    }
    await runStartupAudioCliDiagnostic({ runner })
    await runStartupAudioCliDiagnostic({ runner })
    expect(calls).toBe(1)
  })

  it('并发运行共享在飞 Promise: runner 只被调用一次且结果同一', async () => {
    let calls = 0
    const d = makeDiagnostic()
    const runner = async () => {
      calls += 1
      await new Promise((r) => setTimeout(r, 10))
      return d
    }
    const [a, b] = await Promise.all([
      runStartupAudioCliDiagnostic({ runner }),
      runStartupAudioCliDiagnostic({ runner }),
    ])
    expect(a).toBe(b)
    expect(calls).toBe(1)
  })

  it('失败不缓存: rejection 后重试可成功(诚实重试语义)', async () => {
    let failNext = true
    const d = makeDiagnostic()
    const runner = async () => {
      if (failNext) {
        failNext = false
        throw new Error('boom')
      }
      return d
    }
    await expect(runStartupAudioCliDiagnostic({ runner })).rejects.toThrow('boom')
    expect(peekStartupAudioCliDiagnostic()).toBeNull()
    const res = await runStartupAudioCliDiagnostic({ runner })
    expect(res).toBe(d)
    expect(peekStartupAudioCliDiagnostic()).toBe(d)
  })

  it('reset 清空缓存', async () => {
    await runStartupAudioCliDiagnostic({ runner: async () => makeDiagnostic() })
    expect(peekStartupAudioCliDiagnostic()).not.toBeNull()
    resetStartupAudioCliDiagnostic()
    expect(peekStartupAudioCliDiagnostic()).toBeNull()
  })

  it('spawnImpl 与 homeDir 透传给 runner', async () => {
    let seen: { spawnImpl?: unknown; homeDir?: string } | null = null
    const spawnImpl = (async () => ({
      exitCode: 0,
      stdout: '',
      stderr: '',
      timedOut: false,
    })) as unknown as CliSpawnImpl
    await runStartupAudioCliDiagnostic({
      spawnImpl,
      homeDir: 'C:/tools',
      runner: async (opts) => {
        seen = opts
        return makeDiagnostic()
      },
    })
    expect(seen?.spawnImpl).toBe(spawnImpl)
    expect(seen?.homeDir).toBe('C:/tools')
  })
})

describe('[inc-353] 配置变更失效面(代际守卫 + 谓词)', () => {
  beforeEach(() => {
    resetStartupAudioCliDiagnostic()
  })

  it('isAudioCliDiagnosticConfigKey: nova.audio.cli. 前缀与 * 命中, 其他键不命中', () => {
    expect(isAudioCliDiagnosticConfigKey('nova.audio.cli.command')).toBe(true)
    expect(isAudioCliDiagnosticConfigKey('nova.audio.cli.args')).toBe(true)
    expect(isAudioCliDiagnosticConfigKey('*')).toBe(true)
    expect(isAudioCliDiagnosticConfigKey('nova.voice.settings')).toBe(false)
    expect(isAudioCliDiagnosticConfigKey('gateway')).toBe(false)
    expect(isAudioCliDiagnosticConfigKey('nova.audiocli.x')).toBe(false)
    // inc-364: 过滤视图态子路径排除(纯渲染端视图态, 诊断从不读取, 变更不触发失效与复核)
    expect(isAudioCliDiagnosticConfigKey('nova.audio.cli.filter.severityInfo')).toBe(false)
    expect(isAudioCliDiagnosticConfigKey('nova.audio.cli.filter.severityWarning')).toBe(false)
    expect(isAudioCliDiagnosticConfigKey('nova.audio.cli.filter.severityError')).toBe(false)
    expect(isAudioCliDiagnosticConfigKey('nova.audio.cli.filter.checkId')).toBe(false)
    expect(isAudioCliDiagnosticConfigKey('nova.audio.cli.filter.category')).toBe(false)
    // inc-366: acknowledged 键排除(纯渲染端视图态, 诊断从不读取)
    expect(isAudioCliDiagnosticConfigKey('nova.audio.cli.acknowledgedCheckIds')).toBe(false)
  })

  it('运行期间 reset: 旧代际结果作废, 自动以最新世代重试', async () => {
    let calls = 0
    let releaseFirst: (() => void) | null = null
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve })
    const runner = async () => {
      calls += 1
      if (calls === 1) {
        await gate
        return makeDiagnostic({ command: 'stale' })
      }
      return makeDiagnostic({ command: 'fresh' })
    }
    const pending = runStartupAudioCliDiagnostic({ runner })
    resetStartupAudioCliDiagnostic()
    releaseFirst?.()
    const res = await pending
    expect(res.command).toBe('fresh')
    expect(peekStartupAudioCliDiagnostic()?.command).toBe('fresh')
    expect(calls).toBe(2)
  })

  it('旧代际完成不误清新一代在飞: 晚到旧结果作废并共享新跑', async () => {
    let calls = 0
    let releaseFirst: (() => void) | null = null
    let releaseSecond: (() => void) | null = null
    const gate1 = new Promise<void>((resolve) => { releaseFirst = resolve })
    const gate2 = new Promise<void>((resolve) => { releaseSecond = resolve })
    const runner = async () => {
      calls += 1
      if (calls === 1) {
        await gate1
        return makeDiagnostic({ command: 'stale' })
      }
      await gate2
      return makeDiagnostic({ command: 'fresh' })
    }
    const p1 = runStartupAudioCliDiagnostic({ runner })
    resetStartupAudioCliDiagnostic()
    const p2 = runStartupAudioCliDiagnostic({ runner })
    expect(calls).toBe(2)
    releaseFirst?.()
    await new Promise((resolve) => setTimeout(resolve, 0))
    // 旧跑结果作废: 重试路径共享 p2, 不起第三次跑
    expect(calls).toBe(2)
    releaseSecond?.()
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1.command).toBe('fresh')
    expect(r2.command).toBe('fresh')
    expect(peekStartupAudioCliDiagnostic()?.command).toBe('fresh')
  })
})

describe('[inc-354] 历史记录器接缝(recorder seam)', () => {
  beforeEach(() => {
    // 双隔离: 清模块级 recorder(状态跨用例残留) + reset 缓存与代际。
    setAudioCliDiagnosticHistoryRecorder(null)
    resetStartupAudioCliDiagnostic()
  })

  it('fresh run: recorder 被调用一次且收到已提交结果', async () => {
    const seen: AudioCliDiagnostic[] = []
    setAudioCliDiagnosticHistoryRecorder((d) => seen.push(d))
    const d = makeDiagnostic({ command: 'whisper-cli' })
    const res = await runStartupAudioCliDiagnostic({ runner: async () => d })
    expect(seen.length).toBe(1)
    expect(seen[0]).toBe(res)
  })

  it('缓存命中: recorder 不再被调用', async () => {
    let calls = 0
    setAudioCliDiagnosticHistoryRecorder(() => {
      calls += 1
    })
    const d = makeDiagnostic()
    await runStartupAudioCliDiagnostic({ runner: async () => d })
    await runStartupAudioCliDiagnostic({ runner: async () => d })
    expect(calls).toBe(1)
  })

  it('失败: recorder 不被调用(只记录已提交结果)', async () => {
    let calls = 0
    setAudioCliDiagnosticHistoryRecorder(() => {
      calls += 1
    })
    await expect(
      runStartupAudioCliDiagnostic({ runner: async () => {
        throw new Error('boom')
      } }),
    ).rejects.toThrow('boom')
    expect(calls).toBe(0)
  })

  it('代际失配重试: 仅记录新提交的 fresh 结果一次(作废旧结果不记录)', async () => {
    const seen: AudioCliDiagnostic[] = []
    setAudioCliDiagnosticHistoryRecorder((d) => seen.push(d))
    let calls = 0
    let releaseFirst: (() => void) | null = null
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const runner = async () => {
      calls += 1
      if (calls === 1) {
        await gate
        return makeDiagnostic({ command: 'stale' })
      }
      return makeDiagnostic({ command: 'fresh' })
    }
    const pending = runStartupAudioCliDiagnostic({ runner })
    resetStartupAudioCliDiagnostic()
    releaseFirst?.()
    const res = await pending
    expect(res.command).toBe('fresh')
    expect(seen.length).toBe(1)
    expect(seen[0].command).toBe('fresh')
  })

  it('recorder 抛错: run 仍成功且入缓存(尽力而为吞)', async () => {
    setAudioCliDiagnosticHistoryRecorder(() => {
      throw new Error('ledger down')
    })
    const d = makeDiagnostic()
    const res = await runStartupAudioCliDiagnostic({ runner: async () => d })
    expect(res).toBe(d)
    expect(peekStartupAudioCliDiagnostic()).toBe(d)
  })
})

describe('[inc-356] 来源标签(source 贯穿 recorder)', () => {
  beforeEach(() => {
    // 双隔离: 同 inc-354 纪律(清模块级 recorder + reset 缓存与代际)。
    setAudioCliDiagnosticHistoryRecorder(null)
    resetStartupAudioCliDiagnostic()
  })

  it('显式 source: recorder 收到 options.source (startup)', async () => {
    const seen: Array<[AudioCliDiagnostic, string]> = []
    setAudioCliDiagnosticHistoryRecorder((d, source) => {
      seen.push([d, source])
    })
    const d = makeDiagnostic({ command: 'whisper-cli' })
    const res = await runStartupAudioCliDiagnostic({
      runner: async () => d,
      source: 'startup',
    })
    expect(seen.length).toBe(1)
    expect(seen[0][0]).toBe(res)
    expect(seen[0][1]).toBe('startup')
  })

  it('未指定 source: 缺省 pull (pull-or-run 缓存缺位补跑)', async () => {
    const seen: string[] = []
    setAudioCliDiagnosticHistoryRecorder((d, source) => {
      seen.push(source)
    })
    await runStartupAudioCliDiagnostic({ runner: async () => makeDiagnostic() })
    expect(seen).toEqual(['pull'])
  })

  it('代际失配重试: source 随原 opts 贯穿到 fresh 结果(仅记录一次)', async () => {
    const seen: Array<[string, string]> = []
    setAudioCliDiagnosticHistoryRecorder((d, source) => {
      seen.push([d.command ?? '', source])
    })
    let calls = 0
    let releaseFirst: (() => void) | null = null
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve })
    const runner = async () => {
      calls += 1
      if (calls === 1) {
        await gate
        return makeDiagnostic({ command: 'stale' })
      }
      return makeDiagnostic({ command: 'fresh' })
    }
    const pending = runStartupAudioCliDiagnostic({ runner, source: 'recheck' })
    resetStartupAudioCliDiagnostic()
    releaseFirst?.()
    const res = await pending
    expect(res.command).toBe('fresh')
    expect(seen.length).toBe(1)
    expect(seen[0]).toEqual(['fresh', 'recheck'])
  })
})

describe('[inc-369] 启动诊断时间戳面: storedAt 打点与暴露', () => {
  beforeEach(() => {
    resetStartupAudioCliDiagnostic()
  })

  it('peek at 初始为 null(无缓存无新鲜度)', () => {
    expect(peekStartupAudioCliDiagnosticAt()).toBeNull()
  })

  it('成功提交后 at 为 [before, now] 区间内有限数', async () => {
    const before = Date.now()
    await runStartupAudioCliDiagnostic({ runner: async () => makeDiagnostic() })
    const at = peekStartupAudioCliDiagnosticAt()
    expect(at).not.toBeNull()
    if (at !== null) {
      expect(at).toBeGreaterThanOrEqual(before)
      expect(at).toBeLessThanOrEqual(Date.now())
    }
  })

  it('缓存命中原提交时刻不重打', async () => {
    await runStartupAudioCliDiagnostic({ runner: async () => makeDiagnostic() })
    const at1 = peekStartupAudioCliDiagnosticAt()
    await runStartupAudioCliDiagnostic({ runner: async () => makeDiagnostic() })
    expect(peekStartupAudioCliDiagnosticAt()).toBe(at1)
  })

  it('reset 清空时刻: 无缓存无新鲜度', async () => {
    await runStartupAudioCliDiagnostic({ runner: async () => makeDiagnostic() })
    expect(peekStartupAudioCliDiagnosticAt()).not.toBeNull()
    resetStartupAudioCliDiagnostic()
    expect(peekStartupAudioCliDiagnosticAt()).toBeNull()
  })

  it('失败不缓存: 不打点时刻(诚实重试)', async () => {
    await expect(
      runStartupAudioCliDiagnostic({ runner: async () => { throw new Error('boom') } }),
    ).rejects.toThrow('boom')
    expect(peekStartupAudioCliDiagnosticAt()).toBeNull()
  })
})

describe('[inc-378] 防抖窗口内拉取语义面(窗口 singleflight)', () => {
  beforeEach(() => {
    resetStartupAudioCliDiagnostic()
    setPendingStartupAudioCliRecheck(null)
    setAudioCliDiagnosticHistoryRecorder(null)
  })

  afterEach(() => {
    setPendingStartupAudioCliRecheck(null)
  })

  it('缓存命中: pull 直接回缓存, 不加入待定复核', async () => {
    const d = makeDiagnostic({ command: 'cached' })
    await runStartupAudioCliDiagnostic({ runner: async () => d })
    setPendingStartupAudioCliRecheck(new Promise<AudioCliDiagnostic>(() => {}))
    const res = await pullStartupAudioCliDiagnostic()
    expect(res.command).toBe('cached')
  })

  it('窗口内拉取共享待定复核: 两次 pull 同一结果且 runner 只跑一次', async () => {
    let calls = 0
    const d = makeDiagnostic({ command: 'recheck-result' })
    const pendingRun = runStartupAudioCliDiagnostic({
      runner: async () => {
        calls += 1
        return d
      },
    })
    setPendingStartupAudioCliRecheck(pendingRun)
    const [r1, r2] = await Promise.all([
      pullStartupAudioCliDiagnostic(),
      pullStartupAudioCliDiagnostic(),
    ])
    expect(calls).toBe(1)
    expect(r1.command).toBe('recheck-result')
    expect(r2).toBe(r1)
  })

  it('无待定复核: pull 回退标准 pull-or-run 补跑', async () => {
    let calls = 0
    const d = makeDiagnostic({ command: 'pulled' })
    const res = await pullStartupAudioCliDiagnostic({
      runner: async () => {
        calls += 1
        return d
      },
    })
    expect(res.command).toBe('pulled')
    expect(calls).toBe(1)
    expect(peekStartupAudioCliDiagnostic()?.command).toBe('pulled')
  })

  it('待定复核失败: pull 收到原拒绝(诚实上抛), 清除后重试可成功', async () => {
    const failing = runStartupAudioCliDiagnostic({
      runner: async () => {
        throw new Error('recheck-boom')
      },
    })
    setPendingStartupAudioCliRecheck(failing)
    await expect(pullStartupAudioCliDiagnostic()).rejects.toThrow('recheck-boom')
    setPendingStartupAudioCliRecheck(null)
    const d = makeDiagnostic({ command: 'recovered' })
    const res = await pullStartupAudioCliDiagnostic({ runner: async () => d })
    expect(res.command).toBe('recovered')
  })

  it('reset 不清除待定复核: 窗口幸存失效, pull 仍共享', async () => {
    const d = makeDiagnostic({ command: 'windowed' })
    let settle!: (v: AudioCliDiagnostic) => void
    const windowed = new Promise<AudioCliDiagnostic>((resolve) => {
      settle = resolve
    })
    setPendingStartupAudioCliRecheck(windowed)
    resetStartupAudioCliDiagnostic()
    settle(d)
    const res = await pullStartupAudioCliDiagnostic()
    expect(res.command).toBe('windowed')
  })

  it('代际守卫重试透传: 共享复核中途失效, 加入者收敛到最新世代结果', async () => {
    let calls = 0
    let releaseFirst: (() => void) | null = null
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const runner = async () => {
      calls += 1
      if (calls === 1) {
        await gate
        return makeDiagnostic({ command: 'stale' })
      }
      return makeDiagnostic({ command: 'fresh' })
    }
    const pendingRun = runStartupAudioCliDiagnostic({ runner })
    setPendingStartupAudioCliRecheck(pendingRun)
    const pulling = pullStartupAudioCliDiagnostic()
    resetStartupAudioCliDiagnostic()
    releaseFirst?.()
    const res = await pulling
    expect(res.command).toBe('fresh')
    expect(calls).toBe(2)
  })

  it('清除待定复核后: pull 不再共享, 起新跑', async () => {
    const d1 = makeDiagnostic({ command: 'first' })
    const windowed = new Promise<AudioCliDiagnostic>((resolve) => {
      resolve(d1)
    })
    setPendingStartupAudioCliRecheck(windowed)
    setPendingStartupAudioCliRecheck(null)
    const d2 = makeDiagnostic({ command: 'second' })
    const res = await pullStartupAudioCliDiagnostic({ runner: async () => d2 })
    expect(res.command).toBe('second')
  })
})