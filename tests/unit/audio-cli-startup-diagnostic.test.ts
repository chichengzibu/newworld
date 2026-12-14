/**
 * [inc-348] 启动音频 CLI 自动诊断单测 —— openclaw doctor 启动等价。
 * 覆盖: peek 初始 null / 成功缓存 / 二次命中缓存 / 并发在飞共享 /
 * 失败不缓存可重试 / reset 清空 / 选项透传。假路径一律正斜杠形态。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import {
  runStartupAudioCliDiagnostic,
  peekStartupAudioCliDiagnostic,
  resetStartupAudioCliDiagnostic,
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
    issues: [],
    suggestions: [],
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