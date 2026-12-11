import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import {
  GitIndexParseError,
  parseUnmergedIndexEntries,
} from '../../electron/sandbox/gitIndexUnmerged'
import { runGitRuntime } from '../../electron/sandbox/gitRuntime'

interface SyntheticEntry {
  filepath: string
  stage: number
  extended?: boolean
}

function buildEntry(entry: SyntheticEntry): Buffer {
  const fixed = Buffer.alloc(62)
  let flags = (entry.stage << 12) & 0x3000
  if (entry.extended) flags |= 0x4000
  flags |= entry.filepath.length & 0x0fff
  fixed.writeUInt16BE(flags, 60)
  const extended = entry.extended ? Buffer.alloc(2) : Buffer.alloc(0)
  const payload = Buffer.concat([
    fixed,
    extended,
    Buffer.from(entry.filepath, 'utf8'),
    Buffer.from([0]),
  ])
  // The parser counts the NUL terminator as the first padding byte and
  // requires (nulPos + padding) to be a multiple of 8, padding in 1..8.
  const nulPos = payload.length - 1
  let padding = 8 - (nulPos % 8)
  if (padding === 0) padding = 8
  return Buffer.concat([payload, Buffer.alloc(padding - 1)])
}

function buildIndex(entries: SyntheticEntry[], version = 2): Buffer {
  const header = Buffer.alloc(12)
  header.write('DIRC', 0, 'ascii')
  header.writeUInt32BE(version, 4)
  header.writeUInt32BE(entries.length, 8)
  const body = Buffer.concat([header, ...entries.map(buildEntry)])
  const checksum = createHash('sha1').update(body).digest()
  return Buffer.concat([body, checksum])
}

