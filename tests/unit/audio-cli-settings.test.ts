/**
 * New World - audioCliSettings 单测(inc-344 本地 CLI 转写回退配置面)
 *
 * 主进程配置模块全分支: 未配置 / command 空 / 合法(command trim) /
 * 非法 JSON / 非数组 / 非字符串元素 / 空数组 / set 往返 / 非数组 args 归一 /
 * ConfigStore 抛错防御。ConfigStore.getInstance 全替身(Map 存储)。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'

const store = vi.hoisted(() => ({ data: new Map<string, unknown>() }))
const getSpy = vi.hoisted(() => vi.fn())
const setSpy = vi.hoisted(() => vi.fn())

vi.mock('../../electron/core/ConfigStore', () => ({
  ConfigStore: {
    getInstance: () => ({
      get: (key: string) => getSpy(key),
      set: (key: string, value: unknown) => setSpy(key, value),
    }),
  },
}))

import {
  getAudioCliEntry,
  setAudioCliEntry,
  hasAudioCliConfig,
  getAudioCliWavRequired,
  setAudioCliWavRequired,
  getAudioCliArgsDiagnostic,
} from '../../electron/llm/audioCliSettings'

const KEY_COMMAND = 'nova.audio.cli.command'
const KEY_ARGS = 'nova.audio.cli.args'

beforeEach(() => {
  store.data.clear()
  getSpy.mockReset()
  setSpy.mockReset()
  getSpy.mockImplementation((key: string) => store.data.get(key))
  setSpy.mockImplementation((key: string, value: unknown) => {
    store.data.set(key, value)
    return true
  })
})

describe('getAudioCliEntry', () => {
  it('未配置 → null, hasAudioCliConfig false', () => {
    expect(getAudioCliEntry()).toBeNull()
    expect(hasAudioCliConfig()).toBe(false)
  })

  it('command 空字符串 → null', () => {
    store.data.set(KEY_COMMAND, '   ')
    store.data.set(KEY_ARGS, '["-m"]')
    expect(getAudioCliEntry()).toBeNull()
  })

  it('合法配置 → command trim + args 数组', () => {
    store.data.set(KEY_COMMAND, '  whisper-cli  ')
    store.data.set(KEY_ARGS, JSON.stringify(['-m', 'models/ggml-base.bin', '-f', '{{AudioPath}}']))
    expect(getAudioCliEntry()).toEqual({
      command: 'whisper-cli',
      args: ['-m', 'models/ggml-base.bin', '-f', '{{AudioPath}}'],
      language: '',
      prompt: '',
    })
    expect(hasAudioCliConfig()).toBe(true)
  })

  it('args 非法 JSON → null(解析失败按未配置如实)', () => {
    store.data.set(KEY_COMMAND, 'whisper-cli')
    store.data.set(KEY_ARGS, '-m not json')
    expect(getAudioCliEntry()).toBeNull()
  })

  it('args 非数组(JSON 对象) → null', () => {
    store.data.set(KEY_COMMAND, 'whisper-cli')
    store.data.set(KEY_ARGS, '{"a":1}')
    expect(getAudioCliEntry()).toBeNull()
  })

  it('args 含非字符串元素 → null', () => {
    store.data.set(KEY_COMMAND, 'whisper-cli')
    store.data.set(KEY_ARGS, '["-m", 42]')
    expect(getAudioCliEntry()).toBeNull()
  })

  it('args 空数组 → null', () => {
    store.data.set(KEY_COMMAND, 'whisper-cli')
    store.data.set(KEY_ARGS, '[]')
    expect(getAudioCliEntry()).toBeNull()
  })

  it('ConfigStore 抛错 → null 不上抛', () => {
    getSpy.mockImplementation(() => {
      throw new Error('boom')
    })
    expect(getAudioCliEntry()).toBeNull()
    expect(hasAudioCliConfig()).toBe(false)
  })
})

describe('setAudioCliEntry', () => {
  it('往返: command trim + args JSON 字符串存储', () => {
    const ok = setAudioCliEntry('  whisper-cli  ', ['-m', 'models/ggml-base.bin'])
    expect(ok).toBe(true)
    expect(store.data.get(KEY_COMMAND)).toBe('whisper-cli')
    expect(store.data.get(KEY_ARGS)).toBe('["-m","models/ggml-base.bin"]')
    expect(getAudioCliEntry()).toEqual({
      command: 'whisper-cli',
      args: ['-m', 'models/ggml-base.bin'],
      language: '',
      prompt: '',
    })
  })

  it('args 非数组 → 归一存 [] → 读取为 null(诚实未配置)', () => {
    const ok = setAudioCliEntry('whisper-cli', null as unknown as string[])
    expect(ok).toBe(true)
    expect(store.data.get(KEY_ARGS)).toBe('[]')
    expect(getAudioCliEntry()).toBeNull()
  })

  it('ConfigStore 抛错 → false 不上抛', () => {
    setSpy.mockImplementation(() => {
      throw new Error('disk full')
    })
    expect(setAudioCliEntry('whisper-cli', ['-m'])).toBe(false)
  })
})

describe('[inc-345] wavRequired 面', () => {
  it('未配置 → false', () => {
    expect(getAudioCliWavRequired()).toBe(false)
  })

  it('set true → 存储 true → 读回 true', () => {
    expect(setAudioCliWavRequired(true)).toBe(true)
    expect(store.data.get('nova.audio.cli.wavRequired')).toBe(true)
    expect(getAudioCliWavRequired()).toBe(true)
  })

  it('非 true 值 → 存储 false(严格布尔不猜测)', () => {
    setAudioCliWavRequired('yes' as unknown as boolean)
    expect(store.data.get('nova.audio.cli.wavRequired')).toBe(false)
    expect(getAudioCliWavRequired()).toBe(false)
  })

  it('ConfigStore 抛错 → false 不上抛', () => {
    getSpy.mockImplementation(() => {
      throw new Error('boom')
    })
    expect(getAudioCliWavRequired()).toBe(false)
  })
})


describe('[inc-350] language/prompt 读取与归一', () => {
  it('language 归一主语言子标签 + prompt trim(openclaw local-audio 纪律)', () => {
    store.data.set(KEY_COMMAND, 'whisper-cli')
    store.data.set(KEY_ARGS, '["-m"]')
    store.data.set('nova.audio.cli.language', '  zh-CN  ')
    store.data.set('nova.audio.cli.prompt', '  meeting notes  ')
    const e = getAudioCliEntry()
    expect(e?.language).toBe('zh')
    expect(e?.prompt).toBe('meeting notes')
    store.data.set('nova.audio.cli.language', '  en_US  ')
    expect(getAudioCliEntry()?.language).toBe('en')
  })

  it('language/prompt 未配置 → 空串(如实缺省)', () => {
    store.data.set(KEY_COMMAND, 'whisper-cli')
    store.data.set(KEY_ARGS, '["-m"]')
    expect(getAudioCliEntry()?.language).toBe('')
    expect(getAudioCliEntry()?.prompt).toBe('')
  })

  it('language 非字符串 → 空串(诚实兜底)', () => {
    store.data.set(KEY_COMMAND, 'whisper-cli')
    store.data.set(KEY_ARGS, '["-m"]')
    store.data.set('nova.audio.cli.language', 123)
    expect(getAudioCliEntry()?.language).toBe('')
  })
})

describe('getAudioCliArgsDiagnostic', () => {
  it('未配置 → present false valid false', () => {
    expect(getAudioCliArgsDiagnostic()).toEqual({ present: false, valid: false, emptyCount: 0 })
  })

  it('空白串 → present false', () => {
    store.data.set(KEY_ARGS, '   ')
    expect(getAudioCliArgsDiagnostic()).toEqual({ present: false, valid: false, emptyCount: 0 })
  })

  it('非法 JSON → present true valid false', () => {
    store.data.set(KEY_ARGS, '{not-json')
    expect(getAudioCliArgsDiagnostic()).toEqual({ present: true, valid: false, emptyCount: 0 })
  })

  it('合法 JSON 非数组 → valid false', () => {
    store.data.set(KEY_ARGS, '{"a": 1}')
    expect(getAudioCliArgsDiagnostic()).toEqual({ present: true, valid: false, emptyCount: 0 })
  })

  it('空数组 → valid false', () => {
    store.data.set(KEY_ARGS, '[]')
    expect(getAudioCliArgsDiagnostic()).toEqual({ present: true, valid: false, emptyCount: 0 })
  })

  it('非字符串元素 → valid false', () => {
    store.data.set(KEY_ARGS, JSON.stringify(['-m', 42]))
    expect(getAudioCliArgsDiagnostic()).toEqual({ present: true, valid: false, emptyCount: 0 })
  })

  it('合法数组 → present true valid true', () => {
    store.data.set(KEY_ARGS, JSON.stringify(['-m', 'model.bin']))
    expect(getAudioCliArgsDiagnostic()).toEqual({ present: true, valid: true, emptyCount: 0 })
  })

  it('ConfigStore 抛错 → 防御回退 present false', () => {
    getSpy.mockImplementation(() => {
      throw new Error('boom')
    })
    expect(getAudioCliArgsDiagnostic()).toEqual({ present: false, valid: false, emptyCount: 0 })
  })

  it('合法数组含空串元素 → emptyCount 计数', () => {
    store.data.set(KEY_ARGS, JSON.stringify(['-m', '', 'model.bin']))
    expect(getAudioCliArgsDiagnostic()).toEqual({ present: true, valid: true, emptyCount: 1 })
  })

  it('纯空白元素亦计数(trim 口径与 present 一致)', () => {
    store.data.set(KEY_ARGS, JSON.stringify(['  ', '   ', '-l', 'zh']))
    expect(getAudioCliArgsDiagnostic()).toEqual({ present: true, valid: true, emptyCount: 2 })
  })
})

describe('inc-396: CLI 专用 VAD 旋钮(getAudioCliEntry 归一面)', () => {
  const KEY_CLI_VAD_SEGMENT_MODE = 'nova.audio.cli.vadSegmentMode'
  const KEY_CLI_VAD_NOISE_DB = 'nova.audio.cli.vadNoiseDb'
  const KEY_CLI_VAD_MIN_SILENCE = 'nova.audio.cli.vadMinSilenceSeconds'

  const validCli = () => {
    store.data.set(KEY_COMMAND, 'whisper-cli')
    store.data.set(KEY_ARGS, JSON.stringify(['-m', 'model.bin']))
  }

  it('未设 → 三字段 undefined(跟随共享设置, 零回归)', () => {
    validCli()
    const e = getAudioCliEntry()
    expect(e?.vadSegmentMode).toBeUndefined()
    expect(e?.vadNoiseDb).toBeUndefined()
    expect(e?.vadMinSilenceSeconds).toBeUndefined()
  })

  it('合法值透传: vadSegmentMode time/vad + 区间内双旋钮', () => {
    validCli()
    store.data.set(KEY_CLI_VAD_SEGMENT_MODE, 'time')
    store.data.set(KEY_CLI_VAD_NOISE_DB, -50)
    store.data.set(KEY_CLI_VAD_MIN_SILENCE, 0.8)
    const e = getAudioCliEntry()
    expect(e?.vadSegmentMode).toBe('time')
    expect(e?.vadNoiseDb).toBe(-50)
    expect(e?.vadMinSilenceSeconds).toBe(0.8)
    store.data.set(KEY_CLI_VAD_SEGMENT_MODE, 'vad')
    expect(getAudioCliEntry()?.vadSegmentMode).toBe('vad')
  })

  it('非法/越界 → undefined(跟随共享, 诚实归一)', () => {
    validCli()
    store.data.set(KEY_CLI_VAD_SEGMENT_MODE, 'auto')
    store.data.set(KEY_CLI_VAD_NOISE_DB, -95)
    store.data.set(KEY_CLI_VAD_MIN_SILENCE, 11)
    const e = getAudioCliEntry()
    expect(e?.vadSegmentMode).toBeUndefined()
    expect(e?.vadNoiseDb).toBeUndefined()
    expect(e?.vadMinSilenceSeconds).toBeUndefined()
    store.data.set(KEY_CLI_VAD_NOISE_DB, 'noisy')
    store.data.set(KEY_CLI_VAD_MIN_SILENCE, 0)
    const e2 = getAudioCliEntry()
    expect(e2?.vadNoiseDb).toBeUndefined()
    expect(e2?.vadMinSilenceSeconds).toBeUndefined()
  })

  it('边界值钉死: -90/-5 与 (0,10] 端点透传', () => {
    validCli()
    store.data.set(KEY_CLI_VAD_NOISE_DB, -90)
    store.data.set(KEY_CLI_VAD_MIN_SILENCE, 10)
    const e = getAudioCliEntry()
    expect(e?.vadNoiseDb).toBe(-90)
    expect(e?.vadMinSilenceSeconds).toBe(10)
    store.data.set(KEY_CLI_VAD_NOISE_DB, -5)
    expect(getAudioCliEntry()?.vadNoiseDb).toBe(-5)
  })
})
