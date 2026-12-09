/**
 * ZIP 中央目录声明大小解析测试(zipDirectory)
 *
 * 盯的是 fail-closed:正常 / ZIP64 / 带注释 / 截断 / 损坏容器的解析结果
 * 必须与真实中央目录元数据一致;确认不了就如实给 null 或缺条目,绝不
 * 编造数字;条目名口径与 JSZip zip.files 键完全对齐(两边都按 UTF-8)。
 * 手工构造的中央目录用于覆盖 JSZip 生成器造不出的形态(ZIP64 哨兵、
 * 超大声明、重复名、截断)。
 */
import { describe, it, expect } from 'vitest'
import JSZip from 'jszip'
import { readZipDeclaredSizes } from '../../electron/core/zipDirectory'

async function buildZip(
  files: Record<string, string | Buffer>,
  compression: 'DEFLATE' | 'STORE' = 'DEFLATE',
): Promise<Buffer> {
  const zip = new JSZip()
  for (const [name, content] of Object.entries(files)) zip.file(name, content)
  return zip.generateAsync({ type: 'nodebuffer', compression })
}

/** 手工构造中央目录文件头(46 字节固定区 + 名字 + 额外字段)。 */
function rawCentralEntry(
  name: string,
  options: { declaredSize?: number; extra?: Buffer; flags?: number } = {},
): Buffer {
  const nameBuf = Buffer.from(name, 'utf8')
  const extra = options.extra ?? Buffer.alloc(0)
  const header = Buffer.alloc(46)
  header.writeUInt32LE(0x02014b50, 0)
  header.writeUInt16LE(20, 4)
  header.writeUInt16LE(20, 6)
  header.writeUInt16LE(options.flags ?? 0, 8)
  header.writeUInt16LE(0, 10)
  header.writeUInt32LE(options.declaredSize ?? 0, 24)
  header.writeUInt16LE(nameBuf.length, 28)
  header.writeUInt16LE(extra.length, 30)
  return Buffer.concat([header, nameBuf, extra])
}

/** ZIP64 额外字段(header id 0x0001),首项为未解压大小。 */
function zip64ExtraField(uncompressedSize: bigint, dataSize?: number): Buffer {
  const payloadSize = dataSize ?? 8
  const payload = Buffer.alloc(payloadSize)
  if (payloadSize >= 8) payload.writeBigUInt64LE(uncompressedSize, 0)
  const header = Buffer.alloc(4)
  header.writeUInt16LE(0x0001, 0)
  header.writeUInt16LE(payloadSize, 2)
  return Buffer.concat([header, payload])
}

/**
 * 拼装 中央目录[+ZIP64 记录 + locator]+EOCD[+注释] 的裸容器。
 * 解析器只读中央目录,本地头/数据区可以完全缺席。
 */
function buildRawZip(
  entries: Buffer[],
  options: { zip64?: boolean; comment?: Buffer } = {},
): Buffer {
  const centralDir = Buffer.concat(entries)
  const comment = options.comment ?? Buffer.alloc(0)
  const useZip64 = options.zip64 === true
  const parts: Buffer[] = [centralDir]
  if (useZip64) {
    const record = Buffer.alloc(56)
    record.writeUInt32LE(0x06064b50, 0)
    record.writeBigUInt64LE(BigInt(56 - 12), 4)
    record.writeBigUInt64LE(BigInt(entries.length), 32)
    record.writeBigUInt64LE(BigInt(centralDir.length), 40)
    record.writeBigUInt64LE(BigInt(0), 48)
    const locator = Buffer.alloc(20)
    locator.writeUInt32LE(0x07064b50, 0)
    locator.writeBigUInt64LE(BigInt(centralDir.length), 8)
    locator.writeUInt32LE(1, 16)
    parts.push(record, locator)
  }
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(useZip64 ? 0xffff : entries.length, 8)
  eocd.writeUInt16LE(useZip64 ? 0xffff : entries.length, 10)
  eocd.writeUInt32LE(useZip64 ? 0xffffffff : centralDir.length, 12)
  eocd.writeUInt32LE(useZip64 ? 0xffffffff : 0, 16)
  eocd.writeUInt16LE(comment.length, 20)
  parts.push(eocd)
  if (comment.length) parts.push(comment)
  return Buffer.concat(parts)
}

