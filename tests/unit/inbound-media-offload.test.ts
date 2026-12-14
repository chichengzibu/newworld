import { describe, it, expect } from 'vitest'
import {
  splitInboundImages,
  offloadInboundImageDescriptions,
  formatInboundMediaUnderstanding,
  INBOUND_MEDIA_OFFLOAD_MAX_COUNT,
  INBOUND_MEDIA_OFFLOAD_TIMEOUT_MS,
  INBOUND_MEDIA_OFFLOAD_MAX_CHARS,
} from '../../electron/channel/InboundMediaOffload'

/**
 * inc-342: 理解卸载面单元测试 —— 单读单遍分拆 + 卸载描述 + 理解行文本化。
 * 对标 openclaw 媒体理解卸载纪律(取证 .tmp-build-logs/inc324-*):
 * 原生视觉优先(内联原图直达主模型)、卸载覆盖(超上限图片经独立视觉模型描述)、
 * 诚实降级(失败/超时/空描述跳过, 事实行兜底, 永不编造)。
 */

const okRead = async (p: { root: string; filePath: string }) => ({
  success: true as const,
  data: { dataUrl: 'data:image/png;base64,AAA', mime: 'image/png', size: 3 },
})
const failRead = async () => ({ success: false as const, error: 'nope' })

const img = (name: string) => ({ kind: 'image', fileName: name, path: '/root/' + name })
const imgs = (n: number) => {
  const out: Array<ReturnType<typeof img>> = []
  for (let i = 0; i < n; i += 1) out.push(img('img' + i + '.png'))
  return out
}

describe('inc-342: 卸载常量与纪律', () => {
  it('卸载封顶 3 张 / 超时 60s / 描述上限 500 字(openclaw 同口径常量)', () => {
    expect(INBOUND_MEDIA_OFFLOAD_MAX_COUNT).toBe(3)
    expect(INBOUND_MEDIA_OFFLOAD_TIMEOUT_MS).toBe(60_000)
    expect(INBOUND_MEDIA_OFFLOAD_MAX_CHARS).toBe(500)
  })
})

describe('inc-342: splitInboundImages 单读单遍分拆', () => {
  it('root 缺位或非数组 media → 双集为空(根守卫必填, 不放任 cwd)', async () => {
    expect(await splitInboundImages({ media: [img('a.png')], read: okRead })).toEqual({ inline: [], offload: [] })
    expect(await splitInboundImages({ root: '/root', media: 'x', read: okRead })).toEqual({ inline: [], offload: [] })
  })

  it('4 图 → 内联前 2 + 卸载后 2; 读取恰 4 次(零双读)', async () => {
    const calls: string[] = []
    const countingRead = async (p: { root: string; filePath: string }) => {
      calls.push(p.filePath)
      return okRead(p)
    }
    const r = await splitInboundImages({ root: '/root', media: imgs(4), read: countingRead })
    expect(r.inline).toHaveLength(2)
    expect(r.offload).toHaveLength(2)
    expect(calls).toHaveLength(4)
    expect(new Set(calls).size).toBe(4)
    expect(r.offload[0].label).toBe('img2.png')
    expect(r.offload[1].label).toBe('img3.png')
  })

  it('读取失败诚实跳过且不占额', async () => {
    let n = 0
    const mixedRead = async (p: { root: string; filePath: string }) => {
      n += 1
      if (n === 1) return failRead()
      return okRead(p)
    }
    const r = await splitInboundImages({ root: '/root', media: imgs(4), read: mixedRead })
    expect(r.inline).toHaveLength(2)
    expect(r.offload).toHaveLength(1)
    expect(r.offload[0].label).toBe('img3.png')
  })

  it('非图片/缺 path/空白 path/非对象诚实忽略', async () => {
    const r = await splitInboundImages({
      root: '/root',
      read: okRead,
      media: [
        { kind: 'audio', key: 'aud', path: '/root/a.opus' },
        { kind: 'image' },
        { kind: 'image', path: '  ' },
        null,
        3,
        img('a.png'),
      ],
    })
    expect(r.inline).toHaveLength(1)
    expect(r.offload).toHaveLength(0)
  })

  it('inlineLimit 钳制到 2; offloadLimit 封顶 3 且提前退出(只读 5 次)', async () => {
    const calls: string[] = []
    const countingRead = async (p: { root: string; filePath: string }) => {
      calls.push(p.filePath)
      return okRead(p)
    }
    const r1 = await splitInboundImages({ root: '/root', media: imgs(4), inlineLimit: 9, read: countingRead })
    expect(r1.inline).toHaveLength(2)
    expect(r1.offload).toHaveLength(2)
    calls.length = 0
    const r2 = await splitInboundImages({ root: '/root', media: imgs(6), read: countingRead })
    expect(r2.inline).toHaveLength(2)
    expect(r2.offload).toHaveLength(3)
    expect(calls).toHaveLength(5)
  })
})

