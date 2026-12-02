/**
 * 原子写入（Atomic Write）
 * ═══════════════════════════════════════════════════════════════
 * 【要解决什么】
 *
 * `fs.writeFileSync(path, data)` 是**就地覆盖**：它先截断文件，再写新内容。
 * 如果进程在"截断完成、新内容写了一半"这个瞬间被强杀（用户关窗口、
 * 任务管理器结束进程、断电、BSOD），文件就变成半截内容 ——
 * 而且原内容已经没了，无法恢复。
 *
 * 对 MEMORY.md / SKILL.md / 配置文件这类**整文件重写**的场景，这是真实风险：
 *   · MEMORY.md 每 2 小时被 curate() 整篇重写
 *   · SKILL.md 每次技能修订整篇重写
 *   · 记忆向量缓存每次持久化整篇重写
 *
 * 【怎么做】
 *
 *   写 `<file>.tmp` → fsync → rename 到目标路径
 *
 * `rename` 在同一文件系统上是原子操作（POSIX rename(2) 与 Windows
 * MoveFileEx with MOVEFILE_REPLACE_EXISTING 都保证）。所以读者要么看到
 * 完整的旧内容，要么看到完整的新内容，不存在中间态。
 *
 * 【一个必须纠正的旧写法】
 *
 * MemoryVectorStore 此前的做法是：
 *     if (exists(file)) fs.unlinkSync(file)   // ← 危险
 *     fs.renameSync(tmp, file)
 *
 * 这个"先删后改名"是错的 —— 在 unlink 与 rename 之间文件**不存在**，
 * 此刻崩溃等于数据全丢，比就地覆盖更糟。
 *
 * 实测（Windows 10 19045 / Node 20）：`fs.renameSync(tmp, existing)`
 * **可以直接覆盖已存在的目标**，不需要先删。所以正确写法就是直接 rename。
 *
 * 【为什么不也做 fsync 目录】
 * POSIX 上严格讲还要 fsync 父目录才能保证 rename 落盘。但 Node 没有
 * 直接打开目录 fd 的稳定跨平台 API（Windows 上根本不能对目录 fsync）。
 * 权衡：文件级 fsync 已经挡住了"内容半截"这个主要风险，
 * 目录项丢失只影响"最后一次重命名是否可见"，退化后最坏是回到上一个完整版本
 * —— 仍是完整文件。所以不做，并在注释里说明原因，而不是假装做了。
 */

import * as fs from 'node:fs'
import * as path from 'node:path'

export interface AtomicWriteOptions {
  /** 写入编码，默认 utf8 */
  encoding?: BufferEncoding
  /** 是否尝试 fsync，默认 true（挡"内容半截"）。传 false 可提速，但降低保证 */
  fsync?: boolean
}

/**
 * 原子写入文本文件。
 *
 * @returns 实际写入的字节数
 * @throws 写临时文件或 rename 失败时抛出（调用方自行决定降级策略）
 */
export function writeFileAtomic(
  filePath: string,
  data: string | Buffer,
  opts: AtomicWriteOptions = {},
): void {
  const encoding = opts.encoding ?? 'utf8'
  const dir = path.dirname(filePath)

  // 目标目录可能还不存在（首次创建记忆文件时常见）
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })

  // 临时文件名带上 pid，避免同目录下多个写入者互踩（虽然当前是单进程，
  // 但留在同名前缀上成本几乎为零，且能避免"上次崩溃残留的 .tmp"被误用）
  const tmp = `${filePath}.${process.pid}.tmp`

  let fd: number | null = null
  try {
    fd = fs.openSync(tmp, 'w')
    fs.writeFileSync(fd, data, { encoding: typeof data === 'string' ? encoding : undefined })

    // fsync 把内核缓冲区刷到磁盘 —— 没有这一步，rename 只保证"目录项原子"，
    // 不保证"内容已经落到盘上"，掉电仍可能拿到空文件。
    if (opts.fsync !== false) {
      try {
        fs.fsyncSync(fd)
      } catch {
        // 某些文件系统（如部分网络盘、FAT）不支持 fsync，忽略即可 ——
        // 此时退化为"仅 rename 原子"，仍比就地覆盖安全
      }
    }
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        /* 关闭失败不影响后续 rename */
      }
    }
  }

  try {
    // 【关键】直接 rename 覆盖，**不要**先 unlink。
    // 实测 Windows / Linux 均可直接覆盖已存在目标。
    fs.renameSync(tmp, filePath)
  } catch (e) {
    // rename 失败（极少数情况：目标被占用、跨设备等）→ 清理临时文件，把错误抛给调用方
    try {
      fs.unlinkSync(tmp)
    } catch {
      /* 清理失败就算了，不能让清理异常盖住真实错误 */
    }
    throw e
  }
}

/**
 * 原子写入 + 失败降级。
 *
 * 【什么时候用这个】调用点明确"写不进去也不能让主流程崩"的场景，
 * 例如日志、审计、可选缓存。
 *
 * 【什么时候不要用】数据是唯一副本（如用户记忆）时，**应该用
 * writeFileAtomic 并处理异常**，而不是静默降级 —— 静默失败会让用户
 * 以为存下来了，实际没有。
 */
export function writeFileAtomicSafe(
  filePath: string,
  data: string | Buffer,
  opts: AtomicWriteOptions = {},
): { ok: boolean; error?: string } {
  try {
    writeFileAtomic(filePath, data, opts)
    return { ok: true }
  } catch (e) {
    return { ok: false, error: String(e) }
  }
}

/**
 * 清理某文件遗留的临时文件（进程崩溃后可能残留 `.pid.tmp`）。
 *
 * 只在启动时对已知的关键文件调用一次即可，不要频繁扫目录。
 */
export function cleanupStaleTempFiles(filePath: string): number {
  const dir = path.dirname(filePath)
  const base = path.basename(filePath)
  let removed = 0
  try {
    if (!fs.existsSync(dir)) return 0
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith(`${base}.`) || !name.endsWith('.tmp')) continue
      // 跳过当前进程正在用的
      if (name === `${base}.${process.pid}.tmp`) continue
      try {
        fs.unlinkSync(path.join(dir, name))
        removed += 1
      } catch {
        /* 删不掉可能是别的进程在用，忽略 */
      }
    }
  } catch {
    /* 目录读不到就算了 */
  }
  return removed
}
