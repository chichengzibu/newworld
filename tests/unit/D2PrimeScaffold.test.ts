import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  build: vi.fn(),
  touch: vi.fn(),
  forwardPort: vi.fn(),
  boot: vi.fn(),
  mount: vi.fn(),
  register: vi.fn(),
}))

vi.mock('../../electron/core/LogManager', () => ({
  LogManager: {
    getInstance: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  },
}))

vi.mock('../../electron/sandbox/SandboxBuilder', () => ({
  SandboxBuilder: { getInstance: () => ({ build: mocks.build }) },
}))

vi.mock('../../electron/sandbox/SandboxLifecycle', () => ({
  SandboxLifecycle: { getInstance: () => ({ touch: mocks.touch }) },
}))

vi.mock('../../electron/sandbox/PortForwarder', () => ({
  PortForwarder: { getInstance: () => ({ forwardPort: mocks.forwardPort }) },
}))

vi.mock('../../electron/sandbox/WebContainerRunner', () => ({
  WebContainerRunner: {
    getInstance: () => ({ boot: mocks.boot, mount: mocks.mount }),
  },
}))

vi.mock('../../electron/runtime/bridge/EventBus', () => ({
  EventBus: { getInstance: () => ({ publish: vi.fn() }) },
}))

vi.mock('../../electron/runtime/skill/SkillRuntime', () => ({
  SkillRuntime: { getInstance: () => ({ register: mocks.register }) },
}))

import { registerD2PrimeSkill, runD2Prime } from '../../electron/skill/builtin/D2PrimeScaffold'

const workspace = { id: 'ws-1', hostPath: '/tmp/ws-1', name: 'ws-1' }
const template = { id: 'vite-react-ts', devPort: 5173 }

describe('D2PrimeScaffold runtime boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.build.mockResolvedValue({
      ok: true,
      workspace,
      template,
      fileCount: 8,
    })
    mocks.boot.mockResolvedValue({ ok: false, stub: true })
    mocks.mount.mockResolvedValue({ ok: false, fileCount: 8, stub: true })
    mocks.forwardPort.mockReturnValue({
      ok: true,
      entry: { id: 'forward-1', url: 'http://localhost:4000' },
    })
  })

  it('does not advertise a preview when WebContainer is still a stub', async () => {
    const result = await runD2Prime({ prompt: '做一个 Vite React 博客' })

    expect(result.ok).toBe(false)
    expect(result.runtime).toBe('webcontainer')
    expect(result.runtimeAvailable).toBe(false)
    expect(result.forwardUrl).toBeUndefined()
    expect(result.error).toContain('未启动应用')
    expect(mocks.forwardPort).not.toHaveBeenCalled()
  })

  it('does not advertise a Docker preview before that runtime exists', async () => {
    const result = await runD2Prime({ prompt: '做一个 FastAPI 服务', useWebContainer: false })

    expect(result.ok).toBe(false)
    expect(result.runtime).toBe('docker')
    expect(result.runtimeAvailable).toBe(false)
    expect(result.forwardUrl).toBeUndefined()
    expect(result.error).toContain('Docker')
    expect(mocks.forwardPort).not.toHaveBeenCalled()
  })

  it('only forwards a port after boot and mount both succeed', async () => {
    mocks.boot.mockResolvedValue({ ok: true, stub: false })
    mocks.mount.mockResolvedValue({ ok: true, fileCount: 8, stub: false })

    const result = await runD2Prime({ prompt: '做一个 Vite React 博客' })

    expect(result.ok).toBe(true)
    expect(result.runtimeAvailable).toBe(true)
    expect(result.forwardUrl).toBe('http://localhost:4000')
    expect(mocks.forwardPort).toHaveBeenCalledWith(5173, 'ws-1')
  })

  it('registers the scaffold skill behind a permission token', () => {
    registerD2PrimeSkill()
    expect(mocks.register).toHaveBeenCalledWith(expect.objectContaining({
      name: 'd2:prime-scaffold',
      requiresPermission: true,
    }))
  })
})
