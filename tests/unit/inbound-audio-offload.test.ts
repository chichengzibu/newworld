import { describe, it, expect } from 'vitest'
import {
  readInboundAudioFile,
  splitInboundAudio,
  transcribeInboundAudio,
  formatInboundAudioUnderstanding,
  formatInboundAudioFailureNotice,
  INBOUND_AUDIO_MIN_BYTES,
  INBOUND_AUDIO_MAX_BYTES,
  INBOUND_AUDIO_OFFLOAD_MAX_COUNT,
  INBOUND_AUDIO_OFFLOAD_TIMEOUT_MS,
  INBOUND_AUDIO_OFFLOAD_MAX_CHARS,
  INBOUND_AUDIO_FAILURE_ERROR_MAX_CHARS,
  INBOUND_AUDIO_FAILURE_NOTICE_MAX,
  INBOUND_AUDIO_FAILURE_PARTIAL_MAX_CHARS,
} from '../../electron/channel/InboundAudioOffload'
import type { InboundAudioFailure } from '../../electron/channel/InboundAudioOffload'
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises'
import * as os from 'node:os'
import * as nodePath from 'node:path'

/**
 * inc-343: 入站语音理解面单元测试 —— 语音读取(根守卫+白名单+字节界) + 单读单遍采集
 * + 逐项转写 + 理解行文本化。对标 openclaw audio 卸载纪律(取证 .tmp-build-logs/inc324-*):
 * provider 面优先、<1024B 空/损坏守卫、20MB/60s 保守封顶、失败/超时/空转写诚实跳过。
 */

describe('inc-343: 卸载常量与纪律', () => {
  it('空损坏守卫 1024B / 上限 20MB / 封顶 3 / 超时 60s / 文本上限 500(openclaw audio 同口径)', () => {
    expect(INBOUND_AUDIO_MIN_BYTES).toBe(1024)
    expect(INBOUND_AUDIO_MAX_BYTES).toBe(20 * 1024 * 1024)
    expect(INBOUND_AUDIO_OFFLOAD_MAX_COUNT).toBe(3)
    expect(INBOUND_AUDIO_OFFLOAD_TIMEOUT_MS).toBe(60_000)
    expect(INBOUND_AUDIO_OFFLOAD_MAX_CHARS).toBe(500)
  })
})

