/**
 * New World - AudioCliDetection 单测(inc-346 CLI 自动检测面)
 *
 * doctor/best-effort 检测纪律全缝面: 常量钉死 / ~ 展开 / 查找形态(win32 where) /
 * findCliOnPath 五分支(首行路径/非零/空输出/spawnError/超时) / 候选检测部分命中 /
 * diagnoseAudioCli 五场景(未配置 / 命令在位 / 缺位点名配置路径 + 候选报告 /
 * wavRequired 缺 ffmpeg / wavRequired 有 ffmpeg)。audioCliSettings 以 Map 替身。
 * 假路径一律正斜杠(避免转义雷区); ~ 反斜杠形态经 String.fromCharCode 构造。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import * as os from 'node:os'
import {
  AUDIO_CLI_DETECT_TIMEOUT_MS,
  AUDIO_CLI_CANDIDATES,
  cliLookupInvocation,
  detectAudioCliCandidates,
  diagnoseAudioCli,
  expandTildePath,
  findCliOnPath,
} from '../../electron/llm/AudioCliDetection'

const store = vi.hoisted(() => ({ data: new Map<string, unknown>() }))

vi.mock('../../electron/llm/audioCliSettings', () => ({
  getAudioCliEntry: () => {
    const command = store.data.get('nova.audio.cli.command')
    const argsRaw = store.data.get('nova.audio.cli.args')
    if (typeof command !== 'string' || command.trim() === '') return null
    if (typeof argsRaw !== 'string') return null
    try {
      const parsed = JSON.parse(argsRaw)
      if (!Array.isArray(parsed) || parsed.length === 0) return null
      if (!parsed.every((a) => typeof a === 'string')) return null
      const languageRaw = store.data.get('nova.audio.cli.language')
      const promptRaw = store.data.get('nova.audio.cli.prompt')
      return {
        command: command.trim(),
        args: parsed as string[],
        language: typeof languageRaw === 'string' ? languageRaw.trim() : '',
        prompt: typeof promptRaw === 'string' ? promptRaw.trim() : '',
      }
    } catch {
      return null
    }
  },
  hasAudioCliConfig: () => false,
  getAudioCliWavRequired: () => store.data.get('nova.audio.cli.wavRequired') === true,
  getAudioCliArgsDiagnostic: () => {
    const argsRaw = store.data.get('nova.audio.cli.args')
    const present = typeof argsRaw === 'string' && argsRaw.trim() !== ''
    if (!present) return { present: false, valid: false, emptyCount: 0 }
    try {
      const parsed = JSON.parse(argsRaw)
      const valid = Array.isArray(parsed) && parsed.length > 0 && parsed.every((a: unknown) => typeof a === 'string')
      if (!valid) return { present: true, valid: false, emptyCount: 0 }
      let emptyCount = 0
      for (const a of parsed as string[]) {
        if (a.trim() === '') emptyCount++
      }
      return { present: true, valid, emptyCount }
    } catch {
      return { present: true, valid: false, emptyCount: 0 }
    }
  },
}))

type LookupRoute = 'missing' | 'found' | 'timeout' | 'error'

const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: '', timedOut: false })
const missing = () => ({ exitCode: 1, stdout: '', stderr: 'not found', timedOut: false })

/** 假 spawn: where/which 按路由应答, 其余命令报意外 */
const routeLookup = (routes: Record<string, LookupRoute>) =>
  vi.fn(async (cmd: string, args: string[]) => {
    if (cmd === 'where' || cmd === 'which') {
      const route = routes[args[0]] ?? 'missing'
      if (route === 'timeout') return { exitCode: -1, stdout: '', stderr: '', timedOut: true }
      if (route === 'error') return { exitCode: -1, stdout: '', stderr: '', timedOut: false, spawnError: 'boom' }
      if (route === 'found') return ok('C:/tools/' + args[0] + '.exe\n')
      return missing()
    }
    return { exitCode: -1, stdout: '', stderr: '', timedOut: false, spawnError: 'unexpected spawn ' + cmd }
  })

