/**
 * [inc-375] RecoveryBanner i18n completeness guard.
 *
 * The safe-mode banner used to hardcode all user-facing copy in Chinese,
 * leaving en-locale users with an untranslated banner. Copy now lives in
 * the recovery locale namespace (16 keys, zh/en) and the component wires
 * useI18n. This guard keeps the component free of hardcoded CJK text.
 *
 * Industry precedents: microsoft/WSL zh-CN Resources.resw and
 * siyuan-note/siyuan langs/zh-CN.json localize safe-mode copy;
 * anywhere-labs/dsh-desktop keeps locale-aware recovery copy in
 * dsh-plugin-desktop/src/recovery-copy.ts.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const SRC = readFileSync(path.join(ROOT, 'src', 'components', 'common', 'RecoveryBanner.vue'), 'utf8')
const RECOVERY_KEYS = [
  'recovery.safeModeTitle',
  'recovery.safeModeDesc',
  'recovery.uncleanStarts',
  'recovery.lastFailure',
  'recovery.rollbackAction',
  'recovery.openSettings',
  'recovery.restartNormalAction',
  'recovery.restartConfirmMessage',
  'recovery.restartConfirmTitle',
  'recovery.restartConfirmOk',
  'recovery.rollbackConfirmMessage',
  'recovery.rollbackConfirmTitle',
  'recovery.rollbackConfirmOk',
  'recovery.restartFail',
  'recovery.rollbackFail',
  'recovery.rollbackStarting'
]

describe('[inc-375] RecoveryBanner i18n completeness', () => {
  it('component source contains no hardcoded CJK text (canary)', () => {
    const offenders = []
    for (const ch of SRC) {
      const cp = ch.codePointAt(0)
      if (cp >= 0x4e00 && cp <= 0x9fff) offenders.push(ch)
    }
    expect(offenders, 'hardcoded CJK found in RecoveryBanner.vue').toHaveLength(0)
  })

  it('component wires useI18n and every recovery namespace key', () => {
    expect(SRC).toContain('useI18n')
    for (const key of RECOVERY_KEYS) {
      expect(SRC, 'missing recovery key: ' + key).toContain(key)
    }
  })
})