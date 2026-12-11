/**
 * MERGE_HEAD / MERGE_MSG / ORIG_HEAD persistence for the restricted Git runtime.
 *
 * isomorphic-git writes neither MERGE_HEAD nor any other merge-state file, so a
 * conflicted merge would be indistinguishable from a dirty worktree and could
 * not be continued or aborted across separate commands. The runtime therefore
 * persists the canonical git state files itself, using git's own filenames and
 * formats:
 *
 * - MERGE_HEAD: the oid that was merged in
 * - ORIG_HEAD:  the pre-merge oid of the current branch
 * - MERGE_MSG:  the default merge message for `merge --continue`
 *
 * Reads fail closed on corruption. MERGE_MSG and ORIG_HEAD are written first
 * and MERGE_HEAD last, so the presence of MERGE_HEAD always means the state
 * files are complete.
 */
import fs from 'node:fs'
import path from 'node:path'

export interface MergeState {
  /** pre-merge oid of the current branch ('' when ORIG_HEAD is absent) */
  ourOid: string
  /** oid that was merged in (from MERGE_HEAD) */
  theirOid: string
  /** default merge message (MERGE_MSG), trimmed, or null when absent/empty */
  message: string | null
}

export type MergeStateFileName = 'MERGE_HEAD' | 'MERGE_MSG' | 'ORIG_HEAD'

const OID_PATTERN = /^[0-9a-f]{40}$/i

export function mergeStatePath(repoDir: string, name: MergeStateFileName): string {
  return path.join(repoDir, '.git', name)
}

function readOidFile(file: string, label: string): string {
  const raw = fs.readFileSync(file, 'utf8').trim()
  const oid = raw.split(/\s+/)[0] ?? ''
  if (!OID_PATTERN.test(oid)) {
    throw new Error(
      `.git/${label} is corrupted; expected a 40-character oid but found '${raw.slice(0, 64)}'`,
    )
  }
  return oid.toLowerCase()
}

/**
 * Returns the persisted merge state, or null when no merge is in progress
 * (MERGE_HEAD absent). Throws when a state file exists but is corrupted.
 */
export function readMergeState(repoDir: string): MergeState | null {
  const headPath = mergeStatePath(repoDir, 'MERGE_HEAD')
  if (!fs.existsSync(headPath)) return null
  const theirOid = readOidFile(headPath, 'MERGE_HEAD')
  const origPath = mergeStatePath(repoDir, 'ORIG_HEAD')
  const ourOid = fs.existsSync(origPath) ? readOidFile(origPath, 'ORIG_HEAD') : ''
  const msgPath = mergeStatePath(repoDir, 'MERGE_MSG')
  let message: string | null = null
  if (fs.existsSync(msgPath)) {
    const trimmed = fs.readFileSync(msgPath, 'utf8').replace(/\r\n/g, '\n').trim()
    if (trimmed.length > 0) message = trimmed
  }
  return { ourOid, theirOid, message }
}

export function writeMergeState(
  repoDir: string,
  state: { ourOid: string; theirOid: string; message: string },
): void {
  if (!OID_PATTERN.test(state.ourOid) || !OID_PATTERN.test(state.theirOid)) {
    throw new Error('refusing to persist merge state with an invalid oid')
  }
  const message = state.message.replace(/\r\n/g, '\n').trim()
  fs.writeFileSync(mergeStatePath(repoDir, 'MERGE_MSG'), `${message}\n`, 'utf8')
  fs.writeFileSync(mergeStatePath(repoDir, 'ORIG_HEAD'), `${state.ourOid}\n`, 'utf8')
  // MERGE_HEAD last: every reader treats its presence as "state is complete".
  fs.writeFileSync(mergeStatePath(repoDir, 'MERGE_HEAD'), `${state.theirOid}\n`, 'utf8')
}

/** Removes all three state files; missing files are not an error. */
export function clearMergeState(repoDir: string): void {
  for (const name of ['MERGE_HEAD', 'MERGE_MSG', 'ORIG_HEAD'] as const) {
    try {
      fs.unlinkSync(mergeStatePath(repoDir, name))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
}