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
  buildCliInvocation,
  stagingExtension,
  transcribeWithCli,
} from '../../electron/llm/AudioCliTranscription'
import type { AudioCliEntry, CliSpawnResult } from '../../electron/llm/AudioCliTranscription'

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
  it('三面占位符字面替换(单参数多次出现全替换)', () => {
    const staging = { outputDir: '/stage/dir', outputBase: 'audio-0', audioPath: '/stage/dir/audio-0.opus' }
    const entry: AudioCliEntry = {
      command: 'x',
      args: ['-f', '{{AudioPath}}', '--out', '{{OutputDir}}/{{OutputBase}}.txt', '{{OutputBase}}'],
    }
    expect(buildCliInvocation(entry, staging)).toEqual([
      '-f', '/stage/dir/audio-0.opus',
      '--out', '/stage/dir/audio-0.txt',
      'audio-0',
    ])
  })

  it('未知 token 原样保留(不猜测不置空)', () => {
    const staging = { outputDir: '/stage/dir', outputBase: 'audio-0', audioPath: '/stage/dir/audio-0.opus' }
    const entry: AudioCliEntry = { command: 'x', args: ['{{Language}}', '{{Unknown}}', '-f', '{{AudioPath}}'] }
    const out = buildCliInvocation(entry, staging)
    expect(out[0]).toBe('{{Language}}')
    expect(out[1]).toBe('{{Unknown}}')
    expect(out[3]).toBe('/stage/dir/audio-0.opus')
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

  it('spawn 失败: ENOENT 如实报告', async () => {
    const spawnImpl = vi.fn(async () => okSpawn({ exitCode: -1, spawnError: 'spawn whisper-cli ENOENT' }))
    const res = await transcribeWithCli(
      fixtureEntry,
      { bytes: Buffer.alloc(64, 65), fileName: 'a.opus' },
      { stagingRoot: root, spawnImpl },
    )
    expect(res.ok).toBe(false)
    expect(res.error).toContain('cli spawn failed')
    expect(res.error).toContain('ENOENT')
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