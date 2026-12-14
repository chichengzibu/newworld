import { describe, it, expect } from 'vitest'
import {
  splitInboundVideos,
  offloadInboundVideoDescriptions,
  formatInboundVideoUnderstanding,
  videoFramePathsToDataUrls,
  extractVideoAudioCandidates,
  formatInboundVideoTranscription,
  INBOUND_VIDEO_OFFLOAD_MAX_COUNT,
  INBOUND_VIDEO_OFFLOAD_FRAMES_PER_VIDEO,
  INBOUND_VIDEO_OFFLOAD_TIMEOUT_MS,
  INBOUND_VIDEO_OFFLOAD_MAX_CHARS,
  INBOUND_VIDEO_OFFLOAD_MAX_BYTES,
} from '../../electron/channel/InboundVideoOffload'
import { mkdtemp, writeFile, rm, readdir } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'

/**
 * inc-389: 视频抽帧理解面单元测试 —— 单读单遍分拆(根守卫/常规文件/尺寸帽) +
 * 逐项理解(抽帧缝/描述缝 DI + 超时 + 诚实跳过 + 暂存清理) + 理解行 + dataUrl。
 * 预算面 openclaw video 取齐(120s / 500 字符 / 50MB; 取证 inc324 文档活体)。
 */

describe('inc-389: 视频卸载常量与纪律', () => {
  it('常量钉死(openclaw video 预算面)', () => {
    expect(INBOUND_VIDEO_OFFLOAD_MAX_COUNT).toBe(2)
    expect(INBOUND_VIDEO_OFFLOAD_FRAMES_PER_VIDEO).toBe(4)
    expect(INBOUND_VIDEO_OFFLOAD_TIMEOUT_MS).toBe(120_000)
    expect(INBOUND_VIDEO_OFFLOAD_MAX_CHARS).toBe(500)
    expect(INBOUND_VIDEO_OFFLOAD_MAX_BYTES).toBe(50 * 1024 * 1024)
  })
})