beforeEach(() => {
  store.data.clear()
})

describe('常量钉死', () => {
  it('检测超时 5s, 候选序 whisper-cli → whisper(openclaw 检测序等价)', () => {
    expect(AUDIO_CLI_DETECT_TIMEOUT_MS).toBe(5_000)
    expect(AUDIO_CLI_CANDIDATES).toEqual(['whisper-cli', 'whisper'])
  })
})

describe('expandTildePath', () => {
  it('~/ 与 ~ 反斜杠形态展开为主目录(自定义 homeDir 注入)', () => {
    expect(expandTildePath('~/bin/whisper-cli', '/home/u')).toBe('/home/u/bin/whisper-cli')
    const bs = String.fromCharCode(92)
    expect(expandTildePath('~' + bs + 'bin' + bs + 'whisper-cli', 'C:/Users/u')).toBe('C:/Users/u' + bs + 'bin' + bs + 'whisper-cli')
    expect(expandTildePath('~', '/home/u')).toBe('/home/u')
  })

  it('无 ~ 前缀原样(字符串中部 ~ 不展开, 缺省 homeDir 为 os.homedir)', () => {
    expect(expandTildePath('whisper-cli')).toBe('whisper-cli')
    expect(expandTildePath('C:/tools/whisper-cli.exe')).toBe('C:/tools/whisper-cli.exe')
    expect(expandTildePath('a~b')).toBe('a~b')
    expect(expandTildePath('~')).toBe(os.homedir())
  })
})

describe('cliLookupInvocation', () => {
  it('win32 经 where, 其余经 which(不执行目标 CLI)', () => {
    const inv = cliLookupInvocation('whisper-cli')
    if (process.platform === 'win32') {
      expect(inv).toEqual({ bin: 'where', args: ['whisper-cli'] })
    } else {
      expect(inv).toEqual({ bin: 'which', args: ['whisper-cli'] })
    }
  })
})

describe('findCliOnPath', () => {
  it('exit 0 多行输出 → 首个非空行完整路径', async () => {
    const spawnImpl = vi.fn(async () => ok('C:/a/whisper.exe\r\n\r\nC:/b/other.exe\n'))
    const found = await findCliOnPath('whisper', { spawnImpl })
    expect(found).toBe('C:/a/whisper.exe')
  })

  it('非零退出 → null', async () => {
    const spawnImpl = vi.fn(async () => missing())
    expect(await findCliOnPath('whisper-cli', { spawnImpl })).toBeNull()
  })

  it('exit 0 但空输出 → null(诚实缺位)', async () => {
    const spawnImpl = vi.fn(async () => ok('\n   \n'))
    expect(await findCliOnPath('whisper-cli', { spawnImpl })).toBeNull()
  })

  it('spawnError / 超时 → null, 永不抛', async () => {
    const spawnImpl = vi.fn(async () => ({ exitCode: -1, stdout: '', stderr: '', timedOut: false, spawnError: 'boom' }))
    expect(await findCliOnPath('whisper-cli', { spawnImpl })).toBeNull()
    const timeoutImpl = vi.fn(async () => ({ exitCode: -1, stdout: '', stderr: '', timedOut: true }))
    expect(await findCliOnPath('whisper-cli', { spawnImpl: timeoutImpl })).toBeNull()
  })

  it('自定义超时透传执行器', async () => {
    let seenTimeout = 0
    const spawnImpl = vi.fn(async (_cmd: string, _args: string[], opts: { timeoutMs: number }) => {
      seenTimeout = opts.timeoutMs
      return missing()
    })
    await findCliOnPath('whisper-cli', { spawnImpl, timeoutMs: 3_000 })
    expect(seenTimeout).toBe(3_000)
  })
})

