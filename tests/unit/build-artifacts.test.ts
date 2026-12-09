// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  readBuildOutput,
  resolveBuildArtifact,
} from '../../scripts/lib/build-artifacts.mjs'

const roots: string[] = []

function makeRoot() {
  const root = mkdtempSync(path.join(tmpdir(), 'nw-build-artifacts-'))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('build artifact resolution', () => {
  it('resolves the current artifact from the build output pointer', () => {
    const root = makeRoot()
    const outputDir = path.join(root, 'cache', 'release-current')
    const pointerDir = path.join(root, '.tmp-build-logs')
    mkdirSync(outputDir, { recursive: true })
    mkdirSync(pointerDir, { recursive: true })
    writeFileSync(path.join(outputDir, 'NewWorld-test-Setup.exe'), 'candidate')
    writeFileSync(
      path.join(pointerDir, 'build-output.json'),
      JSON.stringify({ outputDir }),
    )

    const artifact = resolveBuildArtifact(root, 'NewWorld-test-Setup.exe')
    expect(artifact).toMatchObject({
      path: path.join(outputDir, 'NewWorld-test-Setup.exe'),
      source: 'build-output',
      exists: true,
    })
  })

  it('lets an explicit artifact override the build output pointer', () => {
    const root = makeRoot()
    const explicit = path.join(root, 'manual', 'candidate.exe')
    mkdirSync(path.dirname(explicit), { recursive: true })
    writeFileSync(explicit, 'candidate')

    expect(resolveBuildArtifact(root, 'ignored.exe', { explicitPath: explicit })).toMatchObject({
      path: explicit,
      source: 'explicit',
      exists: true,
    })
  })

  it('returns no artifact when no pointer or explicit path exists', () => {
    const root = makeRoot()
    expect(readBuildOutput(root)).toBeNull()
    expect(resolveBuildArtifact(root, 'candidate.exe')).toMatchObject({
      path: null,
      source: 'none',
      exists: false,
    })
  })

  it('fails closed when the build output pointer is malformed', () => {
    const root = makeRoot()
    mkdirSync(path.join(root, '.tmp-build-logs'), { recursive: true })
    writeFileSync(path.join(root, '.tmp-build-logs', 'build-output.json'), '{not-json')

    expect(() => readBuildOutput(root)).toThrow(/not valid JSON/)
  })
})