describe('readZipDeclaredSizes —— JSZip 生成的容器', () => {
  it('DEFLATE 容器:每个条目声明大小等于内容字节数', async () => {
    const files: Record<string, string | Buffer> = {
      'a.txt': 'hello',
      'dir/b.bin': Buffer.alloc(1024, 7),
      'empty.txt': '',
    }
    const buf = await buildZip(files)
    const sizes = readZipDeclaredSizes(buf)
    expect(sizes.get('a.txt')).toBe(5)
    expect(sizes.get('dir/b.bin')).toBe(1024)
    expect(sizes.get('empty.txt')).toBe(0)
  })

  it('STORE 容器结果一致', async () => {
    const buf = await buildZip({ 'a.txt': 'hello', 'b/c': 'x' }, 'STORE')
    const sizes = readZipDeclaredSizes(buf)
    expect(sizes.get('a.txt')).toBe(5)
    expect(sizes.get('b/c')).toBe(1)
  })

  it('键集与 JSZip zip.files 完全对齐(非 ASCII 名字,UTF-8 口径)', async () => {
    const buf = await buildZip({
      '中文/报告.txt': '报告内容',
      'skills/技能/SKILL.md': '# skill',
      'plain.txt': 'ok',
    })
    const loaded = await JSZip.loadAsync(buf)
    const sizes = readZipDeclaredSizes(buf)
    expect([...sizes.keys()].sort()).toEqual(Object.keys(loaded.files).sort())
    expect(sizes.get('中文/报告.txt')).toBe(Buffer.byteLength('报告内容'))
    expect(sizes.get('skills/技能/SKILL.md')).toBe(Buffer.byteLength('# skill'))
  })

  it('显式目录条目声明大小为 0', async () => {
    const zip = new JSZip()
    zip.folder('dir')
    zip.file('dir/a.txt', 'hello')
    const buf = await zip.generateAsync({ type: 'nodebuffer' })
    const loaded = await JSZip.loadAsync(buf)
    expect(loaded.files['dir/']?.dir).toBe(true)
    const sizes = readZipDeclaredSizes(buf)
    expect(sizes.get('dir/')).toBe(0)
    expect(sizes.get('dir/a.txt')).toBe(5)
  })

  it('含 ../ 的条目名经 resolve 后与 JSZip zip.files 键对齐', async () => {
    const zip = new JSZip()
    zip.file('../evil.txt', 'pwned')
    zip.file('ok.txt', 'fine')
    const buf = await zip.generateAsync({ type: 'nodebuffer' })
    const loaded = await JSZip.loadAsync(buf)
    const sizes = readZipDeclaredSizes(buf)
    expect(loaded.files['evil.txt']).toBeTruthy()
    expect(sizes.get('evil.txt')).toBe(5)
    expect(sizes.get('ok.txt')).toBe(4)
  })

  it('真实 OOXML 容器:主题部件大小可直接读出', async () => {
    const themeXml =
      '<?xml version="1.0"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements/></a:theme>'
    const buf = await buildZip({
      '[Content_Types].xml': '<Types/>',
      'word/document.xml': '<w:document/>',
      'word/theme/theme1.xml': themeXml,
    })
    const sizes = readZipDeclaredSizes(buf)
    expect(sizes.get('word/theme/theme1.xml')).toBe(Buffer.byteLength(themeXml))
  })
})