describe('detectAudioCliCandidates', () => {
  it('部分命中: whisper-cli 在位, whisper 缺位', async () => {
    const spawnImpl = routeLookup({ 'whisper-cli': 'found', whisper: 'missing' })
    const report = await detectAudioCliCandidates({ spawnImpl })
    expect(report.candidates).toHaveLength(2)
    expect(report.detected).toHaveLength(1)
    expect(report.detected[0].name).toBe('whisper-cli')
    expect(report.detected[0].path).toBe('C:/tools/whisper-cli.exe')
  })

  it('全缺位 → detected 空(best-effort 不抛)', async () => {
    const spawnImpl = routeLookup({})
    const report = await detectAudioCliCandidates({ spawnImpl })
    expect(report.detected).toHaveLength(0)
  })
})

describe('diagnoseAudioCli', () => {
  const validArgs = JSON.stringify(['-m', 'models/ggml-base.bin', '-f', '{{AudioPath}}'])

  it('未配置 → configured false, 无 error 级 finding, 候选 info 报告', async () => {
    const spawnImpl = routeLookup({ 'whisper-cli': 'found' })
    const d = await diagnoseAudioCli({ spawnImpl })
    expect(d.configured).toBe(false)
    expect(d.command).toBeNull()
    expect(d.findings).toHaveLength(1)
    expect(d.findings[0].checkId).toBe('audio-cli/candidates-detected')
    expect(d.findings[0].severity).toBe('info')
    expect(d.findings[0].message).toContain('whisper-cli @ C:/tools/whisper-cli.exe')
    expect(d.findings[0].fixHint).toContain('never changes configuration automatically')
  })

  it('已配置 + 命令在位 → 无 finding(健康)', async () => {
    store.data.set('nova.audio.cli.command', 'whisper-cli')
    store.data.set('nova.audio.cli.args', validArgs)
    const spawnImpl = routeLookup({ 'whisper-cli': 'found' })
    const d = await diagnoseAudioCli({ spawnImpl })
    expect(d.configured).toBe(true)
    expect(d.commandFound).toBe(true)
    expect(d.commandPath).toBe('C:/tools/whisper-cli.exe')
    expect(d.findings).toEqual([])
  })

  it('已配置 + 命令缺位 → error finding 点名 nova.audio.cli.command + 候选 info 报告', async () => {
    store.data.set('nova.audio.cli.command', 'whisper-xyz')
    store.data.set('nova.audio.cli.args', validArgs)
    const spawnImpl = routeLookup({ 'whisper-cli': 'found' })
    const d = await diagnoseAudioCli({ spawnImpl })
    expect(d.commandFound).toBe(false)
    expect(d.findings).toHaveLength(2)
    expect(d.findings[0].checkId).toBe('audio-cli/command-not-found')
    expect(d.findings[0].severity).toBe('error')
    expect(d.findings[0].message).toContain('cli command not found: whisper-xyz')
    expect(d.findings[0].path).toBe('nova.audio.cli.command')
    expect(d.findings[1].checkId).toBe('audio-cli/candidates-detected')
    expect(d.findings[1].message).toContain('whisper-cli')
  })

  it('wavRequired + ffmpeg 缺位 → error finding 点名 nova.audio.cli.wavRequired', async () => {
    store.data.set('nova.audio.cli.command', 'whisper-cli')
    store.data.set('nova.audio.cli.args', validArgs)
    store.data.set('nova.audio.cli.wavRequired', true)
    const spawnImpl = routeLookup({ 'whisper-cli': 'found', ffmpeg: 'missing' })
    const d = await diagnoseAudioCli({ spawnImpl })
    expect(d.ffmpegFound).toBe(false)
    expect(d.findings).toHaveLength(1)
    expect(d.findings[0].checkId).toBe('audio-cli/ffmpeg-not-found')
    expect(d.findings[0].severity).toBe('error')
    expect(d.findings[0].message).toContain('wavRequired is enabled but ffmpeg')
    expect(d.findings[0].path).toBe('nova.audio.cli.wavRequired')
  })

  it('wavRequired + ffmpeg 在位 → 无 finding; 关闭时不检查 ffmpeg', async () => {
    store.data.set('nova.audio.cli.command', 'whisper-cli')
    store.data.set('nova.audio.cli.args', validArgs)
    store.data.set('nova.audio.cli.wavRequired', true)
    const spawnImpl = routeLookup({ 'whisper-cli': 'found', ffmpeg: 'found' })
    const d = await diagnoseAudioCli({ spawnImpl })
    expect(d.ffmpegFound).toBe(true)
    expect(d.findings).toEqual([])
  })

  it('~ 命令 → 查找收到展开后路径', async () => {
    store.data.set('nova.audio.cli.command', '~/bin/whisper-cli')
    store.data.set('nova.audio.cli.args', validArgs)
    const seenLookups: string[] = []
    const spawnImpl = vi.fn(async (cmd: string, args: string[]) => {
      if (cmd === 'where' || cmd === 'which') {
        seenLookups.push(args[0])
        return ok('C:/expanded/whisper-cli.exe\n')
      }
      return missing()
    })
    const d = await diagnoseAudioCli({ spawnImpl })
    expect(seenLookups[0]).toBe(os.homedir() + '/bin/whisper-cli')
    expect(d.commandFound).toBe(true)
    expect(d.commandPath).toBe('C:/expanded/whisper-cli.exe')
  })
})