describe('inc-343: readInboundAudioFile 语音读取', () => {
  it('root 守卫: 根外路径拒绝(不抛)', async () => {
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc343-reader-'))
    try {
      const r = await readInboundAudioFile({ root, filePath: nodePath.join(os.tmpdir(), 'piclaw-inc343-outside.opus') })
      if (r.success) throw new Error('expected rejection')
      expect(r.error).toContain('outside the inbound media root')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('非白名单拒绝(.silk/.png); 白名单通过(.opus → audio/ogg, bytes/fileName/size 正确)', async () => {
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc343-reader-'))
    try {
      await writeFile(nodePath.join(root, 'a.silk'), Buffer.alloc(2048))
      await writeFile(nodePath.join(root, 'a.png'), Buffer.alloc(2048))
      await writeFile(nodePath.join(root, 'a.opus'), Buffer.alloc(2048, 65))
      const silk = await readInboundAudioFile({ root, filePath: nodePath.join(root, 'a.silk') })
      if (silk.success) throw new Error('expected rejection')
      expect(silk.error).toContain('unsupported audio type')
      const png = await readInboundAudioFile({ root, filePath: nodePath.join(root, 'a.png') })
      if (png.success) throw new Error('expected rejection')
      expect(png.error).toContain('unsupported audio type')
      const opus = await readInboundAudioFile({ root, filePath: nodePath.join(root, 'a.opus') })
      if (!opus.success) throw new Error('expected success')
      expect(opus.data.mime).toBe('audio/ogg')
      expect(opus.data.fileName).toBe('a.opus')
      expect(opus.data.size).toBe(2048)
      expect(Object.prototype.toString.call(opus.data.bytes)).toBe('[object Uint8Array]')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('<1024B 视为空/损坏拒绝(openclaw 等价)', async () => {
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc343-reader-'))
    try {
      await writeFile(nodePath.join(root, 'tiny.opus'), Buffer.alloc(1023))
      const r = await readInboundAudioFile({ root, filePath: nodePath.join(root, 'tiny.opus') })
      if (r.success) throw new Error('expected rejection')
      expect(r.error).toContain('below minimum size')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('>20MB 上限拒绝(stat 先拒, 不读全量)', async () => {
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc343-reader-'))
    try {
      await writeFile(nodePath.join(root, 'huge.opus'), Buffer.alloc(INBOUND_AUDIO_MAX_BYTES + 1))
      const r = await readInboundAudioFile({ root, filePath: nodePath.join(root, 'huge.opus') })
      if (r.success) throw new Error('expected rejection')
      expect(r.error).toContain('exceeds transcription size limit')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('非常规文件(目录)拒绝', async () => {
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc343-reader-'))
    try {
      await mkdir(nodePath.join(root, 'dir.opus'))
      const r = await readInboundAudioFile({ root, filePath: nodePath.join(root, 'dir.opus') })
      if (r.success) throw new Error('expected rejection')
      expect(r.error).toBe('not a regular file')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('inc-343: splitInboundAudio 单读单遍采集', () => {
  const okRead = async () => ({
    success: true as const,
    data: { bytes: new Uint8Array([1, 2, 3]), fileName: 'a.opus', mime: 'audio/ogg', size: 3 },
  })
  const failRead = async () => ({ success: false as const, error: 'nope' })
  const aud = (name: string) => ({ kind: 'audio', fileName: name, path: '/root/' + name })

  it('root 缺位或非数组 media → 候选空(根守卫必填)', async () => {
    expect(await splitInboundAudio({ media: [aud('a.opus')], read: okRead })).toEqual({ candidates: [] })
    expect(await splitInboundAudio({ root: '/root', media: 'x', read: okRead })).toEqual({ candidates: [] })
  })

  it('仅音频事实入候选; 非语音/缺 path 诚实忽略', async () => {
    const r = await splitInboundAudio({
      root: '/root',
      read: okRead,
      media: [
        { kind: 'image', path: '/root/a.png' },
        { kind: 'audio' },
        { kind: 'audio', path: '  ' },
        null,
        aud('a.opus'),
      ],
    })
    expect(r.candidates).toHaveLength(1)
    expect(r.candidates[0].label).toBe('a.opus')
    expect(r.candidates[0].mime).toBe('audio/ogg')
  })

  it('读取失败诚实跳过不占额(4 项首败 → 3 候选, 读 4 次)', async () => {
    let n = 0
    const mixedRead = async () => {
      n += 1
      if (n === 1) return failRead()
      return okRead()
    }
    const media = [aud('1.opus'), aud('2.opus'), aud('3.opus'), aud('4.opus')]
    const r = await splitInboundAudio({ root: '/root', media, read: mixedRead })
    expect(r.candidates).toHaveLength(3)
    expect(n).toBe(4)
    expect(r.candidates[0].label).toBe('2.opus')
  })

  it('张数封顶提前退出(4 项全成 → 3 候选, 只读 3 次); maxCount 钳制到 3', async () => {
    let n = 0
    const countingRead = async () => {
      n += 1
      return okRead()
    }
    const media = [aud('1.opus'), aud('2.opus'), aud('3.opus'), aud('4.opus')]
    const r = await splitInboundAudio({ root: '/root', media, read: countingRead })
    expect(r.candidates).toHaveLength(3)
    expect(n).toBe(3)
    const r2 = await splitInboundAudio({ root: '/root', media, maxCount: 9, read: countingRead })
    expect(r2.candidates).toHaveLength(3)
  })
})

describe('inc-343: transcribeInboundAudio 逐项转写', () => {
  const cand = (label: string) => ({ label, bytes: new Uint8Array([65]), fileName: label, mime: 'audio/ogg' })

  it('成功路径 → 逐项 label/transcript', async () => {
    const out = await transcribeInboundAudio({
      candidates: [cand('a.opus'), cand('b.opus')],
      transcribe: async (c) => (c.label === 'a.opus' ? '今天下午三点开会' : '请发送文件'),
    })
    expect(out).toEqual([
      { label: 'a.opus', transcript: '今天下午三点开会' },
      { label: 'b.opus', transcript: '请发送文件' },
    ])
  })

  it('转写抛错 → 诚实跳过, 后续项不受影响', async () => {
    let n = 0
    const out = await transcribeInboundAudio({
      candidates: [cand('a.opus'), cand('b.opus')],
      transcribe: async () => {
        n += 1
        if (n === 1) throw new Error('asr down')
        return '第二条转写'
      },
    })
    expect(out).toEqual([{ label: 'b.opus', transcript: '第二条转写' }])
  })

  it('逐项超时 → 跳过不挂起整批(Promise.race 纪律)', async () => {
    const out = await transcribeInboundAudio({
      candidates: [cand('slow.opus'), cand('fast.opus')],
      timeoutMs: 30,
      transcribe: async (c) => {
        if (c.label === 'slow.opus') return new Promise<string>(() => undefined)
        return '快速转写'
      },
    })
    expect(out).toEqual([{ label: 'fast.opus', transcript: '快速转写' }])
  })

  it('空/空白转写 → 跳过(诚实不编造); 空 bytes 防御跳过', async () => {
    const out = await transcribeInboundAudio({
      candidates: [cand('a.opus'), cand('b.opus'), { label: 'c.opus', bytes: new Uint8Array(0), fileName: 'c.opus', mime: 'audio/ogg' }],
      transcribe: async (c) => (c.label === 'a.opus' ? '   ' : ''),
    })
    expect(out).toEqual([])
  })

  it('maxChars 截断; maxCount 封顶(缺省与显式均封顶 3)', async () => {
    const truncated = await transcribeInboundAudio({
      candidates: [cand('a.opus')],
      maxChars: 5,
      transcribe: async () => 'abcdefgh',
    })
    expect(truncated[0].transcript).toBe('abcde')
    const many = [cand('1.opus'), cand('2.opus'), cand('3.opus'), cand('4.opus'), cand('5.opus')]
    const capped = await transcribeInboundAudio({ candidates: many, transcribe: async () => '转写' })
    expect(capped).toHaveLength(3)
    const explicit = await transcribeInboundAudio({ candidates: many, maxCount: 9, transcribe: async () => '转写' })
    expect(explicit).toHaveLength(3)
  })

  it('非数组 candidates/无效项/空 bytes/缺 label → 安全回落', async () => {
    const none = await transcribeInboundAudio({ candidates: 'x' as never, transcribe: async () => 'x' })
    expect(none).toEqual([])
    const mixed = await transcribeInboundAudio({
      candidates: [null, 3, { label: '', bytes: new Uint8Array([65]), fileName: 'x.opus', mime: 'audio/ogg' }] as never,
      transcribe: async () => '有效转写',
    })
    expect(mixed).toEqual([{ label: '未知资源', transcript: '有效转写' }])
  })
})

describe('inc-343: formatInboundAudioUnderstanding 理解行', () => {
  it('多结果 → 前缀与 / 连接, 条目形态 语音 标签: 转写', () => {
    expect(
      formatInboundAudioUnderstanding([
        { label: 'a.opus', transcript: '今天下午三点开会' },
        { label: 'b.opus', transcript: '请发送文件' },
      ]),
    ).toBe('[入站语音理解] 语音 a.opus: 今天下午三点开会 / 语音 b.opus: 请发送文件')
  })

  it('空/非数组/全无效 → 空串(诚实不编造)', () => {
    expect(formatInboundAudioUnderstanding([])).toBe('')
    expect(formatInboundAudioUnderstanding(null as never)).toBe('')
    expect(formatInboundAudioUnderstanding('x' as never)).toBe('')
    expect(
      formatInboundAudioUnderstanding([null, { label: 'a.opus', transcript: '  ' }, { transcript: 3 }] as never),
    ).toBe('')
  })

  it('缺 label/空白 label 回落 未知资源', () => {
    expect(formatInboundAudioUnderstanding([{ transcript: 'x' }, { label: '  ', transcript: 'y' }] as never)).toBe(
      '[入站语音理解] 语音 未知资源: x / 语音 未知资源: y',
    )
  })
})

describe('inc-385: transcribeInboundAudio 失败收集缝', () => {
  const cand = (label: string) => ({ label, bytes: new Uint8Array([65]), fileName: label, mime: 'audio/ogg' })

  it('失败 → onFailure 收集 label+error; 成功与空转写不收集', async () => {
    const seen: InboundAudioFailure[] = []
    const out = await transcribeInboundAudio({
      candidates: [cand('a.opus'), cand('b.opus'), cand('c.opus')],
      transcribe: async (c) => {
        if (c.label === 'a.opus') throw new Error('transcription HTTP 400: unsupported media type')
        if (c.label === 'b.opus') return ''
        return '正常转写'
      },
      onFailure: (f) => { seen.push(f) },
    })
    expect(out).toEqual([{ label: 'c.opus', transcript: '正常转写' }])
    expect(seen).toEqual([{ label: 'a.opus', error: 'transcription HTTP 400: unsupported media type' }])
  })

  it('超时失败亦收集(超时错误文本进原因面)', async () => {
    const seen: InboundAudioFailure[] = []
    await transcribeInboundAudio({
      candidates: [cand('slow.opus')],
      timeoutMs: 30,
      transcribe: () => new Promise<string>(() => undefined),
      onFailure: (f) => { seen.push(f) },
    })
    expect(seen).toHaveLength(1)
    expect(seen[0].label).toBe('slow.opus')
    expect(seen[0].error).toContain('入站语音转写超时')
  })

  it('onFailure 缺位 → 行为不变(零回归)', async () => {
    const out = await transcribeInboundAudio({
      candidates: [cand('a.opus')],
      transcribe: async () => { throw new Error('x') },
    })
    expect(out).toEqual([])
  })

  it('空 bytes / 无效项不触发 onFailure', async () => {
    const seen: InboundAudioFailure[] = []
    await transcribeInboundAudio({
      candidates: [null, { label: 'z.opus', bytes: new Uint8Array(0), fileName: 'z.opus', mime: 'audio/ogg' }] as never,
      transcribe: async () => 'x',
      onFailure: (f) => { seen.push(f) },
    })
    expect(seen).toEqual([])
  })

  it('缺 label → 回落 未知资源', async () => {
    const seen: InboundAudioFailure[] = []
    await transcribeInboundAudio({
      candidates: [{ label: '', bytes: new Uint8Array([65]), fileName: 'x.opus', mime: 'audio/ogg' }] as never,
      transcribe: async () => { throw new Error('boom') },
      onFailure: (f) => { seen.push(f) },
    })
    expect(seen).toEqual([{ label: '未知资源', error: 'boom' }])
  })
})

describe('inc-385: formatInboundAudioFailureNotice 告知行', () => {
  it('单条失败 → 前缀与形态(语音 标签: 转写失败: 原因)', () => {
    expect(formatInboundAudioFailureNotice([
      { label: 'a.opus', error: 'transcription HTTP 400: unsupported media type' },
    ])).toBe('[入站语音失败提示] 语音 a.opus: 转写失败: transcription HTTP 400: unsupported media type')
  })

  it('多失败 → / 连接; 同 (label, 原因) 去重聚合 ×N', () => {
    expect(formatInboundAudioFailureNotice([
      { label: 'a.opus', error: 'rate limited' },
      { label: 'b.opus', error: 'rate limited' },
      { label: 'a.opus', error: 'rate limited' },
    ])).toBe(
      '[入站语音失败提示] 语音 a.opus: 转写失败: rate limited (×2) / 语音 b.opus: 转写失败: rate limited',
    )
  })

  it('单条原因 200 字符截断(wacrm#8 / openclaw detail line 纪律)', () => {
    const line = formatInboundAudioFailureNotice([{ label: 'a.opus', error: 'x'.repeat(500) }])
    expect(line).toContain('x'.repeat(200))
    expect(line).not.toContain('x'.repeat(201))
  })

  it('缺/空白 label 回落 未知资源; 空 error 跳过', () => {
    expect(formatInboundAudioFailureNotice([
      { label: '', error: 'boom' },
      { label: '  ', error: 'boom2' },
      { label: 'c.opus', error: '   ' },
      { label: 'd.opus', error: '' },
    ])).toBe(
      '[入站语音失败提示] 语音 未知资源: 转写失败: boom / 语音 未知资源: 转写失败: boom2',
    )
  })

  it('空/非数组/全无效 → 空串(诚实不编造)', () => {
    expect(formatInboundAudioFailureNotice([])).toBe('')
    expect(formatInboundAudioFailureNotice(null as never)).toBe('')
    expect(formatInboundAudioFailureNotice('x' as never)).toBe('')
    expect(formatInboundAudioFailureNotice([null, { label: 'a.opus', error: '' }, { error: 3 }] as never)).toBe('')
  })

  it('溢出折叠中性汇总(openclaw marker 预算纪律; 格式化器直调防御缝)', () => {
    const many = [1, 2, 3, 4].map((n) => ({ label: n + '.opus', error: 'reason ' + n }))
    expect(formatInboundAudioFailureNotice(many)).toBe(
      '[入站语音失败提示] 语音 1.opus: 转写失败: reason 1 / 语音 2.opus: 转写失败: reason 2 / 语音 3.opus: 转写失败: reason 3 / 还有 1 条语音失败提示未展示',
    )
  })

  it('常量钉住(200 字符截断 / 3 行封顶)', () => {
    expect(INBOUND_AUDIO_FAILURE_ERROR_MAX_CHARS).toBe(200)
    expect(INBOUND_AUDIO_FAILURE_NOTICE_MAX).toBe(3)
  })
})

describe('inc-388: 部分结果披露面', () => {
  const cand = (label: string) => ({ label, bytes: new Uint8Array([65]), fileName: label, mime: 'audio/ogg' })

  it('抛出错误挂 partialContent → onFailure 收集披露', async () => {
    const seen: InboundAudioFailure[] = []
    await transcribeInboundAudio({
      candidates: [cand('a.opus')],
      transcribe: async () => {
        const failure = new Error('chunked transcription failed at segment 2/3: bad') as Error & { partialContent?: string }
        failure.partialContent = 'seg1 seg2'
        throw failure
      },
      onFailure: (f) => { seen.push(f) },
    })
    expect(seen).toEqual([
      { label: 'a.opus', error: 'chunked transcription failed at segment 2/3: bad', partialContent: 'seg1 seg2' },
    ])
  })

  it('无 partialContent → 披露形态不变(零回归)', async () => {
    const seen: InboundAudioFailure[] = []
    await transcribeInboundAudio({
      candidates: [cand('a.opus')],
      transcribe: async () => { throw new Error('boom') },
      onFailure: (f) => { seen.push(f) },
    })
    expect(seen).toEqual([{ label: 'a.opus', error: 'boom' }])
  })

  it('部分文本 200 字符有界截断', async () => {
    const seen: InboundAudioFailure[] = []
    await transcribeInboundAudio({
      candidates: [cand('a.opus')],
      transcribe: async () => {
        const failure = new Error('boom') as Error & { partialContent?: string }
        failure.partialContent = 'y'.repeat(300)
        throw failure
      },
      onFailure: (f) => { seen.push(f) },
    })
    expect(INBOUND_AUDIO_FAILURE_PARTIAL_MAX_CHARS).toBe(200)
    expect(seen[0].partialContent).toBe('y'.repeat(200))
  })

  it('告知行形态: 转写失败: 原因 (部分已得: 部分文本)', () => {
    expect(formatInboundAudioFailureNotice([
      { label: 'a.opus', error: 'rate limited', partialContent: 'seg1 seg2' },
    ])).toBe('[入站语音失败提示] 语音 a.opus: 转写失败: rate limited (部分已得: seg1 seg2)')
  })

  it('去重聚合取首条部分结果; 无部分形态不变', () => {
    expect(formatInboundAudioFailureNotice([
      { label: 'a.opus', error: 'boom', partialContent: 'seg1' },
      { label: 'a.opus', error: 'boom', partialContent: 'seg9' },
    ])).toBe('[入站语音失败提示] 语音 a.opus: 转写失败: boom (部分已得: seg1) (×2)')
    expect(formatInboundAudioFailureNotice([
      { label: 'a.opus', error: 'boom' },
    ])).toBe('[入站语音失败提示] 语音 a.opus: 转写失败: boom')
  })

  it('告知行部分文本亦有界截断(第二道保险)', () => {
    const line = formatInboundAudioFailureNotice([{ label: 'a.opus', error: 'boom', partialContent: 'z'.repeat(500) }])
    expect(line).toContain('z'.repeat(200))
    expect(line).not.toContain('z'.repeat(201))
  })
})

describe('inc-391: formatInboundAudioFailureNotice stage 阶段选词', () => {
  it('stage=extraction + itemNoun=video → 视频音轨抽取失败', () => {
    const line = formatInboundAudioFailureNotice([
      { label: 'a.mp4', error: 'ffmpeg missing', itemNoun: 'video', stage: 'extraction' },
    ])
    expect(line).toContain('视频 a.mp4: 音轨抽取失败: ffmpeg missing')
  })

  it('stage=extraction 缺省语音 → 语音音轨抽取失败', () => {
    const line = formatInboundAudioFailureNotice([
      { label: 'a.opus', error: 'boom', stage: 'extraction' },
    ])
    expect(line).toContain('语音 a.opus: 音轨抽取失败: boom')
  })

  it('stage 缺省 → 转写失败文案不变(零回归)', () => {
    const line = formatInboundAudioFailureNotice([{ label: 'a.opus', error: 'boom' }])
    expect(line).toContain('语音 a.opus: 转写失败: boom')
  })

  it('去重键含 stage: 跨阶段同因失败分立', () => {
    const line = formatInboundAudioFailureNotice([
      { label: 'a.mp4', error: 'boom', itemNoun: 'video' },
      { label: 'a.mp4', error: 'boom', itemNoun: 'video', stage: 'extraction' },
      { label: 'a.mp4', error: 'boom', itemNoun: 'video', stage: 'extraction' },
    ])
    expect(line).toContain('视频 a.mp4: 音轨抽取失败: boom (×2)')
    expect(line).toContain('视频 a.mp4: 转写失败: boom')
  })

  it('stage 垃圾值 → 视同缺省(转写失败)', () => {
    const line = formatInboundAudioFailureNotice([
      { label: 'a.opus', error: 'boom', stage: 'weird' },
    ])
    expect(line).toContain('转写失败: boom')
    expect(line).not.toContain('音轨抽取失败')
  })
})

describe('inc-398: sourcePath 携带面(字幕产物 sidecar 定位)', () => {
  it('readInboundAudioFile 成功 → data.sourcePath = 根守卫后绝对路径', async () => {
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc398-read-'))
    try {
      const file = nodePath.join(root, 'a.opus')
      await writeFile(file, Buffer.alloc(2048, 65))
      // 生产语义: reader 根守卫将 filePath 相对 cwd 解析, 生产调用方恒传绝对路径; 此处同口径
      const r = await readInboundAudioFile({ root, filePath: nodePath.join(root, 'a.opus') })
      expect(r.success).toBe(true)
      if (r.success) expect(r.data.sourcePath).toBe(nodePath.resolve(file))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('splitInboundAudio 生产 reader → 候选携带 sourcePath', async () => {
    const root = await mkdtemp(nodePath.join(os.tmpdir(), 'piclaw-inc398-split-'))
    try {
      const file = nodePath.join(root, 'a.opus')
      await writeFile(file, Buffer.alloc(2048, 65))
      const r = await splitInboundAudio({
        root,
        media: [{ kind: 'audio', fileName: 'a.opus', path: nodePath.join(root, 'a.opus') }],
      })
      expect(r.candidates.length).toBe(1)
      expect(r.candidates[0].sourcePath).toBe(nodePath.resolve(file))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('测试替身无 sourcePath → 候选形状零回归(条件扩展不落 undefined 键)', async () => {
    const okRead = async () => ({
      success: true as const,
      data: { bytes: new Uint8Array([1, 2, 3]), fileName: 'a.opus', mime: 'audio/ogg', size: 3 },
    })
    const r = await splitInboundAudio({
      root: '/root',
      media: [{ kind: 'audio', fileName: 'a.opus', path: '/root/a.opus' }],
      read: okRead,
    })
    expect(r.candidates.length).toBe(1)
    expect('sourcePath' in r.candidates[0]).toBe(false)
  })
})
