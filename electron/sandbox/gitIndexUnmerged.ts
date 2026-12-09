/**
 * Pure reader for unmerged (conflicted) entries in a git index (DIRC) file.
 *
 * The restricted Git runtime needs to answer "which paths are still conflicted?"
 * for `git status` and for the merge --continue / merge --abort guards.
 * isomorphic-git keeps the unmerged stage set in memory but exposes no public
 * reader, so this module parses the on-disk index directly:
 *
 * - header: 'DIRC' magic, version (v2/v3 only), entry count
 * - per entry: 62 fixed bytes (times, dev/ino, mode, uid/gid, size, 20-byte
 *   oid, 16-bit flags), optional 2-byte extended flags (v3), NUL-terminated
 *   path, then 1-8 NUL padding bytes so each entry ends on an 8-byte boundary
 *   measured from the header
 * - trailer: SHA-1 checksum over all preceding bytes
 *
 * Only the path and the stage bits matter here: stage 1 is the merge base,
 * stage 2 "ours", stage 3 "theirs". A path with any non-zero stage is unmerged.
 * Bad magic, unsupported version, checksum mismatch, truncation and `..`
 * paths all fail closed, mirroring isomorphic-git's own index validation.
 */
import { createHash } from 'node:crypto'

export interface UnmergedIndexEntry {
  /** repository-relative path, '/'-separated, exactly as stored in the index */
  filepath: string
  /** conflict stages present for this path, sorted: 1=base, 2=ours, 3=theirs */
  stages: number[]
}

export class GitIndexParseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GitIndexParseError'
  }
}

const HEADER_LENGTH = 12
const CHECKSUM_LENGTH = 20
const ENTRY_FIXED_LENGTH = 62
const FLAGS_OFFSET = 60
const EXTENDED_FLAGS_BIT = 0b0100000000000000
const STAGE_MASK = 0b0011000000000000

export function parseUnmergedIndexEntries(indexBuffer: Buffer): UnmergedIndexEntry[] {
  if (indexBuffer.length < HEADER_LENGTH + CHECKSUM_LENGTH) {
    throw new GitIndexParseError('git index is truncated')
  }
  if (indexBuffer.toString('utf8', 0, 4) !== 'DIRC') {
    throw new GitIndexParseError('git index has invalid magic; the index file is not a DIRC file')
  }
  const bodyEnd = indexBuffer.length - CHECKSUM_LENGTH
  const claimed = indexBuffer.subarray(bodyEnd).toString('hex')
  const computed = createHash('sha1').update(indexBuffer.subarray(0, bodyEnd)).digest('hex')
  if (claimed !== computed) {
    throw new GitIndexParseError('git index checksum mismatch; the index file is corrupted')
  }
  const version = indexBuffer.readUInt32BE(4)
  if (version !== 2 && version !== 3) {
    throw new GitIndexParseError(
      `unsupported git index version: ${version}; only v2/v3 are readable`,
    )
  }
  const entryCount = indexBuffer.readUInt32BE(8)
  if (entryCount > Math.floor((bodyEnd - HEADER_LENGTH) / ENTRY_FIXED_LENGTH)) {
    throw new GitIndexParseError('git index entry count exceeds the buffer capacity')
  }

  const stagesByPath = new Map<string, number[]>()
  let offset = HEADER_LENGTH
  for (let entryIndex = 0; entryIndex < entryCount; entryIndex++) {
    if (offset + ENTRY_FIXED_LENGTH > bodyEnd) {
      throw new GitIndexParseError('git index is truncated inside an entry')
    }
    const flags = indexBuffer.readUInt16BE(offset + FLAGS_OFFSET)
    offset += ENTRY_FIXED_LENGTH
    if ((flags & EXTENDED_FLAGS_BIT) !== 0) {
      offset += 2 // v3 extended flags sit between the fixed part and the path
    }
    const pathStart = offset
    if (indexBuffer[pathStart] === 0) {
      throw new GitIndexParseError('git index entry has an empty path')
    }
    const pathEnd = indexBuffer.indexOf(0, pathStart + 1)
    if (pathEnd < 0 || pathEnd <= pathStart) {
      throw new GitIndexParseError('git index entry has no NUL path terminator')
    }
    const filepath = indexBuffer.toString('utf8', pathStart, pathEnd)
    if (filepath.includes('../') || filepath.includes('..\\')) {
      throw new GitIndexParseError(`git index contains an unsafe path: ${filepath}`)
    }
    offset = pathEnd
    // 1-8 NUL padding bytes bring each entry to an 8-byte boundary from the header
    let padding = 8 - ((offset - HEADER_LENGTH) % 8)
    if (padding === 0) padding = 8
    if (offset + padding > bodyEnd) {
      throw new GitIndexParseError('git index is truncated in entry padding')
    }
    for (let pad = 0; pad < padding; pad++) {
      if (indexBuffer[offset + pad] !== 0) {
        throw new GitIndexParseError('git index padding is not NUL; the index file is corrupted')
      }
    }
    offset += padding

    const stage = (flags & STAGE_MASK) >> 12
    if (stage !== 0) {
      const stages = stagesByPath.get(filepath)
      if (stages) stages.push(stage)
      else stagesByPath.set(filepath, [stage])
    }
  }

  const entries: UnmergedIndexEntry[] = []
  stagesByPath.forEach((stages, filepath) => {
    entries.push({ filepath, stages: stages.sort((left, right) => left - right) })
  })
  entries.sort((left, right) =>
    left.filepath < right.filepath ? -1 : left.filepath > right.filepath ? 1 : 0,
  )
  return entries
}