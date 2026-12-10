// @vitest-environment node
/**
 * core/safeArchive 对抗矩阵(inc-192,第三方档案导入面)
 * ═══════════════════════════════════════════════════════════════
 * 【钉住什么】safeArchive 是技能包与插件包共用的解压守卫(插件域口径另见
 * plugin-installer.test.ts)。压缩包是第三方可写内容 —— 恶意技能包可以携带:
 *   · 路径穿越条目(../、绝对路径、盘符、NUL 字节)→ zip-slip 写任意位置
 *   · 符号链接条目 → 解压成任意文件读写的跳板
 *   · 压缩炸弹(单文件/总量远超预算)→ 内存/磁盘耗尽
 * 本矩阵在单元级钉住守卫函数本身;导入链全链路口径(JSZip → normalize →
 * resolve → 预算解压)另在 skill-import-hardening.test.ts 钉住。
 *
 * 【诚实边界】JSZip 无法生成符号链接条目(unixPermissions 不随 generate 持久化),
 * 符号链接防御以 hasSymlinkArchiveEntry 单元级钉住为准;导入链接线与其
 * normalize/resolve 是同一条三重检查路径(代码评审口径)。语义级威胁(技能正文
 * 内的恶意内容)另属一题(目录表面 6 / 总账 #2)。
 */
import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { Readable } from 'node:stream'
import {
  normalizeArchiveEntryPath,
  resolveArchiveEntryPath,
  hasSymlinkArchiveEntry,
  extractArchiveEntry,
  type ArchiveEntryLike,
} from '../../electron/core/safeArchive'

/** 构造按固定内容块推送的假压缩包条目 */
function fakeEntry(chunks: Buffer[]): ArchiveEntryLike {
  return {
    unixPermissions: null,
    nodeStream: () => {
      let i = 0
      const r = new Readable({
        read() {
          if (i < chunks.length) r.push(chunks[i++])
          else r.push(null)
        },
      })
      return r
    },
  }
}

/** hasSymlinkArchiveEntry 只读 unixPermissions,nodeStream 占位即可 */
function entryWithPerms(unixPermissions: number | string | null): ArchiveEntryLike {
  return { unixPermissions, nodeStream: () => new Readable() } as unknown as ArchiveEntryLike
}

describe('A. normalizeArchiveEntryPath: 路径规范化与拒绝', () => {
  it('A1. 穿越/绝对路径/盘符/NUL 全部拒绝,正常路径规范化', () => {
    expect(() => normalizeArchiveEntryPath('../x')).toThrow('路径越界')
    expect(() => normalizeArchiveEntryPath('..')).toThrow('路径越界')
    expect(() => normalizeArchiveEntryPath('a/../../x')).toThrow('路径越界')
    expect(() => normalizeArchiveEntryPath('/abs/x')).toThrow('不安全路径')
    expect(() => normalizeArchiveEntryPath('C:\\evil\\x')).toThrow('不安全路径')
    expect(() => normalizeArchiveEntryPath('nul\0x')).toThrow('不安全路径')
    expect(normalizeArchiveEntryPath('./a/./b.txt')).toBe('a/b.txt')
    expect(normalizeArchiveEntryPath('a\\b.txt')).toBe('a/b.txt')
    expect(normalizeArchiveEntryPath('a/b.txt')).toBe('a/b.txt')
  })
})

describe('B. resolveArchiveEntryPath: 根包含校验', () => {
  it('B1. 相对路径留在 root 内,穿越即拒绝(纵深防御)', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-safe-archive-'))
    try {
      expect(resolveArchiveEntryPath(root, 'a/b.txt')).toBe(path.resolve(root, 'a', 'b.txt'))
      expect(() => resolveArchiveEntryPath(root, '../evil')).toThrow('路径越界')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('C. hasSymlinkArchiveEntry: 符号链接识别', () => {
  it('C1. 符号链接 mode(数值/字符串八进制)判真,普通文件/目录/null/空串判假', () => {
    expect(hasSymlinkArchiveEntry(entryWithPerms(0o120777))).toBe(true)
    expect(hasSymlinkArchiveEntry(entryWithPerms(0o120644))).toBe(true)
    expect(hasSymlinkArchiveEntry(entryWithPerms('120777'))).toBe(true)
    expect(hasSymlinkArchiveEntry(entryWithPerms(0o100644))).toBe(false)
    expect(hasSymlinkArchiveEntry(entryWithPerms(0o040755))).toBe(false)
    expect(hasSymlinkArchiveEntry(entryWithPerms(null))).toBe(false)
    expect(hasSymlinkArchiveEntry(entryWithPerms(''))).toBe(false)
  })
})

describe('D. extractArchiveEntry: 预算与清理', () => {
  it('D1. 单文件预算超限中止并清理已写内容', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-safe-archive-'))
    const dest = path.join(dir, 'big.bin')
    try {
      await expect(
        extractArchiveEntry(fakeEntry([Buffer.from('x'.repeat(20))]), dest, 1000, {
          maxEntryBytes: 10,
          maxTotalBytes: 1000,
        }),
      ).rejects.toThrow('单文件超过')
      await new Promise((r) => setTimeout(r, 50))
      expect(fs.existsSync(dest)).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('D2. 解压总量预算超限中止并清理', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-safe-archive-'))
    const dest = path.join(dir, 'total.bin')
    try {
      await expect(
        extractArchiveEntry(fakeEntry([Buffer.from('y'.repeat(20))]), dest, 10, {
          maxEntryBytes: 1000,
          maxTotalBytes: 1000,
        }),
      ).rejects.toThrow('解压总量超过')
      await new Promise((r) => setTimeout(r, 50))
      expect(fs.existsSync(dest)).toBe(false)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('D3. 正常内容完整写入并返回字节数', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-safe-archive-'))
    const dest = path.join(dir, 'ok.bin')
    try {
      const written = await extractArchiveEntry(
        fakeEntry([Buffer.from('hello safeArchive')]),
        dest,
        1000,
        { maxEntryBytes: 1000, maxTotalBytes: 1000 },
      )
      expect(written).toBe(Buffer.byteLength('hello safeArchive'))
      expect(fs.readFileSync(dest, 'utf-8')).toBe('hello safeArchive')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
