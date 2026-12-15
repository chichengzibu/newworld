/**
 * New World - AudioCliTranscription 单测(inc-344 本地 CLI 转写回退面)
 *
 * 执行器全缝面: 超时常量 / 占位符三面字面替换(多次出现/未知 token/无占位符) /
 * 暂存扩展名 / 主流程九分支(输出文件优先+暂存清理 / 暂存字节与扩展名保留 /
 * stdout 回退 trim / 非零退出点名 / spawn 失败 ENOENT / 超时点名 / 空结果 /
 * 空字节守卫 / entry 无效守卫)。真 fs 暂存(mkdtemp tmpdir)+ fake spawnImpl 缝。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import * as os from 'node:os'
import * as nodePath from 'node:path'
import {
  AUDIO_CLI_TIMEOUT_MS,
  AUDIO_TRANSCRIPTION_MAX_DURATION_SECONDS,
  buildCliInvocation,
  buildNormalizeArgs,
  buildSegmentArgs,
  buildSilenceDetectArgs,
  buildSliceArgs,
  stagingExtension,
  transcribeWithCli,
  parseSubtitleTimecodeToSeconds,
  secondsToSubtitleTimecode,
  shiftSubtitleContent,
  stitchSubtitleSegments,
  subtitleContentToPlainText,
  computeCumulativeSegmentOffsets,
  probeSegmentDurationSeconds,
} from '../../electron/llm/AudioCliTranscription'
import type { AudioCliEntry, AudioCliStaging, CliSpawnResult } from '../../electron/llm/AudioCliTranscription'

const fixtureEntry: AudioCliEntry = {
  command: 'whisper-cli',
  args: ['-m', 'models/ggml-base.bin', '-f', '{{AudioPath}}', '-otxt', '-of', '{{OutputBase}}'],
}

const okSpawn = (patch: Partial<CliSpawnResult> = {}): CliSpawnResult => ({
  exitCode: 0,
  stdout: '',
  stderr: '',
  timedOut: false,
  ...patch,
})

describe('AUDIO_CLI_TIMEOUT_MS', () => {
  it('默认超时 60 秒', () => {
    expect(AUDIO_CLI_TIMEOUT_MS).toBe(60_000)
  })
})

describe('buildCliInvocation', () => {
  it('三面占位符字面替换(单参数多次出现全替换; inc-397 裸 {{OutputBase}} → 绝对暂存路径)', () => {
    const staging = { outputDir: '/stage/dir', outputBase: 'audio-0', audioPath: '/stage/dir/audio-0.opus' }
    const entry: AudioCliEntry = {
      command: 'x',
      args: ['-f', '{{AudioPath}}', '--out', '{{OutputDir}}/{{OutputBase}}.txt', '{{OutputBase}}'],
    }
    expect(buildCliInvocation(entry, staging)).toEqual([
      '-f', '/stage/dir/audio-0.opus',
      '--out', '/stage/dir/audio-0.txt',
      // [inc-397] 裸参数绝对化(组合模板保持基名替换, 上行不变) —— 输出文件读取纪律真实生效
      nodePath.join('/stage/dir', 'audio-0'),
    ])
  })

  it('未知 token 原样保留(不猜测不置空)', () => {
    const staging = { outputDir: '/stage/dir', outputBase: 'audio-0', audioPath: '/stage/dir/audio-0.opus' }
    const entry: AudioCliEntry = { command: 'x', args: ['{{Unknown}}', '-f', '{{AudioPath}}'] }
    const out = buildCliInvocation(entry, staging)
    expect(out[0]).toBe('{{Unknown}}')
    expect(out[1]).toBe('-f')
    expect(out[2]).toBe('/stage/dir/audio-0.opus')
  })

  it('{{Language}}/{{Prompt}} 已配置 → 字面替换(inc-350)', () => {
    const staging = { outputDir: '/stage/dir', outputBase: 'audio-0', audioPath: '/stage/dir/audio-0.opus' }
    const entry: AudioCliEntry = { command: 'x', args: ['-l', '{{Language}}', '--prompt', '{{Prompt}}', '-f', '{{AudioPath}}'], language: 'zh', prompt: 'meeting notes' }
    expect(buildCliInvocation(entry, staging)).toEqual(['-l', 'zh', '--prompt', 'meeting notes', '-f', '/stage/dir/audio-0.opus'])
  })

  it('{{Language}}/{{Prompt}} 未配置 → 丢弃含占位符的整参数(openclaw languageArgs omit 纪律)', () => {
    const staging = { outputDir: '/stage/dir', outputBase: 'audio-0', audioPath: '/stage/dir/audio-0.opus' }
    const entry: AudioCliEntry = { command: 'x', args: ['-l', '{{Language}}', '-f', '{{AudioPath}}'] }
    expect(buildCliInvocation(entry, staging)).toEqual(['-f', '/stage/dir/audio-0.opus'])
  })

  it('单参数同含 {{Language}}(已配置) 与 {{Prompt}}(未配置) → 整参数丢弃', () => {
    const staging = { outputDir: '/stage/dir', outputBase: 'audio-0', audioPath: '/stage/dir/audio-0.opus' }
    const entry: AudioCliEntry = { command: 'x', args: ['-lwpt', '{{Language}} {{Prompt}}', '-f', '{{AudioPath}}'], language: 'zh' }
    expect(buildCliInvocation(entry, staging)).toEqual(['-f', '/stage/dir/audio-0.opus'])
  })

  it('无占位符参数直传', () => {
    const staging = { outputDir: '/stage/dir', outputBase: 'audio-0', audioPath: '/stage/dir/audio-0.opus' }
    const entry: AudioCliEntry = { command: 'x', args: ['-np', '-m', 'model.bin'] }
    expect(buildCliInvocation(entry, staging)).toEqual(['-np', '-m', 'model.bin'])
  })
})

describe('stagingExtension', () => {
  it('取原扩展名小写, 无扩展名回落 .bin', () => {
    expect(stagingExtension('voice note.OPUS')).toBe('.opus')
    expect(stagingExtension('noext')).toBe('.bin')
  })
})

describe('transcribeWithCli', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc344-cli-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('输出文件优先: CLI 写 OutputBase.txt → 内容取自文件, 暂存清理, 无警告', async () => {
    const warn = vi.fn()
    const spawnImpl = vi.fn(async (_cmd: string, args: string[]) => {
      const audioPath = args[3]
      await writeFile(nodePath.join(nodePath.dirname(audioPath), 'audio-0.txt'), '文件转写结果\n')
      return okSpawn({ stdout: 'stdout 不应出现' })
    })
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl, onWarning: warn },
    )
    expect(res.ok).toBe(true)
    expect(res.content).toBe('文件转写结果')
    expect(spawnImpl).toHaveBeenCalledTimes(1)
    expect(await readdir(root)).toEqual([])
    expect(warn).not.toHaveBeenCalled()
  })

  it('暂存字节与原扩展名保留(audio-0.opus, 字节一致)', async () => {
    let seenPath = ''
    let seenBytes: Buffer | null = null
    const spawnImpl = vi.fn(async (_cmd: string, args: string[]) => {
      seenPath = args[3]
      seenBytes = await readFile(seenPath)
      await writeFile(nodePath.join(nodePath.dirname(seenPath), 'audio-0.txt'), 'ok')
      return okSpawn()
    })
    const bytes = Buffer.alloc(2048, 65)
    await transcribeWithCli(
      fixtureEntry,
      { bytes, fileName: 'voice note.opus' },
      { stagingRoot: root, spawnImpl },
    )
    expect(nodePath.extname(seenPath)).toBe('.opus')
    expect(seenBytes?.equals(bytes)).toBe(true)
  })

  it('stdout 回退并 trim', async () => {
    const spawnImpl = vi.fn(async () => okSpawn({ stdout: '  标准输出转写  \n' }))
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(64, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl },
    )
    expect(res.ok).toBe(true)
    expect(res.content).toBe('标准输出转写')
  })

  it('非零退出: 错误点名退出码与 stderr 详情', async () => {
    const spawnImpl = vi.fn(async () => okSpawn({ exitCode: 2, stderr: 'failed to load model\n' }))
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(64, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl },
    )
    expect(res.ok).toBe(false)
    expect(res.error).toContain('exited with code 2')
    expect(res.error).toContain('failed to load model')
    expect(await readdir(root)).toEqual([])
  })

  it('spawn 失败: ENOENT 且复核不可用: 升级 doctor 级消息', async () => {
    const spawnImpl = vi.fn(async () => okSpawn({ exitCode: -1, spawnError: 'spawn whisper-cli ENOENT' }))
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(64, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl },
    )
    expect(res.ok).toBe(false)
    expect(res.error).toContain('cli command not found: whisper-cli')
    expect(res.error).toContain('nova.audio.cli.command')
    expect(await readdir(root)).toEqual([])
  })

  it('超时: 错误点名超时毫秒数', async () => {
    const spawnImpl = vi.fn(async () => okSpawn({ exitCode: -1, timedOut: true }))
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(64, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl, timeoutMs: 1234 },
    )
    expect(res.ok).toBe(false)
    expect(res.error).toBe('cli transcription timed out after 1234ms')
  })

  it('空结果: 文件与 stdout 均无内容如实报告', async () => {
    const spawnImpl = vi.fn(async () => okSpawn({ stdout: '   \n ' }))
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(64, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl },
    )
    expect(res.ok).toBe(false)
    expect(res.error).toBe('cli transcription produced no text')
  })

  it('空字节: 守卫拒绝, spawn 不调用, 暂存不残留', async () => {
    const spawnImpl = vi.fn(async () => okSpawn())
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(0), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl },
    )
    expect(res.ok).toBe(false)
    expect(res.error).toBe('audio bytes missing')
    expect(spawnImpl).not.toHaveBeenCalled()
    expect(await readdir(root)).toEqual([])
  })

  it('entry 无效: 空 command / 空 args / null 各自如实报告, spawn 不调用', async () => {
    const spawnImpl = vi.fn(async () => okSpawn())
    const bytes = Buffer.alloc(64, 65)
    const r1 = await transcribeWithCli(
      { command: '  ', args: ['-m'] },
      { bytes, fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl },
    )
    expect(r1.ok).toBe(false)
    expect(r1.error).toBe('cli entry invalid (command missing)')
    const r2 = await transcribeWithCli(
      { command: 'whisper-cli', args: [] },
      { bytes, fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl },
    )
    expect(r2.ok).toBe(false)
    expect(r2.error).toBe('cli entry invalid (args missing)')
    const r3 = await transcribeWithCli(null, { bytes, fileName: 'a.opus' }, { stagingRoot: root, spawnImpl })
    expect(r3.ok).toBe(false)
    expect(r3.error).toBe('cli entry invalid (command missing)')
    expect(spawnImpl).not.toHaveBeenCalled()
  })
})

describe('[inc-345] wavRequired 预归一面', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc345-cli-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('buildNormalizeArgs 参数逐项等价(whisper.cpp 官方配方)', () => {
    expect(buildNormalizeArgs('/stage/a.opus', '/stage/audio-0.wav')).toEqual([
      '-hide_banner', '-loglevel', 'error', '-y', '-i', '/stage/a.opus',
      '-vn', '-sn', '-dn', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', '-f', 'wav', '/stage/audio-0.wav',
    ])
  })

  it('wavRequired on: ffmpeg 归一先行, CLI 收到归一产物后成功', async () => {
    const cmds: string[] = []
    const spawnImpl = vi.fn(async (cmd: string, args: string[]) => {
      cmds.push(cmd)
      if (cmd === 'ffmpeg') {
        await writeFile(args[args.length - 1], Buffer.alloc(128, 0))
        return okSpawn()
      }
      return okSpawn({ stdout: '归一转写结果' })
    })
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl, wavRequired: true },
    )
    expect(res.ok).toBe(true)
    expect(res.content).toBe('归一转写结果')
    expect(cmds).toEqual(['ffmpeg', 'whisper-cli'])
    expect(await readdir(root)).toEqual([])
  })

  it('wavRequired on: CLI 占位符收到归一产物路径(audio-0.wav)', async () => {
    let cliAudioPath = ''
    const spawnImpl = vi.fn(async (cmd: string, args: string[]) => {
      if (cmd === 'ffmpeg') {
        await writeFile(args[args.length - 1], Buffer.alloc(128, 0))
        return okSpawn()
      }
      cliAudioPath = args[3]
      return okSpawn({ stdout: 'ok' })
    })
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl, wavRequired: true },
    )
    expect(res.ok).toBe(true)
    expect(nodePath.basename(cliAudioPath)).toBe('audio-0.wav')
  })

  it('wavRequired on + ffmpeg 非零退出: CLI 不调用, 诚实点名', async () => {
    const spawnImpl = vi.fn(async (cmd: string) => {
      if (cmd === 'ffmpeg') return okSpawn({ exitCode: 1, stderr: 'unknown decoder' })
      return okSpawn({ stdout: '不应到达' })
    })
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl, wavRequired: true },
    )
    expect(res.ok).toBe(false)
    expect(res.error).toContain('audio normalize exited with code 1')
    expect(res.error).toContain('unknown decoder')
    expect(await readdir(root)).toEqual([])
  })

  it('wavRequired on + ffmpeg 缺位(ENOENT): 诚实点名不静默回退', async () => {
    const spawnImpl = vi.fn(async () => okSpawn({ exitCode: -1, spawnError: 'spawn ffmpeg ENOENT' }))
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl, wavRequired: true },
    )
    expect(res.ok).toBe(false)
    expect(res.error).toContain('audio normalize spawn failed')
    expect(res.error).toContain('ENOENT')
  })

  it('wavRequired off: ffmpeg 不调用, CLI 收到原样暂存文件(inc-344 行为保留)', async () => {
    const cmds: string[] = []
    let cliAudioPath = ''
    const spawnImpl = vi.fn(async (cmd: string, args: string[]) => {
      cmds.push(cmd)
      cliAudioPath = args[3]
      return okSpawn({ stdout: '原样直传' })
    })
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl },
    )
    expect(res.ok).toBe(true)
    expect(res.content).toBe('原样直传')
    expect(cmds).toEqual(['whisper-cli'])
    expect(nodePath.extname(cliAudioPath)).toBe('.opus')
  })
})

describe('[inc-345] 时长上限面', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc345-cap-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('AUDIO_TRANSCRIPTION_MAX_DURATION_SECONDS 为 20 分钟(openclaw 等价)', () => {
    expect(AUDIO_TRANSCRIPTION_MAX_DURATION_SECONDS).toBe(20 * 60)
  })

  it('超上限: 探测超限 → 诚实拒绝不截断, CLI 不调用, 暂存清理', async () => {
    const probe = vi.fn(async () => 1500_000)
    const spawnImpl = vi.fn(async () => okSpawn({ stdout: '不应到达' }))
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl, probeImpl: probe, maxDurationSeconds: AUDIO_TRANSCRIPTION_MAX_DURATION_SECONDS },
    )
    expect(res.ok).toBe(false)
    expect(res.error).toBe('audio duration 1500s exceeds transcription cap 1200s')
    expect(spawnImpl).not.toHaveBeenCalled()
    expect(await readdir(root)).toEqual([])
  })

  it('上限内: 正常转写', async () => {
    const probe = vi.fn(async () => 60_000)
    const spawnImpl = vi.fn(async () => okSpawn({ stdout: 'ok' }))
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl, probeImpl: probe, maxDurationSeconds: AUDIO_TRANSCRIPTION_MAX_DURATION_SECONDS },
    )
    expect(res.ok).toBe(true)
    expect(probe).toHaveBeenCalledTimes(1)
  })

  it('探测失败/未知(undefined): 诚实继续, CLI 调用', async () => {
    const probe = vi.fn(async () => undefined)
    const spawnImpl = vi.fn(async () => okSpawn({ stdout: 'ok' }))
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl, probeImpl: probe, maxDurationSeconds: AUDIO_TRANSCRIPTION_MAX_DURATION_SECONDS },
    )
    expect(res.ok).toBe(true)
    expect(spawnImpl).toHaveBeenCalledTimes(1)
  })

  it('maxDurationSeconds 未设: 探测不调用(inc-344 行为保留)', async () => {
    const probe = vi.fn(async () => 999_999)
    const spawnImpl = vi.fn(async () => okSpawn({ stdout: 'ok' }))
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl, probeImpl: probe },
    )
    expect(res.ok).toBe(true)
    expect(probe).not.toHaveBeenCalled()
  })

  it('探测收到暂存原始音频路径', async () => {
    let probedPath = ''
    const probe = vi.fn(async (filePath: string) => {
      probedPath = filePath
      return undefined
    })
    const spawnImpl = vi.fn(async () => okSpawn({ stdout: 'ok' }))
    await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl, probeImpl: probe, maxDurationSeconds: 1200 },
    )
    expect(nodePath.extname(probedPath)).toBe('.opus')
  })
})

describe('[inc-346] ~ 展开与 doctor 级 ENOENT 面', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc346-cli-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const bytes = () => Buffer.alloc(2048, 65)
  const lookupMissing = { exitCode: 1, stdout: '', stderr: '', timedOut: false }
  const lookupFound = (name: string) => ({ exitCode: 0, stdout: 'C:/tools/' + name + '.exe\n', stderr: '', timedOut: false })

  it('~ 展开: spawn 收到展开后命令(openclaw 纪律)', async () => {
    let seenCmd = ''
    const spawnImpl = vi.fn(async (cmd: string) => {
      seenCmd = cmd
      return okSpawn({ stdout: 'ok' })
    })
    const res = await transcribeWithCli(
      { command: '~/bin/whisper-cli', args: ['-f', '{{AudioPath}}'] },
      { bytes: bytes(), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl },
    )
    expect(res.ok).toBe(true)
    expect(seenCmd).toBe(os.homedir() + '/bin/whisper-cli')
  })

  it('ENOENT 且确实缺位: doctor 消息点名精确配置路径', async () => {
    const spawnImpl = vi.fn(async (cmd: string) => {
      if (cmd === 'where' || cmd === 'which') return lookupMissing
      return { exitCode: -1, stdout: '', stderr: '', timedOut: false, spawnError: 'spawn whisper-xyz ENOENT' }
    })
    const res = await transcribeWithCli(
      { command: 'whisper-xyz', args: ['-f', '{{AudioPath}}'] },
      { bytes: bytes(), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl },
    )
    expect(res.ok).toBe(false)
    expect(res.error).toContain('cli command not found: whisper-xyz')
    expect(res.error).toContain('nova.audio.cli.command')
    expect(res.error).not.toContain('detected:')
    expect(await readdir(root)).toEqual([])
  })

  it('ENOENT 且候选检出: 消息附检测候选报告(不发明命令)', async () => {
    const spawnImpl = vi.fn(async (cmd: string, args: string[]) => {
      if (cmd === 'where' || cmd === 'which') {
        if (args[0] === 'whisper-cli') return lookupFound('whisper-cli')
        return lookupMissing
      }
      return { exitCode: -1, stdout: '', stderr: '', timedOut: false, spawnError: 'spawn whisper-xyz ENOENT' }
    })
    const res = await transcribeWithCli(
      { command: 'whisper-xyz', args: ['-f', '{{AudioPath}}'] },
      { bytes: bytes(), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl },
    )
    expect(res.ok).toBe(false)
    expect(res.error).toContain('cli command not found: whisper-xyz')
    expect(res.error).toContain('detected: whisper-cli@C:/tools/whisper-cli.exe')
  })

  it('ENOENT 但复核在位(race): 保留原 spawnError 形态', async () => {
    const spawnImpl = vi.fn(async (cmd: string) => {
      if (cmd === 'where' || cmd === 'which') return lookupFound('whisper-cli')
      return { exitCode: -1, stdout: '', stderr: '', timedOut: false, spawnError: 'spawn whisper-cli ENOENT' }
    })
    const res = await transcribeWithCli(
      { command: 'whisper-cli', args: ['-f', '{{AudioPath}}'] },
      { bytes: bytes(), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl },
    )
    expect(res.ok).toBe(false)
    expect(res.error).toBe('cli spawn failed: spawn whisper-cli ENOENT')
  })

  it('非 ENOENT spawnError: 形态不变且不复核', async () => {
    let lookupCalls = 0
    const spawnImpl = vi.fn(async (cmd: string) => {
      if (cmd === 'where' || cmd === 'which') {
        lookupCalls++
        return lookupMissing
      }
      return { exitCode: -1, stdout: '', stderr: '', timedOut: false, spawnError: 'EACCES' }
    })
    const res = await transcribeWithCli(
      { command: 'whisper-cli', args: ['-f', '{{AudioPath}}'] },
      { bytes: bytes(), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl },
    )
    expect(res.ok).toBe(false)
    expect(res.error).toBe('cli spawn failed: EACCES')
    expect(lookupCalls).toBe(0)
  })
})

describe('[inc-393] buildSegmentArgs 分段参数', () => {
  it('wav → pcm_s16le + segment + segment_time + segment-%03d.wav', () => {
    const args = buildSegmentArgs('in.mp3', nodePath.join(os.tmpdir(), 'out'), 300, 'wav')
    expect(args).toContain('pcm_s16le')
    expect(args).toContain('-segment_time')
    expect(args).toContain('300')
    expect(args[args.length - 1].endsWith('segment-%03d.wav')).toBe(true)
  })

  it('mp3 → libmp3lame 64k + segment-%03d.mp3', () => {
    const args = buildSegmentArgs('in.mp3', nodePath.join(os.tmpdir(), 'out'), 300, 'mp3')
    expect(args).toContain('libmp3lame')
    expect(args).toContain('64k')
    expect(args[args.length - 1].endsWith('segment-%03d.mp3')).toBe(true)
  })
})

describe('[inc-393] ContextPrompt 占位符成对丢弃', () => {
  const baseEntry: AudioCliEntry = {
    command: 'whisper-cli',
    args: ['-m', 'model.bin', '-p', '{{ContextPrompt}}', '-f', '{{AudioPath}}'],
  }
  const staging: AudioCliStaging = { outputDir: '/x', outputBase: 'audio-0', audioPath: '/x/a.opus' }

  it('contextPrompt 已配置 → 字面替换', () => {
    const args = buildCliInvocation(baseEntry, { ...staging, contextPrompt: 'prev tail' })
    expect(args).toContain('prev tail')
    expect(args).toContain('-p')
    expect(args.join(' ').includes('{{ContextPrompt}}')).toBe(false)
  })

  it('contextPrompt 缺省 → 整参数连同前导 -p flag 成对丢弃', () => {
    const args = buildCliInvocation(baseEntry, staging)
    expect(args.includes('-p')).toBe(false)
    expect(args.join(' ').includes('{{ContextPrompt}}')).toBe(false)
    expect(args).toContain('/x/a.opus')
  })
})

describe('[inc-393] CLI 分块转写面', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc393-chunk-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const makeChunkedSpawn = (cfg: { segCount: number; segTexts: string[]; failAt?: number }) => {
    const cliCalls: string[][] = []
    const impl = async (command: string, args: string[], _o: { timeoutMs: number }): Promise<CliSpawnResult> => {
      if (command === 'ffprobe') {
        // [inc-399] 实测长度探测显式路由: 失败探测 → 名义偏移回退(inc-393 行为保留, 零回归)
        return okSpawn({ exitCode: 1, stderr: 'probe failed' })
      }
      if (command === 'ffmpeg') {
        const pattern = args[args.length - 1]
        const dir = pattern.slice(0, pattern.lastIndexOf(nodePath.sep))
        const ext = pattern.endsWith('.wav') ? 'wav' : 'mp3'
        for (let i = 0; i < cfg.segCount; i += 1) {
          await writeFile(nodePath.join(dir, 'segment-' + String(i).padStart(3, '0') + '.' + ext), new Uint8Array([1, 2]))
        }
        return okSpawn()
      }
      cliCalls.push(args)
      const idx = cliCalls.length - 1
      if (cfg.failAt !== undefined && idx === cfg.failAt) {
        return okSpawn({ exitCode: 1, stderr: 'seg fail' })
      }
      return okSpawn({ stdout: cfg.segTexts[idx] ?? '' })
    }
    return { impl, cliCalls }
  }

  it('超限 + chunkedUpload → 分段 → 逐段 CLI → 空格拼接', async () => {
    const probe = vi.fn(async () => 1500_000)
    const { impl } = makeChunkedSpawn({ segCount: 2, segTexts: ['hello', 'world'] })
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl: impl, probeImpl: probe, maxDurationSeconds: 1200, chunkedUpload: true },
    )
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.content).toBe('hello world')
  })

  it('段 2 经 {{ContextPrompt}} 携带段 1 文本尾部(段间条件化)', async () => {
    const probe = vi.fn(async () => 1500_000)
    const carryEntry: AudioCliEntry = {
      command: 'whisper-cli',
      args: ['-p', '{{ContextPrompt}}', '-f', '{{AudioPath}}', '-of', '{{OutputBase}}'],
    }
    const { impl, cliCalls } = makeChunkedSpawn({ segCount: 2, segTexts: ['alpha', 'beta'] })
    const res = await transcribeWithCli(
      carryEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl: impl, probeImpl: probe, maxDurationSeconds: 1200, chunkedUpload: true },
    )
    expect(res.ok).toBe(true)
    expect(cliCalls[0].includes('-p')).toBe(false)
    expect(cliCalls[1].includes('-p')).toBe(true)
    expect(cliCalls[1].includes('alpha')).toBe(true)
  })

  it('中段失败 → ok:false + partialContent 披露(inc-388 对等)', async () => {
    const probe = vi.fn(async () => 3000_000)
    const { impl } = makeChunkedSpawn({ segCount: 3, segTexts: ['a', 'b', 'c'], failAt: 1 })
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl: impl, probeImpl: probe, maxDurationSeconds: 1200, chunkedUpload: true },
    )
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.error).toContain('chunk 2/3')
      expect(res.partialContent).toBe('a')
    }
  })

  it('段数超帽 → ffmpeg 前拒绝(防御性帽)', async () => {
    const probe = vi.fn(async () => 37200_000)
    const spawnImpl = vi.fn(async () => okSpawn())
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl, probeImpl: probe, maxDurationSeconds: 1200, chunkedUpload: true },
    )
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toContain('exceeds chunk cap 30')
    expect(spawnImpl).not.toHaveBeenCalled()
  })

  it('全段空 → produced no text 拒绝', async () => {
    const probe = vi.fn(async () => 1500_000)
    const { impl } = makeChunkedSpawn({ segCount: 2, segTexts: ['', ''] })
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl: impl, probeImpl: probe, maxDurationSeconds: 1200, chunkedUpload: true },
    )
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toBe('cli transcription produced no text')
  })
})

describe('[inc-394] buildSilenceDetectArgs / buildSliceArgs 分段参数', () => {
  it('buildSilenceDetectArgs: silencedetect 探测参数(FfmpegMedia.detectAudioSilences 交叉等价)', () => {
    const args = buildSilenceDetectArgs('in.mp3', -35, 0.3)
    expect(args).toEqual([
      '-hide_banner',
      '-loglevel',
      'info',
      '-i',
      'in.mp3',
      '-vn',
      '-af',
      'silencedetect=noise=-35dB:d=0.3',
      '-f',
      'null',
      '-',
    ])
  })

  it('buildSliceArgs wav: -ss 输入侧 + -t 时长 + pcm_s16le + 16kHz 单声道', () => {
    const out = nodePath.join(os.tmpdir(), 'segment-000.wav')
    const args = buildSliceArgs('in.mp3', out, 12.5, 100, 'wav')
    expect(args).toEqual([
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-ss',
      '12.5',
      '-i',
      'in.mp3',
      '-vn',
      '-sn',
      '-dn',
      '-ar',
      '16000',
      '-ac',
      '1',
      '-c:a',
      'pcm_s16le',
      '-t',
      '100',
      out,
    ])
  })

  it('buildSliceArgs mp3: libmp3lame 64k', () => {
    const args = buildSliceArgs('in.mp3', 'segment-000.mp3', 0, 50, 'mp3')
    expect(args).toEqual([
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-ss',
      '0',
      '-i',
      'in.mp3',
      '-vn',
      '-sn',
      '-dn',
      '-ar',
      '16000',
      '-ac',
      '1',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '64k',
      '-t',
      '50',
      'segment-000.mp3',
    ])
  })
})

describe('[inc-394] CLI VAD 分段面', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc394-vad-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const makeVadSpawn = (cfg: {
    detectStderr?: string | null
    segTexts?: string[]
    failSliceAt?: number
  }) => {
    const cliCalls: string[][] = []
    const sliceArgsList: string[][] = []
    const impl = async (command: string, args: string[], _o: { timeoutMs: number }): Promise<CliSpawnResult> => {
      if (command === 'ffprobe') {
        // [inc-399] 实测长度探测显式路由: 失败探测 → 名义偏移回退(固定分段面既有行为保留)
        return okSpawn({ exitCode: 1, stderr: 'probe failed' })
      }
      if (command === 'ffmpeg') {
        if (args.includes('-af') && args.some((a) => a.includes('silencedetect'))) {
          if (cfg.detectStderr === null) return okSpawn({ exitCode: 1, stderr: 'detect boom' })
          return okSpawn({ stderr: cfg.detectStderr ?? '' })
        }
        if (args.includes('-ss')) {
          sliceArgsList.push(args)
          if (cfg.failSliceAt !== undefined && sliceArgsList.length - 1 === cfg.failSliceAt) {
            return okSpawn({ exitCode: 1, stderr: 'slice boom' })
          }
          await writeFile(args[args.length - 1], new Uint8Array([1, 2]))
          return okSpawn()
        }
        if (args.includes('-f') && args.includes('segment')) {
          const pattern = args[args.length - 1]
          const dir = pattern.slice(0, pattern.lastIndexOf(nodePath.sep))
          const ext = pattern.endsWith('.wav') ? 'wav' : 'mp3'
          const count = cfg.segTexts ? cfg.segTexts.length : 0
          for (let i = 0; i < count; i += 1) {
            await writeFile(nodePath.join(dir, 'segment-' + String(i).padStart(3, '0') + '.' + ext), new Uint8Array([1, 2]))
          }
          return okSpawn()
        }
      }
      cliCalls.push(args)
      const idx = cliCalls.length - 1
      return okSpawn({ stdout: cfg.segTexts ? (cfg.segTexts[idx] ?? '') : '' })
    }
    return { impl, cliCalls, sliceArgsList }
  }

  const SILENCE_NEAR_1105 = [
    '[silencedetect @ 0x1] silence_start: 1100',
    '[silencedetect @ 0x1] silence_end: 1110 | silence_duration: 10',
  ].join(String.fromCharCode(10))

  it('VAD 成功: 静音对齐切点(非精确目标) -> 切片 -> 逐段 CLI -> 拼接', async () => {
    const probe = vi.fn(async () => 1500_000)
    const { impl, cliCalls, sliceArgsList } = makeVadSpawn({ detectStderr: SILENCE_NEAR_1105, segTexts: ['hello', 'world'] })
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl: impl, probeImpl: probe, maxDurationSeconds: 1200, chunkedUpload: true, segmentMode: 'vad' },
    )
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.content).toBe('hello world')
    expect(cliCalls.length).toBe(2)
    expect(sliceArgsList.length).toBe(2)
    expect(sliceArgsList[0][sliceArgsList[0].indexOf('-ss') + 1]).toBe('0')
    expect(sliceArgsList[0][sliceArgsList[0].indexOf('-t') + 1]).toBe('1105')
    expect(sliceArgsList[1][sliceArgsList[1].indexOf('-ss') + 1]).toBe('1105')
    expect(sliceArgsList[1][sliceArgsList[1].indexOf('-t') + 1]).toBe('395')
  })

  it('VAD 探测失败 -> 精确切点切片(诚实降级, 仍成功)', async () => {
    const probe = vi.fn(async () => 1500_000)
    const { impl, sliceArgsList } = makeVadSpawn({ detectStderr: null, segTexts: ['a', 'b'] })
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl: impl, probeImpl: probe, maxDurationSeconds: 1200, chunkedUpload: true, segmentMode: 'vad' },
    )
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.content).toBe('a b')
    expect(sliceArgsList.length).toBe(2)
    expect(sliceArgsList[0][sliceArgsList[0].indexOf('-t') + 1]).toBe('1200')
    expect(sliceArgsList[1][sliceArgsList[1].indexOf('-ss') + 1]).toBe('1200')
  })

  it('VAD 切片失败 -> 诚实拒绝(不 fallback)', async () => {
    const probe = vi.fn(async () => 1500_000)
    const { impl } = makeVadSpawn({ detectStderr: SILENCE_NEAR_1105, segTexts: ['a'], failSliceAt: 0 })
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl: impl, probeImpl: probe, maxDurationSeconds: 1200, chunkedUpload: true, segmentMode: 'vad' },
    )
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toContain('VAD slice')
  })

  it('segmentMode time -> 固定分段 muxer(VAD 不介入, inc-393 行为保留)', async () => {
    const probe = vi.fn(async () => 1500_000)
    const { impl, sliceArgsList } = makeVadSpawn({ segTexts: ['x', 'y'] })
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl: impl, probeImpl: probe, maxDurationSeconds: 1200, chunkedUpload: true, segmentMode: 'time' },
    )
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.content).toBe('x y')
    expect(sliceArgsList.length).toBe(0)
  })
})

describe('[inc-395] CLI VAD 灵敏度参数面', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc395-cli-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const makeDetectCaptureSpawn = (cfg: { detectStderr: string; segTexts: string[] }) => {
    const detectArgsList: string[][] = []
    const cliCalls: string[][] = []
    const impl = async (command: string, args: string[], _o: { timeoutMs: number }): Promise<CliSpawnResult> => {
      if (command === 'ffmpeg') {
        if (args.includes('-af') && args.some((a) => a.includes('silencedetect'))) {
          detectArgsList.push(args)
          return okSpawn({ stderr: cfg.detectStderr })
        }
        if (args.includes('-ss')) {
          await writeFile(args[args.length - 1], new Uint8Array([1, 2]))
          return okSpawn()
        }
      }
      cliCalls.push(args)
      return okSpawn({ stdout: cfg.segTexts[cliCalls.length - 1] ?? '' })
    }
    return { impl, detectArgsList }
  }

  const SILENCE_LINE = [
    '[silencedetect @ 0x1] silence_start: 1100',
    '[silencedetect @ 0x1] silence_end: 1110 | silence_duration: 10',
  ].join(String.fromCharCode(10))

  it('vadNoiseDb/vadMinSilenceSeconds → detect args noise=-50dB:d=0.5(用户可配值优先)', async () => {
    const probe = vi.fn(async () => 1500_000)
    const { impl, detectArgsList } = makeDetectCaptureSpawn({ detectStderr: SILENCE_LINE, segTexts: ['a', 'b'] })
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl: impl, probeImpl: probe, maxDurationSeconds: 1200, chunkedUpload: true, segmentMode: 'vad', vadNoiseDb: -50, vadMinSilenceSeconds: 0.5 },
    )
    expect(res.ok).toBe(true)
    expect(detectArgsList.length).toBe(1)
    const afIdx = detectArgsList[0].indexOf('-af')
    expect(detectArgsList[0][afIdx + 1]).toBe('silencedetect=noise=-50dB:d=0.5')
  })

  it('未设 → PROVIDER_VAD_* 默认常量(noise=-35dB:d=0.3, 零回归)', async () => {
    const probe = vi.fn(async () => 1500_000)
    const { impl, detectArgsList } = makeDetectCaptureSpawn({ detectStderr: SILENCE_LINE, segTexts: ['a', 'b'] })
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl: impl, probeImpl: probe, maxDurationSeconds: 1200, chunkedUpload: true, segmentMode: 'vad' },
    )
    expect(res.ok).toBe(true)
    expect(detectArgsList.length).toBe(1)
    const afIdx = detectArgsList[0].indexOf('-af')
    expect(detectArgsList[0][afIdx + 1]).toBe('silencedetect=noise=-35dB:d=0.3')
  })
})


describe('[inc-397] 字幕时间码纯函数面', () => {
  it('parseSubtitleTimecodeToSeconds: SRT/VTT 常见形态 + 非法诚实 null', () => {
    expect(parseSubtitleTimecodeToSeconds('00:00:01,500')).toBe(1.5)
    expect(parseSubtitleTimecodeToSeconds('00:01:02.250')).toBe(62.25)
    expect(parseSubtitleTimecodeToSeconds('01:02.500')).toBe(62.5)
    expect(parseSubtitleTimecodeToSeconds('00:00.500')).toBe(0.5)
    expect(parseSubtitleTimecodeToSeconds('01:23:45,678')).toBe(5025.678)
    expect(parseSubtitleTimecodeToSeconds(' 00:00:03,000 ')).toBe(3)
    expect(parseSubtitleTimecodeToSeconds('not a timecode')).toBeNull()
    expect(parseSubtitleTimecodeToSeconds('00:61:02,000')).toBeNull()
    expect(parseSubtitleTimecodeToSeconds('00:00:62,000')).toBeNull()
    expect(parseSubtitleTimecodeToSeconds('1,500')).toBeNull()
  })

  it('secondsToSubtitleTimecode: 格式化 + 分隔符 + 负/NaN 钳 0', () => {
    expect(secondsToSubtitleTimecode(1.5, ',')).toBe('00:00:01,500')
    expect(secondsToSubtitleTimecode(3661.075, '.')).toBe('01:01:01.075')
    expect(secondsToSubtitleTimecode(5025.678, ',')).toBe('01:23:45,678')
    expect(secondsToSubtitleTimecode(-5, ',')).toBe('00:00:00,000')
    expect(secondsToSubtitleTimecode(NaN, '.')).toBe('00:00:00.000')
  })

  it('shiftSubtitleContent: 偏移 + SRT cue 重编 + 非法行原样透传', () => {
    const src = ['1', '00:00:00,000 --> 00:00:02,000', 'hello', '', '2', '00:00:02,500 --> 00:00:04,000', 'world'].join('\n')
    const shifted = shiftSubtitleContent(src, 10, 'srt', 3)
    const lines = shifted.split('\n')
    expect(lines[0]).toBe('3')
    expect(lines[1]).toBe('00:00:10,000 --> 00:00:12,000')
    expect(lines[4]).toBe('4')
    expect(lines[5]).toBe('00:00:12,500 --> 00:00:14,000')
    // 非法时间码行原样透传(诚实不损坏; 全有或全无纪律: 行内任一码非法 → 整行不动)
    const bad = ['1', '00:99:99,000 --> 00:00:02,000', 'keep me'].join('\n')
    expect(shiftSubtitleContent(bad, 10, 'srt')).toContain('00:99:99,000 --> 00:00:02,000')
  })

  it('subtitleContentToPlainText: SRT/VTT → 纯文本(去时间码/cue 序号/头行)', () => {
    const srt = ['1', '00:00:00,000 --> 00:00:02,000', 'hello', '', '2', '00:00:02,000 --> 00:00:04,000', 'world'].join('\n')
    expect(subtitleContentToPlainText(srt, 'srt')).toBe('hello world')
    const vtt = ['WEBVTT', '', '00:00:00.000 --> 00:00:02.000', 'hola'].join('\n')
    expect(subtitleContentToPlainText(vtt, 'vtt')).toBe('hola')
  })

  it('stitchSubtitleSegments: 跨段连续编号 + 单调时间轴 + VTT 头去重', () => {
    const seg0 = ['1', '00:00:00,000 --> 00:00:02,000', 'hello'].join('\n')
    const seg1 = ['1', '00:00:00,000 --> 00:00:01,500', 'world'].join('\n')
    const stitched = stitchSubtitleSegments([
      { content: seg0, offsetSeconds: 0, format: 'srt' },
      { content: seg1, offsetSeconds: 1200, format: 'srt' },
    ])
    expect(stitched).toContain('1\n00:00:00,000 --> 00:00:02,000\nhello')
    expect(stitched).toContain('2\n00:20:00,000 --> 00:20:01,500\nworld')
    // VTT 目标: 顶部单一 WEBVTT 头, 后段重复头剥离
    const v0 = ['WEBVTT', '', '00:00:00.000 --> 00:00:02.000', 'hola'].join('\n')
    const v1 = ['WEBVTT', '', '00:00:00.000 --> 00:00:01.000', 'mundo'].join('\n')
    const stitchedVtt = stitchSubtitleSegments([
      { content: v0, offsetSeconds: 0, format: 'vtt' },
      { content: v1, offsetSeconds: 60, format: 'vtt' },
    ])
    expect(stitchedVtt.startsWith('WEBVTT')).toBe(true)
    expect(stitchedVtt.split('WEBVTT').length - 1).toBe(1)
    expect(stitchedVtt).toContain('00:01:00.000 --> 00:01:01.000')
    // 混合格式: 首段格式为基准(如实声明), 时间码按基准分隔符重序列化
    const mixed = stitchSubtitleSegments([
      { content: seg0, offsetSeconds: 0, format: 'srt' },
      { content: v1, offsetSeconds: 60, format: 'vtt' },
    ])
    expect(mixed).toContain('00:01:00,000 --> 00:01:01,000')
    expect(mixed).not.toContain('WEBVTT')
    expect(stitchSubtitleSegments([])).toBe('')
  })
})

describe('[inc-397] CLI 分块结构化字幕面(段间时间戳连续)', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc397-srt-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const srtEntry: AudioCliEntry = {
    command: 'whisper-cli',
    args: ['-m', 'models/ggml-base.bin', '-f', '{{AudioPath}}', '-osrt', '-of', '{{OutputDir}}/{{OutputBase}}'],
  }

  const makeSubtitleSpawn = (cfg: { segCount: number; segSrts: string[]; segTxts?: string[]; vad?: boolean; detectStderr?: string; segDurations?: Array<number | null> }) => {
    const cliCalls: string[][] = []
    const sliceArgsList: string[][] = []
    // [inc-399] 实测段长探测计数(替身按调用序消费 segDurations)
    let probeCount = 0
    const impl = async (command: string, args: string[], _o: { timeoutMs: number }): Promise<CliSpawnResult> => {
      if (command === 'ffprobe') {
        // [inc-399] 显式路由: segDurations[idx] 为数值 → stdout 时长; null/缺位 → exit 1(探测失败 → 名义回退)。
        // 不入 cliCalls —— 转写调用索引映射零污染(既有测试断言不动)。
        const d = cfg.segDurations ? cfg.segDurations[probeCount] : undefined
        probeCount += 1
        if (typeof d === 'number') return okSpawn({ stdout: String(d) })
        return okSpawn({ exitCode: 1, stderr: 'probe failed' })
      }
      if (command === 'ffmpeg') {
        if (args.includes('-af') && args.some((a) => a.includes('silencedetect'))) {
          return okSpawn({ stderr: cfg.detectStderr ?? '' })
        }
        if (args.includes('-ss')) {
          sliceArgsList.push(args)
          await writeFile(args[args.length - 1], new Uint8Array([1, 2]))
          return okSpawn()
        }
        if (args.includes('-f') && args.includes('segment')) {
          const pattern = args[args.length - 1]
          const dir = pattern.slice(0, pattern.lastIndexOf(nodePath.sep))
          const ext = pattern.endsWith('.wav') ? 'wav' : 'mp3'
          for (let i = 0; i < cfg.segCount; i += 1) {
            await writeFile(nodePath.join(dir, 'segment-' + String(i).padStart(3, '0') + '.' + ext), new Uint8Array([1, 2]))
          }
          return okSpawn()
        }
      }
      cliCalls.push(args)
      const idx = cliCalls.length - 1
      const ofIdx = args.lastIndexOf('-of')
      if (ofIdx >= 0) {
        const outBase = args[ofIdx + 1]
        const dir = outBase.slice(0, outBase.lastIndexOf(nodePath.sep))
        const base = outBase.slice(outBase.lastIndexOf(nodePath.sep) + 1)
        if (cfg.segTxts && cfg.segTxts[idx] !== undefined) {
          await writeFile(nodePath.join(dir, base + '.txt'), cfg.segTxts[idx])
        }
        if (cfg.segSrts[idx] !== undefined) {
          await writeFile(nodePath.join(dir, base + '.srt'), cfg.segSrts[idx])
        }
      }
      return okSpawn()
    }
    return { impl, cliCalls, sliceArgsList }
  }

  const SRT_0 = ['1', '00:00:00,000 --> 00:00:02,000', 'hello'].join(String.fromCharCode(10))
  const SRT_1 = ['1', '00:00:00,000 --> 00:00:01,500', 'world'].join(String.fromCharCode(10))

  it('固定分段 .srt 输出 → content 纯文本 + subtitles 名义偏移(0/1200)拼接连续', async () => {
    const probe = vi.fn(async () => 1500_000)
    const { impl } = makeSubtitleSpawn({ segCount: 2, segSrts: [SRT_0, SRT_1] })
    const res = await transcribeWithCli(
      srtEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl: impl, probeImpl: probe, maxDurationSeconds: 1200, chunkedUpload: true },
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.content).toBe('hello world')
    expect(res.subtitles).toContain('1' + String.fromCharCode(10) + '00:00:00,000 --> 00:00:02,000' + String.fromCharCode(10) + 'hello')
    expect(res.subtitles).toContain('2' + String.fromCharCode(10) + '00:20:00,000 --> 00:20:01,500' + String.fromCharCode(10) + 'world')
  })

  it('VAD 分段 .srt 输出 → subtitles 偏移取实际切点(0/1105 非名义 1200)', async () => {
    const probe = vi.fn(async () => 1500_000)
    const detectStderr = [
      '[silencedetect @ 0x1] silence_start: 1100',
      '[silencedetect @ 0x1] silence_end: 1110 | silence_duration: 10',
    ].join(String.fromCharCode(10))
    const { impl } = makeSubtitleSpawn({ segCount: 2, segSrts: [SRT_0, SRT_1], vad: true, detectStderr })
    const res = await transcribeWithCli(
      srtEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl: impl, probeImpl: probe, maxDurationSeconds: 1200, chunkedUpload: true, segmentMode: 'vad' },
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.content).toBe('hello world')
    // 1105s = 00:18:25 —— 实际切点偏移而非名义 1200(00:20:00)
    expect(res.subtitles).toContain('00:18:25,000 --> 00:18:26,500')
    expect(res.subtitles).not.toContain('00:20:00,000')
  })

  it('.txt 优先纪律: txt 与 srt 并存 → txt 胜出, subtitles 缺位(零回归)', async () => {
    const probe = vi.fn(async () => 1500_000)
    const { impl } = makeSubtitleSpawn({ segCount: 2, segSrts: [SRT_0, SRT_1], segTxts: ['txt-a', 'txt-b'] })
    const res = await transcribeWithCli(
      srtEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl: impl, probeImpl: probe, maxDurationSeconds: 1200, chunkedUpload: true },
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.content).toBe('txt-a txt-b')
    expect(res.subtitles).toBeUndefined()
  })

  it('纯 stdout 段(无输出文件) → subtitles 缺位(inc-393 行为零回归)', async () => {
    const probe = vi.fn(async () => 1500_000)
    const spawnImpl = vi.fn(async (command: string, args: string[]): Promise<CliSpawnResult> => {
      if (command === 'ffmpeg') {
        const pattern = args[args.length - 1]
        const dir = pattern.slice(0, pattern.lastIndexOf(nodePath.sep))
        for (let i = 0; i < 2; i += 1) {
          await writeFile(nodePath.join(dir, 'segment-' + String(i).padStart(3, '0') + '.mp3'), new Uint8Array([1, 2]))
        }
        return okSpawn()
      }
      return okSpawn({ stdout: 'plain' })
    })
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl, probeImpl: probe, maxDurationSeconds: 1200, chunkedUpload: true },
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.content).toBe('plain plain')
    expect(res.subtitles).toBeUndefined()
  })

  it('[inc-399] 固定分段实测段长 → 累积起始偏移替代名义(10.5s 非 1200s)', async () => {
    const probe = vi.fn(async () => 1500_000)
    const { impl } = makeSubtitleSpawn({ segCount: 2, segSrts: [SRT_0, SRT_1], segDurations: [10.5, 20.25] })
    const res = await transcribeWithCli(
      srtEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl: impl, probeImpl: probe, maxDurationSeconds: 1200, chunkedUpload: true },
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.content).toBe('hello world')
    // 段 2 起始 = 段 1 实测段长 10.5s → 00:00:10,500(名义 00:20:00 被替代)
    expect(res.subtitles).toContain('00:00:10,500 --> 00:00:12,000')
    expect(res.subtitles).not.toContain('00:20:00')
  })

  it('[inc-399] 任一段探测失败 → 全有或全无名义回退(混合实测/名义跳变比统一名义更坏)', async () => {
    const probe = vi.fn(async () => 1500_000)
    const { impl } = makeSubtitleSpawn({ segCount: 2, segSrts: [SRT_0, SRT_1], segDurations: [10.5, null] })
    const res = await transcribeWithCli(
      srtEntry,
      { bytes: Buffer.alloc(2048, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl: impl, probeImpl: probe, maxDurationSeconds: 1200, chunkedUpload: true },
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.content).toBe('hello world')
    expect(res.subtitles).toContain('00:20:00,000')
    expect(res.subtitles).not.toContain('00:00:10,500')
  })
})

describe('inc-399: 实测段长累积偏移纯函数面 + ffprobe 探测面', () => {
  it('computeCumulativeSegmentOffsets 累积和: [10.5, 20.25, 30] → [0, 10.5, 30.75]', () => {
    expect(computeCumulativeSegmentOffsets([10.5, 20.25, 30])).toEqual([0, 10.5, 30.75])
  })

  it('单段 → [0]; 零秒段如实接受 → [0, 0]', () => {
    expect(computeCumulativeSegmentOffsets([7.5])).toEqual([0])
    expect(computeCumulativeSegmentOffsets([0, 5])).toEqual([0, 0])
  })

  it('任一段 undefined/NaN/负值 → null(全有或全无)', () => {
    expect(computeCumulativeSegmentOffsets([1, undefined, 2])).toBeNull()
    expect(computeCumulativeSegmentOffsets([1, Number.NaN])).toBeNull()
    expect(computeCumulativeSegmentOffsets([-0.5])).toBeNull()
  })

  it('空数组 → null(无测量)', () => {
    expect(computeCumulativeSegmentOffsets([])).toBeNull()
  })

  it('probeSegmentDurationSeconds: 正常秒数/零秒接受', async () => {
    const spawn = vi.fn(async () => okSpawn({ stdout: '10.5' }))
    expect(await probeSegmentDurationSeconds(spawn, 'x.mp3')).toBe(10.5)
    const spawn0 = vi.fn(async () => okSpawn({ stdout: '0\n' }))
    expect(await probeSegmentDurationSeconds(spawn0, 'x.mp3')).toBe(0)
  })

  it('probeSegmentDurationSeconds: NaN/负值/非零退出/spawn 失败/超时/异常 → undefined', async () => {
    const nan = vi.fn(async () => okSpawn({ stdout: 'N/A' }))
    expect(await probeSegmentDurationSeconds(nan, 'x.mp3')).toBeUndefined()
    const neg = vi.fn(async () => okSpawn({ stdout: '-1' }))
    expect(await probeSegmentDurationSeconds(neg, 'x.mp3')).toBeUndefined()
    const nonzero = vi.fn(async () => okSpawn({ exitCode: 1, stderr: 'invalid data' }))
    expect(await probeSegmentDurationSeconds(nonzero, 'x.mp3')).toBeUndefined()
    const spawnErr = vi.fn(async () => okSpawn({ spawnError: 'ENOENT' }))
    expect(await probeSegmentDurationSeconds(spawnErr, 'x.mp3')).toBeUndefined()
    const timeout = vi.fn(async () => okSpawn({ timedOut: true }))
    expect(await probeSegmentDurationSeconds(timeout, 'x.mp3')).toBeUndefined()
    const boom = vi.fn(async () => { throw new Error('boom') })
    expect(await probeSegmentDurationSeconds(boom, 'x.mp3')).toBeUndefined()
  })
})
