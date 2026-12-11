// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import {
  WindowsInputController,
  WindowsInputError,
  normalizeWindowsInputAction,
  type WindowsInputPlan,
} from '../../electron/computeruse/WindowsInputController'

function inspectLine(overrides: Record<string, string> = {}): string {
  const values = {
    monitors: '1',
    width: '2560',
    height: '1440',
    hwnd: '123456',
    pid: '4321',
    process: Buffer.from('notepad', 'utf8').toString('base64'),
    titleBase64: Buffer.from('Untitled - Notepad', 'utf8').toString('base64'),
    ...overrides,
  }
  return `NW_INPUT_INSPECT ok=1 ${Object.entries(values).map(([key, value]) => `${key}=${value}`).join(' ')}`
}

function ok<T>(value: T) {
  return { stdout: '', stderr: '', exitCode: 0, timedOut: false, aborted: false, ...value as object }
}

describe('WindowsInputController', () => {
  it('prepares a plan bound to the current foreground window and title hash', async () => {
    let now = 1_000
    const invokeRunner = vi.fn(async () => ok({ stdout: inspectLine() }))
    const controller = new WindowsInputController({
      platform: 'win32',
      runnerPath: 'C:\\fake\\win-input-runner.exe',
      invokeRunner,
      now: () => now++,
    })

    const plan = await controller.prepare({ kind: 'click', x: 1000, y: 500 })
    expect(invokeRunner).toHaveBeenCalledWith(
      ['--inspect'],
      '',
      undefined,
      5000,
    )
    expect(plan.action).toEqual({ kind: 'click', x: 999, y: 500 })
    expect(plan.target).toMatchObject({
      hwnd: '123456',
      pid: 4321,
      processName: 'notepad',
      title: 'Untitled - Notepad',
    })
    expect(plan.target.titleHash).toMatch(/^[a-f0-9]{64}$/)
    expect(plan.screen).toEqual({ width: 2560, height: 1440, monitorCount: 1 })
    expect(controller.describePlan(plan)).toContain('Untitled - Notepad')
  })

  it('rejects multi-monitor environments before approval', async () => {
    const controller = new WindowsInputController({
      platform: 'win32',
      invokeRunner: async () => ok({ stdout: inspectLine({ monitors: '2' }) }),
    })
    await expect(controller.prepare({ kind: 'click', x: 10, y: 20 }))
      .rejects.toMatchObject({ code: 'MULTI_MONITOR_UNSUPPORTED' })
  })

  it('executes only a recent approved plan and sends text as base64', async () => {
    let now = 2_000
    const calls: Array<{ args: string[]; input: string }> = []
    const invokeRunner = vi.fn(async (args: string[], input: string) => {
      calls.push({ args, input })
      return args[0] === '--inspect'
        ? ok({ stdout: inspectLine() })
        : ok({ stdout: 'NW_INPUT_OK action=dHlwZQ== executed=1 hwnd=123456 pid=4321' })
    })
    const controller = new WindowsInputController({
      platform: 'win32',
      invokeRunner,
      now: () => now++,
    })
    const plan = await controller.prepare({ kind: 'type', text: 'secret-value' })
    const result = await controller.execute(plan, undefined, plan.createdAt)
    expect(result).toMatchObject({ ok: true, executed: true })
    expect(calls[1].args).toEqual(['--execute'])
    expect(calls[1].input).toContain(`textBase64=${Buffer.from('secret-value').toString('base64')}`)
    expect(calls[1].input).toContain(`titleHash=${plan.target.titleHash}`)
    expect(calls[1].input).not.toContain('secret-value')
  })

  it('returns an honest changed-window failure after input may have been delivered', async () => {
    let now = 3_000
    const controller = new WindowsInputController({
      platform: 'win32',
      invokeRunner: async (args) => args[0] === '--inspect'
        ? ok({ stdout: inspectLine() })
        : ok({
            exitCode: 118,
            stdout: `NW_INPUT_ERROR code=${Buffer.from('TARGET_CHANGED_AFTER_ACTION').toString('base64')}` +
              ` message=${Buffer.from('foreground changed').toString('base64')} executed=1`,
          }),
      now: () => now++,
    })
    const plan = await controller.prepare({ kind: 'click', x: 10, y: 20 })
    const result = await controller.execute(plan, undefined, plan.createdAt)
    expect(result.ok).toBe(false)
    expect(result.executed).toBe(true)
    expect(result.code).toBe('TARGET_CHANGED_AFTER_ACTION')
    expect(result.targetMayHaveChanged).toBe(true)
  })

  it('rejects stale or cancelled approvals without launching the helper', async () => {
    let now = 4_000
    const invokeRunner = vi.fn(async () => ok({ stdout: inspectLine() }))
    const controller = new WindowsInputController({
      platform: 'win32',
      invokeRunner,
      now: () => now,
    })
    const plan = await controller.prepare({ kind: 'click', x: 10, y: 20 })
    now += 11_000
    expect((await controller.execute(plan, undefined, plan.createdAt)).code).toBe('APPROVAL_STALE')

    const fresh = await controller.prepare({ kind: 'click', x: 10, y: 20 })
    const aborted = AbortSignal.abort()
    expect((await controller.execute(fresh, aborted, fresh.createdAt)).code).toBe('ABORTED')
    expect(invokeRunner).toHaveBeenCalledTimes(2)
  })
})