describe('git index unmerged-entry parser', () => {
  const roots: string[] = []

  afterEach(() => {
    for (const root of roots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  function workspace(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-git-index-'))
    roots.push(root)
    return root
  }

  it('returns no entries for a clean index', () => {
    const index = buildIndex([
      { filepath: 'a.txt', stage: 0 },
      { filepath: 'dir/b.txt', stage: 0 },
    ])
    expect(parseUnmergedIndexEntries(index)).toEqual([])
  })

  it('groups and sorts stages per conflicted path', () => {
    const index = buildIndex([
      { filepath: 'zeta.txt', stage: 2 },
      { filepath: 'clean.txt', stage: 0 },
      { filepath: 'zeta.txt', stage: 1 },
      { filepath: 'alpha.txt', stage: 3 },
      { filepath: 'zeta.txt', stage: 3 },
      { filepath: 'alpha.txt', stage: 2 },
    ])
    expect(parseUnmergedIndexEntries(index)).toEqual([
      { filepath: 'alpha.txt', stages: [2, 3] },
      { filepath: 'zeta.txt', stages: [1, 2, 3] },
    ])
  })

  it('distinguishes deleted-by-us and deleted-by-theirs stage sets', () => {
    const index = buildIndex([
      { filepath: 'du.txt', stage: 1 },
      { filepath: 'du.txt', stage: 3 },
      { filepath: 'ud.txt', stage: 1 },
      { filepath: 'ud.txt', stage: 2 },
    ])
    expect(parseUnmergedIndexEntries(index)).toEqual([
      { filepath: 'du.txt', stages: [1, 3] },
      { filepath: 'ud.txt', stages: [1, 2] },
    ])
  })

  it('skips the two extended-flag bytes when the extended bit is set', () => {
    const index = buildIndex([
      { filepath: 'extended.txt', stage: 2, extended: true },
      { filepath: 'plain.txt', stage: 3 },
      { filepath: 'extended.txt', stage: 3 },
    ])
    expect(parseUnmergedIndexEntries(index)).toEqual([
      { filepath: 'extended.txt', stages: [2, 3] },
      { filepath: 'plain.txt', stages: [3] },
    ])
  })

  it('parses an index with no entries', () => {
    expect(parseUnmergedIndexEntries(buildIndex([]))).toEqual([])
  })

  it('rejects a bad magic', () => {
    const index = buildIndex([{ filepath: 'a.txt', stage: 2 }])
    index.write('XXXX', 0, 'ascii')
    expect(() => parseUnmergedIndexEntries(index)).toThrow(GitIndexParseError)
    expect(() => parseUnmergedIndexEntries(index)).toThrow(/invalid magic/)
  })

  it('rejects an unsupported version', () => {
    const index = buildIndex([{ filepath: 'a.txt', stage: 2 }], 4)
    expect(() => parseUnmergedIndexEntries(index)).toThrow(/unsupported git index version: 4/)
  })

  it('rejects a checksum mismatch', () => {
    const index = buildIndex([{ filepath: 'a.txt', stage: 2 }])
    index[index.length - 1] ^= 0xff
    expect(() => parseUnmergedIndexEntries(index)).toThrow(/checksum mismatch/)
  })

  it('rejects truncated buffers', () => {
    const index = buildIndex([{ filepath: 'a.txt', stage: 2 }])
    expect(() => parseUnmergedIndexEntries(index.subarray(0, 20))).toThrow(/truncated/)

    // Valid checksum and capacity, but the second entry is cut mid-flight.
    const header = Buffer.alloc(12)
    header.write('DIRC', 0, 'ascii')
    header.writeUInt32BE(2, 4)
    header.writeUInt32BE(2, 8)
    const shortBody = Buffer.concat([header, buildEntry({ filepath: 'a.txt', stage: 2 }), Buffer.alloc(61)])
    const shortIndex = Buffer.concat([
      shortBody,
      createHash('sha1').update(shortBody).digest(),
    ])
    expect(() => parseUnmergedIndexEntries(shortIndex)).toThrow(/truncated inside an entry/)

    // Valid checksum, but the entry padding runs past the body.
    const oneEntry = Buffer.alloc(12)
    oneEntry.write('DIRC', 0, 'ascii')
    oneEntry.writeUInt32BE(2, 4)
    oneEntry.writeUInt32BE(1, 8)
    const fixed = Buffer.alloc(62)
    fixed.writeUInt16BE((2 << 12) | 'a.txt'.length, 60)
    const noPadBody = Buffer.concat([oneEntry, fixed, Buffer.from('a.txt\u0000')])
    const noPadIndex = Buffer.concat([
      noPadBody,
      createHash('sha1').update(noPadBody).digest(),
    ])
    expect(() => parseUnmergedIndexEntries(noPadIndex)).toThrow(/truncated in entry padding/)
  })

  it('rejects an entry count beyond the buffer capacity', () => {
    const body = Buffer.alloc(12)
    body.write('DIRC', 0, 'ascii')
    body.writeUInt32BE(2, 4)
    body.writeUInt32BE(100, 8)
    const index = Buffer.concat([body, createHash('sha1').update(body).digest()])
    expect(() => parseUnmergedIndexEntries(index)).toThrow(/entry count exceeds the buffer capacity/)
  })

  it('rejects unsafe paths and empty paths', () => {
    const unsafe = buildIndex([{ filepath: '../escape.txt', stage: 2 }])
    expect(() => parseUnmergedIndexEntries(unsafe)).toThrow(/unsafe path/)

    const header = Buffer.alloc(12)
    header.write('DIRC', 0, 'ascii')
    header.writeUInt32BE(2, 4)
    header.writeUInt32BE(1, 8)
    const fixed = Buffer.alloc(62)
    fixed.writeUInt16BE(2 << 12, 60)
    const emptyBody = Buffer.concat([header, fixed, Buffer.from([0, 0, 0, 0, 0, 0, 0, 0])])
    const emptyIndex = Buffer.concat([
      emptyBody,
      createHash('sha1').update(emptyBody).digest(),
    ])
    expect(() => parseUnmergedIndexEntries(emptyIndex)).toThrow(/empty path/)
  })

  it('parses the on-disk index of a real conflicted repository', async () => {
    const root = workspace()
    fs.writeFileSync(path.join(root, 'shared.txt'), 'base')
    expect((await runGitRuntime(['init', '-b', 'main'], { cwd: root })).exitCode).toBe(0)
    await runGitRuntime(['config', 'user.name', 'Index Test'], { cwd: root })
    await runGitRuntime(['config', 'user.email', 'index@example.test'], { cwd: root })
    await runGitRuntime(['add', '.'], { cwd: root })
    await runGitRuntime(['commit', '-m', 'base'], { cwd: root })
    await runGitRuntime(['branch', 'feature'], { cwd: root })

    fs.writeFileSync(path.join(root, 'shared.txt'), 'main-side')
    await runGitRuntime(['add', 'shared.txt'], { cwd: root })
    await runGitRuntime(['commit', '-m', 'main'], { cwd: root })
    await runGitRuntime(['checkout', 'feature'], { cwd: root })
    fs.writeFileSync(path.join(root, 'shared.txt'), 'feature-side')
    await runGitRuntime(['add', 'shared.txt'], { cwd: root })
    await runGitRuntime(['commit', '-m', 'feature'], { cwd: root })
    await runGitRuntime(['checkout', 'main'], { cwd: root })

    const merged = await runGitRuntime(['merge', 'feature'], { cwd: root })
    expect(merged.exitCode).toBe(1)

    const index = fs.readFileSync(path.join(root, '.git', 'index'))
    expect(parseUnmergedIndexEntries(index)).toEqual([
      { filepath: 'shared.txt', stages: [1, 2, 3] },
    ])
  })
})