describe('[inc-350] placeholder-unset doctor 检查', () => {
  it('args 引用 {{Language}} 但未配置 → info finding 点名 nova.audio.cli.language', async () => {
    store.data.set('nova.audio.cli.command', 'whisper-cli')
    store.data.set('nova.audio.cli.args', JSON.stringify(['-m', 'model.bin', '-l', '{{Language}}']))
    const spawnImpl = routeLookup({ 'whisper-cli': 'found' })
    const d = await diagnoseAudioCli({ spawnImpl })
    const unset = d.findings.filter((x) => x.checkId === 'audio-cli/placeholder-unset')
    expect(unset).toHaveLength(1)
    expect(unset[0].severity).toBe('info')
    expect(unset[0].path).toBe('nova.audio.cli.language')
    expect(unset[0].category).toBe('recommended')
  })

  it('language 已配置 → 无 placeholder-unset finding', async () => {
    store.data.set('nova.audio.cli.command', 'whisper-cli')
    store.data.set('nova.audio.cli.args', JSON.stringify(['-m', 'model.bin', '-l', '{{Language}}']))
    store.data.set('nova.audio.cli.language', 'zh')
    const spawnImpl = routeLookup({ 'whisper-cli': 'found' })
    const d = await diagnoseAudioCli({ spawnImpl })
    expect(d.findings).toHaveLength(0)
  })

  it('args 引用 {{Prompt}} 但未配置 → info finding 点名 nova.audio.cli.prompt', async () => {
    store.data.set('nova.audio.cli.command', 'whisper-cli')
    store.data.set('nova.audio.cli.args', JSON.stringify(['-m', 'model.bin', '--prompt', '{{Prompt}}']))
    const spawnImpl = routeLookup({ 'whisper-cli': 'found' })
    const d = await diagnoseAudioCli({ spawnImpl })
    const unset = d.findings.filter((x) => x.checkId === 'audio-cli/placeholder-unset')
    expect(unset).toHaveLength(1)
    expect(unset[0].path).toBe('nova.audio.cli.prompt')
  })
})