describe('readZipDeclaredSizes —— 手工构造的中央目录', () => {
  it('超大声明大小如实报出(上限校验是调用方策略)', () => {
    const huge = 3 * 1024 * 1024 * 1024
    const buf = buildRawZip([rawCentralEntry('bomb.bin', { declaredSize: huge })])
    expect(readZipDeclaredSizes(buf).get('bomb.bin')).toBe(huge)
  })

  it('ZIP64:EOCD 哨兵值 + 额外字段取到真值', () => {
    const trueSize = 12345678901
    const entry = rawCentralEntry('big.bin', {
      declaredSize: 0xffffffff,
      extra: zip64ExtraField(BigInt(trueSize)),
    })
    const sizes = readZipDeclaredSizes(buildRawZip([entry], { zip64: true }))
    expect(sizes.get('big.bin')).toBe(trueSize)
  })

  it('ZIP64:多条目容器全部可解析', () => {
    const entries = [
      rawCentralEntry('one.txt', { declaredSize: 11 }),
      rawCentralEntry('two.txt', {
        declaredSize: 0xffffffff,
        extra: zip64ExtraField(BigInt(22)),
      }),
    ]
    const sizes = readZipDeclaredSizes(buildRawZip(entries, { zip64: true }))
    expect(sizes.get('one.txt')).toBe(11)
    expect(sizes.get('two.txt')).toBe(22)
  })

  it('ZIP64:哨兵值但额外字段缺失 → null(fail-closed)', () => {
    const entry = rawCentralEntry('big.bin', { declaredSize: 0xffffffff })
    const sizes = readZipDeclaredSizes(buildRawZip([entry], { zip64: true }))
    expect(sizes.get('big.bin')).toBeNull()
  })

  it('ZIP64:额外字段长度不足 8 字节 → null', () => {
    const entry = rawCentralEntry('big.bin', {
      declaredSize: 0xffffffff,
      extra: zip64ExtraField(BigInt(999), 4),
    })
    const sizes = readZipDeclaredSizes(buildRawZip([entry], { zip64: true }))
    expect(sizes.get('big.bin')).toBeNull()
  })

  it('ZIP64:额外字段声明的数据长度越过条目边界 → null', () => {
    // 字段头声称 100 字节数据,实际只有 8 字节载荷
    const lying = Buffer.concat([
      (() => {
        const h = Buffer.alloc(4)
        h.writeUInt16LE(0x0001, 0)
        h.writeUInt16LE(100, 2)
        return h
      })(),
      Buffer.alloc(8),
    ])
    const entry = rawCentralEntry('big.bin', {
      declaredSize: 0xffffffff,
      extra: lying,
    })
    const sizes = readZipDeclaredSizes(buildRawZip([entry], { zip64: true }))
    expect(sizes.get('big.bin')).toBeNull()
  })

  it('EOCD 为哨兵值但 ZIP64 记录损坏 → 空 map', () => {
    const entry = rawCentralEntry('a.txt', { declaredSize: 5 })
    const buf = buildRawZip([entry], { zip64: true })
    // ZIP64 记录紧跟中央目录,改坏它的签名
    buf.writeUInt32LE(0xdeadbeef, entry.length)
    expect(readZipDeclaredSizes(buf).size).toBe(0)
  })

  it('同名条目后者覆盖前者(与 JSZip zip.files 赋值语义一致)', () => {
    const buf = buildRawZip([
      rawCentralEntry('dup.txt', { declaredSize: 3 }),
      rawCentralEntry('dup.txt', { declaredSize: 7 }),
    ])
    expect(readZipDeclaredSizes(buf).get('dup.txt')).toBe(7)
  })

  it('中央目录中途损坏:只返回损坏点之前的条目', () => {
    const e1 = rawCentralEntry('a.txt', { declaredSize: 5 })
    const e2 = rawCentralEntry('b.txt', { declaredSize: 7 })
    const buf = buildRawZip([e1, e2])
    // 把第二个条目的名字长度改成 0xFFFF,边界校验必然失败
    buf.writeUInt16LE(0xffff, e1.length + 28)
    const sizes = readZipDeclaredSizes(buf)
    expect(sizes.get('a.txt')).toBe(5)
    expect(sizes.has('b.txt')).toBe(false)
  })

  it('带尾部注释:EOCD 仍可识别,条目完整', () => {
    const entry = rawCentralEntry('a.txt', { declaredSize: 5 })
    const buf = buildRawZip([entry], { comment: Buffer.from('NW-COMMENT') })
    const sizes = readZipDeclaredSizes(buf)
    expect(sizes.get('a.txt')).toBe(5)
  })

  it('UTF-8 标志位不影响解码口径(置位与否都按 UTF-8)', () => {
    const withFlag = rawCentralEntry('中文.txt', { declaredSize: 9, flags: 0x0800 })
    const withoutFlag = rawCentralEntry('中文2.txt', { declaredSize: 10 })
    const sizes = readZipDeclaredSizes(buildRawZip([withFlag, withoutFlag]))
    expect(sizes.get('中文.txt')).toBe(9)
    expect(sizes.get('中文2.txt')).toBe(10)
  })
})

describe('readZipDeclaredSizes —— 非法与损坏输入', () => {
  it('空输入 / 过短输入 → 空 map', () => {
    expect(readZipDeclaredSizes(Buffer.alloc(0)).size).toBe(0)
    expect(readZipDeclaredSizes(Buffer.alloc(10)).size).toBe(0)
  })

  it('随机字节(无 EOCD)→ 空 map', () => {
    const junk = Buffer.alloc(256)
    for (let i = 0; i < junk.length; i++) junk[i] = (i * 37 + 11) & 0xff
    expect(readZipDeclaredSizes(junk).size).toBe(0)
  })

  it('截断的真实 zip(EOCD 被切掉)→ 空 map', async () => {
    const buf = await buildZip({ 'a.txt': 'hello world, a somewhat long payload to truncate' })
    const truncated = buf.subarray(0, buf.length - 30)
    expect(readZipDeclaredSizes(truncated).size).toBe(0)
  })

  it('EOCD 注释长度与实际剩余不符 → 拒绝(不当作 EOCD)', async () => {
    const buf = await buildZip({ 'a.txt': 'hello' })
    const patched = Buffer.from(buf)
    // 真实 EOCD 在末尾 22 字节处,把注释长度改成 5(实际剩余 0)
    patched.writeUInt16LE(5, patched.length - 2)
    expect(readZipDeclaredSizes(patched).size).toBe(0)
  })
})