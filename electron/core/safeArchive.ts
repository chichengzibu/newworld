/**
 * New World — 压缩包安全解压机制(单一真源)
 *
 * 技能 ZIP 导入与插件 ZIP 安装共用,保证安全防线不在两处漂移:
 *   · zip-slip 防御:拒绝空路径 / NUL / 绝对路径 / 盘符 / `..` 越界,
 *     解析后再做 root 包含校验;
 *   · 符号链接识别(unixPermissions mode),由调用方决定措辞与处置;
 *   · 流式解压,单文件与总量双预算,不落超限内容;
 *   · 不覆盖写(flags: 'wx' + 0o600),写失败尽力清理目标文件。
 *
 * 领域预算(压缩包大小 / 条目数 / 单文件 / 总量)由调用方持有并传入,
 * 本模块只实现通用机制。
 */
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { Readable } from 'node:stream'

export interface ArchiveEntryLike {
  unsafeOriginalName?: string
  unixPermissions: number | string | null
  nodeStream(type?: 'nodebuffer'): Readable
}

/** 条目路径规范化:拒绝不安全形态,返回 posix 相对路径 */
export function normalizeArchiveEntryPath(value: string): string {
  const raw = String(value ?? '').trim().replace(/\\/g, '/').replace(/^\.\/+/, '')
  if (
    !raw
    || raw.includes('\0')
    || raw.startsWith('/')
    || path.win32.isAbsolute(raw)
    || /^[a-zA-Z]:/.test(raw)
  ) {
    throw new Error(`压缩包条目包含不安全路径: ${String(value).slice(0, 160)}`)
  }
  const normalized = path.posix.normalize(raw)
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    throw new Error(`压缩包条目路径越界: ${String(value).slice(0, 160)}`)
  }
  return normalized
}

/** 把规范化后的相对路径解析到 root 内;越界即抛 */
export function resolveArchiveEntryPath(root: string, relativePath: string): string {
  const resolvedRoot = path.resolve(root)
  const resolved = path.resolve(root, relativePath.split('/').join(path.sep))
  if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`压缩包条目路径越界: ${relativePath}`)
  }
  return resolved
}

/** unixPermissions mode 是否为符号链接 */
export function hasSymlinkArchiveEntry(entry: ArchiveEntryLike): boolean {
  const raw = entry.unixPermissions
  if (raw === null || raw === undefined || raw === '') return false
  const mode = typeof raw === 'string' ? parseInt(raw, 8) : raw
  return Number.isFinite(mode) && (mode & 0o170000) === 0o120000
}

export interface ArchiveEntryLimits {
  /** 单文件解压字节上限 */
  maxEntryBytes: number
  /** 整包解压总量字节上限 */
  maxTotalBytes: number
}

/**
 * 流式解压单个条目到 destination。
 * 超过单文件或总量预算即中止并清理已写内容;返回实际写入字节数。
 */
export async function extractArchiveEntry(
  entry: ArchiveEntryLike,
  destination: string,
  remainingTotalBytes: number,
  limits: ArchiveEntryLimits,
): Promise<number> {
  return new Promise((resolve, reject) => {
    let settled = false
    let entryBytes = 0
    const stream = entry.nodeStream('nodebuffer')
    const output = fs.createWriteStream(destination, { flags: 'wx', mode: 0o600 })

    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      stream.destroy()
      // 【inc-192】清理改为「立即尽力 + close 时再扫」:写入流可能尚未完成 open,rm 先于
      // 文件创建会留下孤儿文件(D2 竞态实测);destroy 回调在 open 完成前不可靠(实测不回调),
      // 而 close 事件必在 fd 释放(或确定未获取)后触发,在那里补扫使清理是确定性的。
      // 调用方临时目录的整目录清扫仍是最终兜底(双层清理)。
      const rmBestEffort = (): void => {
        try { fs.rmSync(destination, { force: true }) } catch { /* best effort */ }
      }
      rmBestEffort()
      output.once('close', rmBestEffort)
      output.destroy()
      reject(error)
    }

    stream.on('data', (chunk: Buffer | string) => {
      if (settled) return
      entryBytes += Buffer.byteLength(chunk)
      if (entryBytes > limits.maxEntryBytes) {
        fail(new Error(`压缩包单文件超过 ${limits.maxEntryBytes} bytes 上限`))
        return
      }
      if (entryBytes > remainingTotalBytes) {
        fail(new Error(`压缩包解压总量超过 ${limits.maxTotalBytes} bytes 上限`))
      }
    })
    stream.on('error', fail)
    output.on('error', fail)
    output.on('finish', () => {
      if (settled) return
      settled = true
      resolve(entryBytes)
    })
    stream.pipe(output)
  })
}