describe('inc-342: offloadInboundImageDescriptions 卸载描述', () => {
  const cand = (label: string, dataUrl: string) => ({ label, dataUrl })

  it('成功路径 → 逐项 label/description', async () => {
    const out = await offloadInboundImageDescriptions({
      candidates: [cand('a.png', 'data:image/png;base64,AAA'), cand('b.png', 'data:image/png;base64,BBB')],
      describeImage: async (d) => (d.endsWith('AAA') ? '椅子上的猫' : '桌上的红苹果'),
    })
    expect(out).toEqual([
      { label: 'a.png', description: '椅子上的猫' },
      { label: 'b.png', description: '桌上的红苹果' },
    ])
  })

  it('describeImage 抛错 → 诚实跳过, 后续项不受影响', async () => {
    let n = 0
    const out = await offloadInboundImageDescriptions({
      candidates: [cand('a.png', 'data:image/png;base64,AAA'), cand('b.png', 'data:image/png;base64,BBB')],
      describeImage: async () => {
        n += 1
        if (n === 1) throw new Error('vision endpoint down')
        return '第二张图的描述'
      },
    })
    expect(out).toEqual([{ label: 'b.png', description: '第二张图的描述' }])
  })

  it('逐项超时 → 跳过不挂起整批(Promise.race 纪律)', async () => {
    const out = await offloadInboundImageDescriptions({
      candidates: [cand('slow.png', 'data:image/png;base64,AAA'), cand('fast.png', 'data:image/png;base64,BBB')],
      timeoutMs: 30,
      describeImage: async (d) => {
        if (d.endsWith('AAA')) return new Promise<string>(() => undefined)
        return '快速描述'
      },
    })
    expect(out).toEqual([{ label: 'fast.png', description: '快速描述' }])
  })

  it('空/空白描述 → 跳过(诚实不编造)', async () => {
    const out = await offloadInboundImageDescriptions({
      candidates: [cand('a.png', 'data:image/png;base64,AAA'), cand('b.png', 'data:image/png;base64,BBB')],
      describeImage: async (d) => (d.endsWith('AAA') ? '   ' : ''),
    })
    expect(out).toEqual([])
  })

  it('maxChars 截断; maxCount 封顶(缺省与显式均封顶 3)', async () => {
    const truncated = await offloadInboundImageDescriptions({
      candidates: [cand('a.png', 'data:image/png;base64,AAA')],
      maxChars: 5,
      describeImage: async () => 'abcdefgh',
    })
    expect(truncated[0].description).toBe('abcde')
    const many: Array<{ label: string; dataUrl: string }> = []
    for (let i = 0; i < 5; i += 1) many.push(cand('img' + i + '.png', 'data:image/png;base64,X'))
    const capped = await offloadInboundImageDescriptions({ candidates: many, describeImage: async () => '描述文本' })
    expect(capped).toHaveLength(3)
    const explicit = await offloadInboundImageDescriptions({ candidates: many, maxCount: 9, describeImage: async () => '描述文本' })
    expect(explicit).toHaveLength(3)
  })

  it('非数组 candidates/无效项/空 dataUrl/缺 label → 安全回落', async () => {
    const none = await offloadInboundImageDescriptions({
      candidates: 'x' as never,
      describeImage: async () => 'x',
    })
    expect(none).toEqual([])
    const mixed = await offloadInboundImageDescriptions({
      candidates: [null, 3, { dataUrl: '  ' }, { label: '', dataUrl: 'data:image/png;base64,AAA' }] as never,
      describeImage: async () => '有效描述',
    })
    expect(mixed).toEqual([{ label: '未知资源', description: '有效描述' }])
  })
})

describe('inc-342: formatInboundMediaUnderstanding 理解行', () => {
  it('多结果 → 前缀与 / 连接, 条目形态 图片 标签: 描述', () => {
    expect(
      formatInboundMediaUnderstanding([
        { label: 'a.png', description: '椅子上的猫' },
        { label: 'b.png', description: '桌上的红苹果' },
      ]),
    ).toBe('[入站媒体理解] 图片 a.png: 椅子上的猫 / 图片 b.png: 桌上的红苹果')
  })

  it('空/非数组/全无效 → 空串(诚实不编造)', () => {
    expect(formatInboundMediaUnderstanding([])).toBe('')
    expect(formatInboundMediaUnderstanding(null as never)).toBe('')
    expect(formatInboundMediaUnderstanding('x' as never)).toBe('')
    expect(
      formatInboundMediaUnderstanding([null, { label: 'a.png', description: '  ' }, { description: 3 }] as never),
    ).toBe('')
  })

  it('缺 label/空白 label 回落 未知资源', () => {
    expect(formatInboundMediaUnderstanding([{ description: 'x' }, { label: '  ', description: 'y' }] as never)).toBe(
      '[入站媒体理解] 图片 未知资源: x / 图片 未知资源: y',
    )
  })
})