describe('inc-389: splitInboundVideos 单读单遍分拆', () => {
  it('视频事实 → 候选; 非视频/缺 path/缺文件诚实跳过', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc389-split-'))
    try {
      const file = path.join(root, 'a.mp4')
      await writeFile(file, Buffer.from('fake-video'))
      const out = await splitInboundVideos({
        media: [
          { kind: 'video', fileName: 'a.mp4', path: file },
          { kind: 'image', fileName: 'b.png', path: file },
          { kind: 'video', fileName: 'c.mp4' },
          { kind: 'video', fileName: 'd.mp4', path: path.join(root, 'missing.mp4') },
        ],
        root,
      })
      expect(out.candidates).toHaveLength(1)
      expect(out.candidates[0].videoPath).toBe(file)
      expect(typeof out.candidates[0].label).toBe('string')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('根守卫: 根外路径拒绝; root 缺位 → 空', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc389-root-'))
    const outsideDir = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc389-outside-'))
    try {
      const outside = path.join(outsideDir, 'x.mp4')
      await writeFile(outside, Buffer.from('x'))
      const out = await splitInboundVideos({ media: [{ kind: 'video', path: outside }], root })
      expect(out.candidates).toHaveLength(0)
      const out2 = await splitInboundVideos({ media: [{ kind: 'video', path: outside }] })
      expect(out2.candidates).toHaveLength(0)
    } finally {
      await rm(outsideDir, { recursive: true, force: true })
      await rm(root, { recursive: true, force: true })
    }
  })

  it('封顶 INBOUND_VIDEO_OFFLOAD_MAX_COUNT = 2', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc389-cap-'))
    try {
      const media: Array<Record<string, unknown>> = []
      for (let i = 0; i < 3; i += 1) {
        const file = path.join(root, 'v' + String(i) + '.mp4')
        await writeFile(file, Buffer.from('x'))
        media.push({ kind: 'video', fileName: 'v' + String(i) + '.mp4', path: file })
      }
      const out = await splitInboundVideos({ media, root })
      expect(out.candidates).toHaveLength(2)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('inc-389: offloadInboundVideoDescriptions 逐项理解', () => {
  const cand = (label: string, videoPath: string) => ({ label, videoPath })

  it('正常 → 每视频抽帧+描述 → 结果行; 暂存确定性清理', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc389-off-'))
    try {
      const seen: string[] = []
      const out = await offloadInboundVideoDescriptions({
        candidates: [cand('a.mp4', '/fake/a.mp4'), cand('b.mp4', '/fake/b.mp4')],
        stagingRoot: root,
        extractFrames: async (inputPath, outputDir) => {
          seen.push(inputPath)
          const p = path.join(outputDir, 'frame-000.jpg')
          await writeFile(p, Buffer.from('frame'))
          return [p]
        },
        describeFrames: async (framePaths) => 'desc of ' + String(framePaths.length),
      })
      expect(seen).toEqual(['/fake/a.mp4', '/fake/b.mp4'])
      expect(out).toEqual([
        { label: 'a.mp4', description: 'desc of 1' },
        { label: 'b.mp4', description: 'desc of 1' },
      ])
      const entries = await readdir(root)
      expect(entries).toHaveLength(0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('抽帧 throw / 描述 throw / 空描述 → 诚实跳过', async () => {
    const out = await offloadInboundVideoDescriptions({
      candidates: [
        cand('a.mp4', '/fake/a.mp4'),
        cand('b.mp4', '/fake/b.mp4'),
        cand('c.mp4', '/fake/c.mp4'),
      ],
      extractFrames: async (inputPath) => {
        if (inputPath === '/fake/a.mp4') throw new Error('ffmpeg missing')
        if (inputPath === '/fake/b.mp4') return ['/fake/frame-b.jpg']
        return ['/fake/frame-c.jpg']
      },
      describeFrames: async (framePaths) => {
        if (framePaths[0] === '/fake/frame-b.jpg') throw new Error('vision down')
        return ''
      },
    })
    expect(out).toEqual([])
  })

  it('maxChars 截断 + maxCount 封顶', async () => {
    const out = await offloadInboundVideoDescriptions({
      candidates: [
        cand('a.mp4', '/fake/a.mp4'),
        cand('b.mp4', '/fake/b.mp4'),
        cand('c.mp4', '/fake/c.mp4'),
      ],
      maxCount: 1,
      maxChars: 5,
      extractFrames: async () => ['/fake/frame.jpg'],
      describeFrames: async () => 'longdesc12345',
    })
    expect(out).toEqual([{ label: 'a.mp4', description: 'longd' }])
  })

  it('超时 → 诚实跳过', async () => {
    const out = await offloadInboundVideoDescriptions({
      candidates: [cand('a.mp4', '/fake/a.mp4')],
      timeoutMs: 30,
      extractFrames: async () => {
        await new Promise((resolve) => setTimeout(resolve, 200))
        return ['/fake/frame.jpg']
      },
      describeFrames: async () => 'x',
    })
    expect(out).toEqual([])
  })
})

describe('inc-389: formatInboundVideoUnderstanding 理解行', () => {
  it('形态 + 空 + 无效', () => {
    expect(formatInboundVideoUnderstanding([
      { label: 'a.mp4', description: 'desc1' },
      { label: 'b.mp4', description: 'desc2' },
    ])).toBe('[入站视频理解] 视频 a.mp4: desc1 / 视频 b.mp4: desc2')
    expect(formatInboundVideoUnderstanding([])).toBe('')
    expect(formatInboundVideoUnderstanding(null as never)).toBe('')
    expect(formatInboundVideoUnderstanding([{ label: '', description: '' }])).toBe('')
  })
})

describe('inc-389: videoFramePathsToDataUrls', () => {
  it('帧文件 → jpeg dataUrl(空项跳过)', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc389-url-'))
    try {
      const p = path.join(root, 'frame-000.jpg')
      await writeFile(p, Buffer.from('abc'))
      const out = await videoFramePathsToDataUrls([p, ''])
      expect(out).toHaveLength(1)
      expect(out[0]).toBe('data:image/jpeg;base64,' + Buffer.from('abc').toString('base64'))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('inc-390: extractVideoAudioCandidates 视频音轨候选采集', () => {
  const cand = (label: string, videoPath: string) => ({ label, videoPath })

  it('正常 → bytes/fileName/mime 按扩展名派生; 暂存确定性清理', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'piclaw-inc390-cand-'))
    try {
      const seen: string[] = []
      const out = await extractVideoAudioCandidates({
        candidates: [cand('a.mp4', '/fake/a.mp4'), cand('b.mp4', '/fake/b.mp4')],
        stagingRoot: root,
        extractAudioTrack: async (inputPath, outputDir) => {
          seen.push(inputPath)
          const p = path.join(outputDir, 'track.mp3')
          await writeFile(p, Buffer.from('mp3-bytes'))
          return p
        },
      })
      expect(seen).toEqual(['/fake/a.mp4', '/fake/b.mp4'])
      expect(out).toHaveLength(2)
      expect(out[0].label).toBe('a.mp4')
      expect(out[0].fileName).toBe('track.mp3')
      expect(out[0].mime).toBe('audio/mpeg')
      expect(Buffer.from(out[0].bytes).toString()).toBe('mp3-bytes')
      const entries = await readdir(root)
      expect(entries).toHaveLength(0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('wav 扩展名 → mime audio/wav', async () => {
    const out = await extractVideoAudioCandidates({
      candidates: [cand('a.mp4', '/fake/a.mp4')],
      extractAudioTrack: async (_inputPath, outputDir) => {
        const p = path.join(outputDir, 'track.wav')
        await writeFile(p, Buffer.from('wav'))
        return p
      },
    })
    expect(out).toHaveLength(1)
    expect(out[0].mime).toBe('audio/wav')
  })

  it('抽取 throw / 超时 / 空字节 → 诚实跳过', async () => {
    const out = await extractVideoAudioCandidates({
      candidates: [cand('a.mp4', '/fake/a.mp4'), cand('b.mp4', '/fake/b.mp4'), cand('c.mp4', '/fake/c.mp4'), cand('d.mp4', '/fake/d.mp4')],
      timeoutMs: 50,
      extractAudioTrack: async (inputPath, outputDir) => {
        if (inputPath === '/fake/a.mp4') throw new Error('ffmpeg missing')
        if (inputPath === '/fake/b.mp4') {
          await new Promise((resolve) => setTimeout(resolve, 200))
          return '/fake/late-track.mp3'
        }
        if (inputPath === '/fake/c.mp4') {
          const p = path.join(outputDir, 'track.mp3')
          await writeFile(p, Buffer.alloc(0))
          return p
        }
        const p = path.join(outputDir, 'track.mp3')
        await writeFile(p, Buffer.from('ok'))
        return p
      },
    })
    expect(out).toHaveLength(1)
    expect(out[0].label).toBe('d.mp4')
  })

  it('maxCount 封顶', async () => {
    const out = await extractVideoAudioCandidates({
      candidates: [cand('a.mp4', '/fake/a.mp4'), cand('b.mp4', '/fake/b.mp4'), cand('c.mp4', '/fake/c.mp4')],
      maxCount: 1,
      extractAudioTrack: async (_inputPath, outputDir) => {
        const p = path.join(outputDir, 'track.mp3')
        await writeFile(p, Buffer.from('x'))
        return p
      },
    })
    expect(out).toHaveLength(1)
  })
})

describe('inc-390: formatInboundVideoTranscription 理解行', () => {
  it('形态 + 空 + 无效', () => {
    expect(formatInboundVideoTranscription([
      { label: 'a.mp4', transcript: '转写1' },
      { label: 'b.mp4', transcript: '转写2' },
    ])).toBe('[入站视频转写] 视频 a.mp4: 转写1 / 视频 b.mp4: 转写2')
    expect(formatInboundVideoTranscription([])).toBe('')
    expect(formatInboundVideoTranscription(null as never)).toBe('')
    expect(formatInboundVideoTranscription([{ label: '', transcript: '  ' }])).toBe('')
  })
})

describe('inc-391: extractVideoAudioCandidates hasAudio 守卫与抽取失败披露', () => {
  const cand = (label: string, videoPath: string) => ({ label, videoPath })
  const okExtractor = async (_inputPath: string, outputDir: string) => {
    const p = path.join(outputDir, 'track.mp3')
    await writeFile(p, Buffer.from('mp3-bytes'))
    return p
  }

  it('probe false → 跳过且非错误(抽取器不调用, 无失败回调)', async () => {
    const seen: string[] = []
    const failures: Array<{ label: string; error: string }> = []
    const out = await extractVideoAudioCandidates({
      candidates: [cand('a.mp4', '/fake/a.mp4')],
      probeHasAudio: async () => false,
      onFailure: (failure) => {
        failures.push(failure)
      },
      extractAudioTrack: async (inputPath, outputDir) => {
        seen.push(inputPath)
        return okExtractor(inputPath, outputDir)
      },
    })
    expect(out).toHaveLength(0)
    expect(seen).toHaveLength(0)
    expect(failures).toHaveLength(0)
  })

  it('probe true → 照抽', async () => {
    let probeSeen = ''
    const out = await extractVideoAudioCandidates({
      candidates: [cand('a.mp4', '/fake/a.mp4')],
      probeHasAudio: async (filePath) => {
        probeSeen = filePath
        return true
      },
      extractAudioTrack: okExtractor,
    })
    expect(probeSeen).toBe('/fake/a.mp4')
    expect(out).toHaveLength(1)
  })

  it('probe undefined → 照抽(探测失败诚实缺位)', async () => {
    const out = await extractVideoAudioCandidates({
      candidates: [cand('a.mp4', '/fake/a.mp4')],
      probeHasAudio: async () => undefined,
      extractAudioTrack: okExtractor,
    })
    expect(out).toHaveLength(1)
  })

  it('probe throw → undefined 兜底照抽(守卫自身不阻断主流程)', async () => {
    const out = await extractVideoAudioCandidates({
      candidates: [cand('a.mp4', '/fake/a.mp4')],
      probeHasAudio: async () => {
        throw new Error('probe down')
      },
      extractAudioTrack: okExtractor,
    })
    expect(out).toHaveLength(1)
  })

  it('probe 挂死 → 超时兜底照抽', async () => {
    const out = await extractVideoAudioCandidates({
      candidates: [cand('a.mp4', '/fake/a.mp4')],
      probeHasAudio: () => new Promise(() => {}),
      timeoutMs: 30,
      extractAudioTrack: okExtractor,
    })
    expect(out).toHaveLength(1)
  })

  it('抽取失败 → onFailure 回调一次(label + error)', async () => {
    const failures: Array<{ label: string; error: string }> = []
    const out = await extractVideoAudioCandidates({
      candidates: [cand('a.mp4', '/fake/a.mp4')],
      onFailure: (failure) => {
        failures.push(failure)
      },
      extractAudioTrack: async () => {
        throw new Error('ffmpeg missing')
      },
    })
    expect(out).toHaveLength(0)
    expect(failures).toHaveLength(1)
    expect(failures[0].label).toBe('a.mp4')
    expect(failures[0].error).toContain('ffmpeg missing')
  })

  it('双缝缺省 → 零回归(无探测, 失败静默跳过)', async () => {
    let extractCalled = false
    const out = await extractVideoAudioCandidates({
      candidates: [cand('a.mp4', '/fake/a.mp4')],
      extractAudioTrack: async () => {
        extractCalled = true
        throw new Error('boom')
      },
    })
    expect(extractCalled).toBe(true)
    expect(out).toHaveLength(0)
  })
})
