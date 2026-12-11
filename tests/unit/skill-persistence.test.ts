import { beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { safeStorage } from 'electron'
import { TEST_USER_DATA } from './test-host'

import { SkillSigner } from '../../electron/skill/SkillSigner'
import { SkillVersioning } from '../../electron/skill/SkillVersioning'

describe('skill signature and version persistence', () => {
  beforeEach(() => {
    SkillSigner.resetInstance()
    SkillVersioning.resetInstance()
  })

  it('verifies a signature after rebuilding the signer singleton', () => {
    const content = '# skill\nversion: 1.0.0\n'
    const signer = SkillSigner.getInstance()
    signer.sign('persisted-skill', content)

    SkillSigner.resetInstance()
    const reloaded = SkillSigner.getInstance()
    expect(reloaded.verify('persisted-skill', content)).toBe(true)
    expect(reloaded.verify('persisted-skill', `${content}tampered`)).toBe(false)
    expect(existsSync(join(TEST_USER_DATA, 'skill-signatures.json'))).toBe(true)
  })

  it('restores version history and continues the semantic version sequence', () => {
    const versions = SkillVersioning.getInstance()
    const first = versions.record('persisted-version-skill', 'first')
    expect(first.version).toBe('1.0.0')

    SkillVersioning.resetInstance()
    const reloaded = SkillVersioning.getInstance()
    expect(reloaded.latest('persisted-version-skill')?.version).toBe('1.0.0')
    expect(reloaded.record('persisted-version-skill', 'second').version).toBe('1.0.1')
  })

  it('keeps signature verification working when safeStorage is unavailable', () => {
    vi.spyOn(safeStorage, 'isEncryptionAvailable').mockReturnValue(false)
    rmSync(join(TEST_USER_DATA, 'skill-signer-key.json'), { force: true })
    rmSync(join(TEST_USER_DATA, 'skill-signatures.json'), { force: true })
    SkillSigner.resetInstance()
    const content = '# plaintext-fallback\n'
    SkillSigner.getInstance().sign('plaintext-fallback-skill', content)

    SkillSigner.resetInstance()
    expect(SkillSigner.getInstance().verify('plaintext-fallback-skill', content)).toBe(true)
  })

  it('protects a future-schema version file from overwrite', () => {
    const filePath = join(TEST_USER_DATA, 'skill-versions.json')
    const future = JSON.stringify({ schemaVersion: 2, versions: {} })
    writeFileSync(filePath, future)

    SkillVersioning.resetInstance()
    const versions = SkillVersioning.getInstance()
    expect(() => versions.record('future-skill', 'content')).toThrow('更高版本')
    expect(readFileSync(filePath, 'utf-8')).toBe(future)
  })
})