describe('[inc-365] warning 级检查面: args 无效格式 + 配置值未使用', () => {
  const foundArgs = JSON.stringify(['-m', 'models/ggml-base.bin', '-f', '{{AudioPath}}'])

  it('args 非法 JSON → warning finding 点名 nova.audio.cli.args(fix-now)', async () => {
    store.data.set('nova.audio.cli.command', 'whisper-cli')
    store.data.set('nova.audio.cli.args', '{not-json')
    // 无候选在位隔离检查面: args 无效时 entry null → commandFound false, 有候选会连带 candidates-detected
    const spawnImpl = routeLookup({})
    const d = await diagnoseAudioCli({ spawnImpl })
    expect(d.configured).toBe(false)
    expect(d.findings).toHaveLength(1)
    expect(d.findings[0].checkId).toBe('audio-cli/args-invalid-format')
    expect(d.findings[0].severity).toBe('warning')
    expect(d.findings[0].category).toBe('fix-now')
    expect(d.findings[0].path).toBe('nova.audio.cli.args')
  })

  it('args 合法 JSON 但非数组/空数组/非字符串元素 → 同检查命中', async () => {
    store.data.set('nova.audio.cli.command', 'whisper-cli')
    store.data.set('nova.audio.cli.args', '{"a": 1}')
    const spawnImpl = routeLookup({})
    const d = await diagnoseAudioCli({ spawnImpl })
    expect(d.findings).toHaveLength(1)
    expect(d.findings[0].checkId).toBe('audio-cli/args-invalid-format')
    store.data.set('nova.audio.cli.args', '[]')
    const d2 = await diagnoseAudioCli({ spawnImpl })
    expect(d2.findings).toHaveLength(1)
    expect(d2.findings[0].checkId).toBe('audio-cli/args-invalid-format')
    store.data.set('nova.audio.cli.args', JSON.stringify(['-m', 42]))
    const d3 = await diagnoseAudioCli({ spawnImpl })
    expect(d3.findings).toHaveLength(1)
    expect(d3.findings[0].checkId).toBe('audio-cli/args-invalid-format')
  })

  it('args 空白串 → 视为未配置, 无 args-invalid finding', async () => {
    store.data.set('nova.audio.cli.command', 'whisper-cli')
    store.data.set('nova.audio.cli.args', '   ')
    const spawnImpl = routeLookup({})
    const d = await diagnoseAudioCli({ spawnImpl })
    expect(d.configured).toBe(false)
    expect(d.findings).toHaveLength(0)
  })

  it('language 已配置但 args 未引用 {{Language}} → warning finding(recommended)', async () => {
    store.data.set('nova.audio.cli.command', 'whisper-cli')
    store.data.set('nova.audio.cli.args', foundArgs)
    store.data.set('nova.audio.cli.language', 'zh')
    const spawnImpl = routeLookup({ 'whisper-cli': 'found' })
    const d = await diagnoseAudioCli({ spawnImpl })
    expect(d.findings).toHaveLength(1)
    expect(d.findings[0].checkId).toBe('audio-cli/config-value-unused')
    expect(d.findings[0].severity).toBe('warning')
    expect(d.findings[0].category).toBe('recommended')
    expect(d.findings[0].path).toBe('nova.audio.cli.language')
  })

  it('prompt 已配置但 args 未引用 {{Prompt}} → warning finding 点名 prompt', async () => {
    store.data.set('nova.audio.cli.command', 'whisper-cli')
    store.data.set('nova.audio.cli.args', foundArgs)
    store.data.set('nova.audio.cli.prompt', 'hello world')
    const spawnImpl = routeLookup({ 'whisper-cli': 'found' })
    const d = await diagnoseAudioCli({ spawnImpl })
    expect(d.findings).toHaveLength(1)
    expect(d.findings[0].checkId).toBe('audio-cli/config-value-unused')
    expect(d.findings[0].path).toBe('nova.audio.cli.prompt')
  })

  it('language 与 prompt 均未引用 → 双变体 finding(language 先)', async () => {
    store.data.set('nova.audio.cli.command', 'whisper-cli')
    store.data.set('nova.audio.cli.args', foundArgs)
    store.data.set('nova.audio.cli.language', 'zh')
    store.data.set('nova.audio.cli.prompt', 'hello world')
    const spawnImpl = routeLookup({ 'whisper-cli': 'found' })
    const d = await diagnoseAudioCli({ spawnImpl })
    expect(d.findings).toHaveLength(2)
    expect(d.findings[0].checkId).toBe('audio-cli/config-value-unused')
    expect(d.findings[0].path).toBe('nova.audio.cli.language')
    expect(d.findings[1].checkId).toBe('audio-cli/config-value-unused')
    expect(d.findings[1].path).toBe('nova.audio.cli.prompt')
  })

  it('language/prompt 已配置且被引用 → 无 config-value-unused(健康镜像)', async () => {
    store.data.set('nova.audio.cli.command', 'whisper-cli')
    store.data.set('nova.audio.cli.args', JSON.stringify(['-m', 'model.bin', '-l', '{{Language}}', '--prompt', '{{Prompt}}']))
    store.data.set('nova.audio.cli.language', 'zh')
    store.data.set('nova.audio.cli.prompt', 'hello world')
    const spawnImpl = routeLookup({ 'whisper-cli': 'found' })
    const d = await diagnoseAudioCli({ spawnImpl })
    expect(d.findings).toHaveLength(0)
  })
})

