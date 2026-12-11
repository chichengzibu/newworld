import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: vi.fn((k: string) => `/tmp/newworld-dd-${k}`) },
}))

vi.mock('electron-log', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } } },
}))

vi.mock('node:child_process', () => ({
  execSync: vi.fn(),
}))

vi.mock('node:os', () => ({
  platform: vi.fn(() => 'win32'),
}))

import { DockerDetector } from '../../electron/sandbox/dockerDetector'
import { execSync } from 'node:child_process'
import * as os from 'node:os'

describe('DockerDetector', () => {
  let detector: DockerDetector

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(os.platform).mockReturnValue('win32')
    ;(execSync as any).mockImplementation((command: string) => {
      if (command === 'docker --version') return 'Docker version 27.0.0'
      if (command === 'docker info 2>&1') return 'Server Version: 27.0.0'
      if (command === 'docker compose version') return 'Docker Compose version v2.30.0'
      throw new Error(`unexpected command: ${command}`)
    })
    detector = DockerDetector.getInstance()
  })

  it('getInstance returns singleton', () => {
    expect(DockerDetector.getInstance()).toBe(detector)
  })

  it('detect returns a result with platform set', async () => {
    const r = await detector.detect()
    expect(r).toBeDefined()
    expect(['darwin', 'linux', 'win32', 'freebsd', 'openbsd', 'sunos', 'aix']).toContain(r.platform)
  })

  it('detect returns one of 6 valid statuses', async () => {
    const r = await detector.detect()
    expect(r.status).toBe('available')
    expect([
      'available',
      'available-no-compose',
      'not-installed',
      'daemon-down',
      'permission-denied',
      'unsupported',
    ]).toContain(r.status)
  })

  it('detect on win32 识别 Docker Desktop(不再是 W9 占位 unsupported)', async () => {
    vi.mocked(os.platform).mockReturnValue('win32')

    const r = await detector.detect()

    expect(r.platform).toBe('win32')
    expect(r.status).toBe('available')
    expect(detector.installUrlFor('win32')).toContain('windows-install')
  })

  it('installUrlFor returns a URL string for current platform', () => {
    const url = (detector as any).installUrlFor(process.platform)
    expect(typeof url).toBe('string')
    expect(url).toMatch(/^https?:\/\//)
  })

  it('checkHealth returns boolean', async () => {
    const ok = await detector.checkHealth()
    expect(ok).toBe(true)
  })
})