describe('normalizeWindowsInputAction', () => {
  it('accepts 0..1000 vision coordinates and clamps the right/bottom edge', () => {
    expect(normalizeWindowsInputAction({ kind: 'double-click', x: 0, y: 1000 }))
      .toEqual({ kind: 'double-click', x: 0, y: 999 })
  })

  it.each([
    ['Alt+Tab', /Alt combinations/],
    ['Ctrl+Alt+Delete', /Alt combinations/],
    ['Ctrl+A+B', /exactly one non-modifier/],
    ['Win+R', /unsupported key/],
  ])('rejects unsafe key sequence %s', (key, message) => {
    expect(() => normalizeWindowsInputAction({ kind: 'key-press', key }))
      .toThrow(message)
  })

  it('rejects oversized text, invalid scroll and out-of-range coordinates', () => {
    expect(() => normalizeWindowsInputAction({ kind: 'type', text: 'x'.repeat(401) }))
      .toThrow(WindowsInputError)
    expect(() => normalizeWindowsInputAction({ kind: 'scroll', x: 1, y: 1, deltaY: 0 }))
      .toThrow(/deltaY/)
    expect(() => normalizeWindowsInputAction({ kind: 'click', x: -1, y: 1 }))
      .toThrow(/x must be within/)
  })
})

describe('WindowsInputController 密码框与安全桌面边界 (P0-13)', () => {
  function errorLine(code: string, message: string, exitCode: number, executed = false): string {
    return {
      exitCode,
      stdout: `NW_INPUT_ERROR code=${Buffer.from(code, 'utf8').toString('base64')}` +
        ` message=${Buffer.from(message, 'utf8').toString('base64')} executed=${executed ? '1' : '0'}`,
    }
  }

  it('type action is refused before approval when focus sits on a native password edit', async () => {
    const invokeRunner = vi.fn(async () => ok({ stdout: inspectLine({ focusPasswordField: '1' }) }))
    const controller = new WindowsInputController({
      platform: 'win32',
      runnerPath: 'C:\\fake\\win-input-runner.exe',
      invokeRunner,
    })
    await expect(controller.prepare({ kind: 'type', text: 'hunter2' }))
      .rejects.toMatchObject({ code: 'PASSWORD_FIELD_BLOCKED' })
    expect(invokeRunner).toHaveBeenCalledTimes(1)
  })

  it('key-press action is also refused on a focused password edit', async () => {
    const controller = new WindowsInputController({
      platform: 'win32',
      invokeRunner: async () => ok({ stdout: inspectLine({ focusPasswordField: '1' }) }),
    })
    await expect(controller.prepare({ kind: 'key-press', key: 'Enter' }))
      .rejects.toMatchObject({ code: 'PASSWORD_FIELD_BLOCKED' })
  })

  it('click plan keeps the password-focus flag and surfaces a warning in the approval text', async () => {
    const controller = new WindowsInputController({
      platform: 'win32',
      invokeRunner: async () => ok({ stdout: inspectLine({ focusPasswordField: '1' }) }),
    })
    const plan = await controller.prepare({ kind: 'click', x: 10, y: 20 })
    expect(plan.target.focusIsPasswordField).toBe(true)
    expect(controller.describePlan(plan)).toContain('密码输入框')
  })

  it('legacy helper output without the flag keeps working and reports false', async () => {
    const legacy = inspectLine().replace(' focusPasswordField=1', '')
    const controller = new WindowsInputController({
      platform: 'win32',
      invokeRunner: async () => ok({ stdout: legacy }),
    })
    const plan = await controller.prepare({ kind: 'type', text: 'ok' })
    expect(plan.target.focusIsPasswordField).toBe(false)
    expect(controller.describePlan(plan)).not.toContain('密码输入框')
  })

  it('refuses every action while the secure desktop (UAC / lock screen) is active', async () => {
    const controller = new WindowsInputController({
      platform: 'win32',
      invokeRunner: async () => ok(errorLine('SECURE_DESKTOP_BLOCKED', 'secure desktop active', 121)),
    })
    await expect(controller.prepare({ kind: 'click', x: 10, y: 20 }))
      .rejects.toMatchObject({ code: 'SECURE_DESKTOP_BLOCKED' })
  })

  it('reports a helper-side password block at execute time without claiming delivery', async () => {
    let now = 5_000
    const controller = new WindowsInputController({
      platform: 'win32',
      invokeRunner: async (args) => args[0] === '--inspect'
        ? ok({ stdout: inspectLine() })
        : ok(errorLine('PASSWORD_FIELD_BLOCKED', 'focused control is a native password edit', 121)),
      now: () => now++,
    })
    const plan = await controller.prepare({ kind: 'type', text: 'x' })
    const result = await controller.execute(plan, undefined, plan.createdAt)
    expect(result).toMatchObject({ ok: false, executed: false, code: 'PASSWORD_FIELD_BLOCKED' })
  })
})
