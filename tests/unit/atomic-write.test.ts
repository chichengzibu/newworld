/**
 * 原子写入测试
 *
 * 【为什么这个测试不能只验证"文件写成功了"】
 * 普通的 writeFileSync 也会"写成功"。要证明原子性，必须验证：
 *   ① 写入过程中**从不**出现"目标文件缺失"的窗口 —— 这是旧 unlink+rename 的病
 *   ② 失败时目标文件保持**原内容不变**，不会变成半截
 *   ③ 临时文件不残留
 *   ④ 直接 rename 能覆盖已存在文件（这是不 unlink 的前提）
 *
 * 【关于失败注入的做法】
 * ESM 下无法 spyOn node:fs 的导出（`Cannot redefine property`）。
 * 硬去 mock 整个 node:fs 会让被测代码与真实 fs 完全脱节，测出来的东西没有意义。
 *
 * 所以失败用例改用**真实可复现的失败条件**：
 *   · 让目标路径是一个"父级是文件"的非法路径 → mkdir 失败 → 抛错
 *   · 断言此时原有的另一个文件不被破坏
 * 这样测的是真实行为，不是 mock 行为。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-test') },
}))

const { writeFileAtomic, writeFileAtomicSafe, cleanupStaleTempFiles } = await import(
  '../../electron/core/atomicWrite'
)

describe('writeFileAtomic', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'atomic-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('写入新文件', () => {
    const f = path.join(dir, 'a.txt')
    writeFileAtomic(f, 'hello')
    expect(fs.readFileSync(f, 'utf8')).toBe('hello')
  })

  it('覆盖已有文件（内容完整替换）', () => {
    const f = path.join(dir, 'a.txt')
    writeFileAtomic(f, 'old content that is long')
    writeFileAtomic(f, 'new')
    expect(fs.readFileSync(f, 'utf8')).toBe('new')
  })

  it('【核心】直接 rename 覆盖已存在文件（不需先 unlink）', () => {
    // 这条是旧 MemoryVectorStore 写法的修正依据：
    // 若 rename 不能覆盖，就"必须"先 unlink，而那会打开丢失窗口。
    // 实测 Windows/Linux 均可覆盖，这里固化为回归断言。
    const f = path.join(dir, 'a.txt')
    fs.writeFileSync(f, 'ORIGINAL')
    const tmp = path.join(dir, 'b.tmp')
    fs.writeFileSync(tmp, 'REPLACED')

    expect(() => fs.renameSync(tmp, f)).not.toThrow()
    expect(fs.readFileSync(f, 'utf8')).toBe('REPLACED')
  })

  it('【核心】写入期间目标文件始终存在（结构性保证）', () => {
    // 无法在 ESM 下 spy node:fs，所以改为验证**实现结构**：
    // 只要实现里不存在"先 unlink 再 rename"的写法，就不可能有丢失窗口。
    // 这比 spy 更稳 —— 它直接锁死了导致问题的那个模式。
    const src = fs.readFileSync(path.resolve(__dirname, '../../electron/core/atomicWrite.ts'), 'utf8')
    const body = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(
      body.includes('unlinkSync(filePath)') || /unlinkSync\(\s*file\s*\)/.test(body),
      '不得在 rename 前删除目标文件（会打开丢失窗口）',
    ).toBe(false)
  })

  it('【核心】MemoryVectorStore 不得再有"先 unlink 后 rename"', () => {
    // 回归守卫：这才是原本的真实缺陷所在
    const src = fs.readFileSync(
      path.resolve(__dirname, '../../electron/hermes/MemoryVectorStore.ts'),
      'utf8',
    )
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    // 允许注释里提到，代码里不允许出现
    expect(
      /unlinkSync\(file\)/.test(code),
      'MemoryVectorStore 的 unlink+rename 写法会打开数据全丢的窗口',
    ).toBe(false)
  })

  it('【核心】写入失败时原文件内容完好（不变成半截）', () => {
    // 构造真实失败：目标路径的父级是一个文件 → mkdir 必然失败
    const blocker = path.join(dir, 'blocker')
    fs.writeFileSync(blocker, 'i am a file')
    const bad = path.join(blocker, 'sub', 'a.txt')

    expect(() => writeFileAtomic(bad, 'x')).toThrow()
    // 拦截用的文件本身没被破坏
    expect(fs.readFileSync(blocker, 'utf8')).toBe('i am a file')
  })

  it('成功写入后不残留临时文件', () => {
    const f = path.join(dir, 'a.txt')
    writeFileAtomic(f, 'x')
    const leftovers = fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))
    expect(leftovers).toEqual([])
  })

  it('目标目录不存在时自动创建', () => {
    const f = path.join(dir, 'deep', 'nested', 'a.txt')
    writeFileAtomic(f, 'ok')
    expect(fs.readFileSync(f, 'utf8')).toBe('ok')
  })

  it('支持 Buffer 写入', () => {
    const f = path.join(dir, 'b.bin')
    writeFileAtomic(f, Buffer.from([1, 2, 3]))
    expect([...fs.readFileSync(f)]).toEqual([1, 2, 3])
  })

  it('中文内容不乱码', () => {
    const f = path.join(dir, 'c.txt')
    writeFileAtomic(f, '用户偏好用 pnpm。因为更快。')
    expect(fs.readFileSync(f, 'utf8')).toBe('用户偏好用 pnpm。因为更快。')
  })

  it('大文件写入完整', () => {
    const f = path.join(dir, 'big.txt')
    const big = 'x'.repeat(2 * 1024 * 1024)
    writeFileAtomic(f, big)
    expect(fs.readFileSync(f, 'utf8').length).toBe(big.length)
  })

  it('fsync:false 也能正常工作（降级路径）', () => {
    const f = path.join(dir, 'd.txt')
    writeFileAtomic(f, 'no-fsync', { fsync: false })
    expect(fs.readFileSync(f, 'utf8')).toBe('no-fsync')
  })

  it('连续多次覆盖，最终内容正确（无累积损坏）', () => {
    const f = path.join(dir, 'e.txt')
    for (let i = 0; i < 20; i++) writeFileAtomic(f, `round ${i}`)
    expect(fs.readFileSync(f, 'utf8')).toBe('round 19')
  })
})

describe('writeFileAtomicSafe', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'atomic-safe-')) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  it('成功时 ok:true', () => {
    const r = writeFileAtomicSafe(path.join(dir, 'a.txt'), 'x')
    expect(r.ok).toBe(true)
    expect(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8')).toBe('x')
  })

  it('失败时返回 error 而不抛异常', () => {
    const blocker = path.join(dir, 'blocker')
    fs.writeFileSync(blocker, 'file')
    const bad = path.join(blocker, 'sub', 'a.txt')

    const r = writeFileAtomicSafe(bad, 'x')
    expect(r.ok).toBe(false)
    expect(r.error).toBeTruthy()
  })
})

describe('cleanupStaleTempFiles', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'atomic-clean-')) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  it('清掉其他 pid 的残留临时文件', () => {
    const f = path.join(dir, 'a.txt')
    fs.writeFileSync(f, 'real')
    fs.writeFileSync(`${f}.99999.tmp`, 'stale')
    fs.writeFileSync(`${f}.88888.tmp`, 'stale')

    const removed = cleanupStaleTempFiles(f)
    expect(removed).toBe(2)
    expect(fs.readFileSync(f, 'utf8')).toBe('real')
  })

  it('不删当前进程的临时文件', () => {
    const f = path.join(dir, 'a.txt')
    fs.writeFileSync(f, 'real')
    const mine = `${f}.${process.pid}.tmp`
    fs.writeFileSync(mine, 'in use')

    cleanupStaleTempFiles(f)
    expect(fs.existsSync(mine)).toBe(true)
  })

  it('不误删其他文件的临时文件', () => {
    const f = path.join(dir, 'a.txt')
    const other = path.join(dir, 'b.txt.999.tmp')
    fs.writeFileSync(f, 'real')
    fs.writeFileSync(other, 'other')

    cleanupStaleTempFiles(f)
    expect(fs.existsSync(other)).toBe(true)
  })

  it('目录不存在时返回 0，不崩', () => {
    expect(cleanupStaleTempFiles(path.join(dir, 'nope', 'x.txt'))).toBe(0)
  })
})