describe('[inc-367] args 空元素检查面', () => {
  it('args 含空串元素 → args-empty-element finding(warning + recommended + 计数)', async () => {
    store.data.set('nova.audio.cli.command', 'whisper-cli')
    store.data.set('nova.audio.cli.args', JSON.stringify(['-m', '', 'model.bin']))
    const spawnImpl = routeLookup({ 'whisper-cli': 'found' })
    const d = await diagnoseAudioCli({ spawnImpl })
    expect(d.configured).toBe(true)
    expect(d.findings).toHaveLength(1)
    expect(d.findings[0].checkId).toBe('audio-cli/args-empty-element')
    expect(d.findings[0].severity).toBe('warning')
    expect(d.findings[0].category).toBe('recommended')
    expect(d.findings[0].path).toBe('nova.audio.cli.args')
    expect(d.findings[0].message).toContain('1 empty or whitespace-only element(s)')
  })

  it('纯空白元素亦计数 → message 计数 2', async () => {
    store.data.set('nova.audio.cli.command', 'whisper-cli')
    store.data.set('nova.audio.cli.args', JSON.stringify(['  ', '   ', '-l', 'zh']))
    const spawnImpl = routeLookup({ 'whisper-cli': 'found' })
    const d = await diagnoseAudioCli({ spawnImpl })
    expect(d.findings).toHaveLength(1)
    expect(d.findings[0].checkId).toBe('audio-cli/args-empty-element')
    expect(d.findings[0].message).toContain('2 empty or whitespace-only element(s)')
  })

  it('合法 args 无空元素 → 无 finding(健康镜像)', async () => {
    store.data.set('nova.audio.cli.command', 'whisper-cli')
    store.data.set('nova.audio.cli.args', JSON.stringify(['-m', 'model.bin', '-l', 'zh']))
    const spawnImpl = routeLookup({ 'whisper-cli': 'found' })
    const d = await diagnoseAudioCli({ spawnImpl })
    expect(d.findings).toHaveLength(0)
  })
})

describe('[inc-368] docsUrl 字段面: checkId → 调研报告映射', () => {
  it('args-empty-element finding 携 docsUrl 指向对应调研报告', async () => {
    store.data.set('nova.audio.cli.command', 'whisper-cli')
    store.data.set('nova.audio.cli.args', JSON.stringify(['-m', '', 'model.bin']))
    const spawnImpl = routeLookup({ 'whisper-cli': 'found' })
    const d = await diagnoseAudioCli({ spawnImpl })
    expect(d.findings).toHaveLength(1)
    expect(d.findings[0].checkId).toBe('audio-cli/args-empty-element')
    expect(d.findings[0].docsUrl).toBe('https://github.com/chichengzibu/newworld/blob/master/docs/release/research-args-empty-element-check-2026-12-14.md')
  })

  it('placeholder-unset finding 携 docsUrl(language 变体)', async () => {
    store.data.set('nova.audio.cli.command', 'whisper-cli')
    store.data.set('nova.audio.cli.args', JSON.stringify(['-m', 'model.bin', '-l', '{{Language}}']))
    const spawnImpl = routeLookup({ 'whisper-cli': 'found' })
    const d = await diagnoseAudioCli({ spawnImpl })
    const unset = d.findings.find((x) => x.checkId === 'audio-cli/placeholder-unset')
    expect(unset).toBeDefined()
    expect(unset?.docsUrl).toBe('https://github.com/chichengzibu/newworld/blob/master/docs/release/research-audio-cli-language-prompt-placeholders-2026-12-14.md')
  })
})