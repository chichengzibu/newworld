// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { WindowsInputPlan } from '../../electron/computeruse/WindowsInputController'

const executorMock = vi.hoisted(() => ({
  prepareDesktopAction: vi.fn(),
  describeDesktopPlan: vi.fn(),
  executeApprovedDesktop: vi.fn(),
}))

vi.mock('../../electron/computeruse/ActionExecutor', () => ({
  ActionExecutor: {
    getInstance: () => executorMock,
  },
}))

import { ComputerUseTool } from '../../electron/agent/tools/ComputerUseTool'
import { ToolGate } from '../../electron/agent/ToolGate'

const plan: WindowsInputPlan = {
  planId: 'plan-1',
  action: { kind: 'click', x: 100, y: 200 },
  target: {
    hwnd: '123',
    pid: 42,
    processName: 'notepad',
    title: 'Notes',
    titleHash: 'a'.repeat(64),
  },
  screen: { width: 1920, height: 1080, monitorCount: 1 },
  createdAt: 1000,
  expiresAt: 31_000,
}

beforeEach(() => {
  executorMock.prepareDesktopAction.mockReset().mockResolvedValue(plan)
  executorMock.describeDesktopPlan.mockReset().mockReturnValue('bound prompt')
  executorMock.executeApprovedDesktop.mockReset().mockResolvedValue({
    ok: true,
    actionId: 'action-1',
    kind: 'click',
    durationMs: 8,
    executed: true,
  })
})

describe('ComputerUseTool', () => {
  it('prepares a one-shot foreground-bound approval prompt', async () => {
    const tool = new ComputerUseTool()
    const prepared = await tool.preparePermission(
      { action: 'click', x: 100, y: 200 },
      { contextKind: 'ui' },
    )
    expect(executorMock.prepareDesktopAction).toHaveBeenCalledWith(
      { kind: 'click', x: 100, y: 200 },
      undefined,
    )
    expect(prepared).toEqual({
      prompt: 'bound prompt',
      approvalContext: { plan },
    })
  })

  it('refuses execution without a ToolGate approval grant', async () => {
    const tool = new ComputerUseTool()
    const result = await tool.execute({ action: 'click' }, { contextKind: 'ui' })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('审批凭证')
    expect(executorMock.executeApprovedDesktop).not.toHaveBeenCalled()
  })

  it('executes the approved plan, not mutable model arguments', async () => {
    const tool = new ComputerUseTool()
    const grant = {
      toolName: 'computer_use',
      approvedAt: plan.createdAt,
      context: { plan },
    }
    const result = await tool.execute(
      { action: 'type', text: 'model changed this later' },
      { contextKind: 'ui', approvalGrant: grant },
    )
    expect(result.ok).toBe(true)
    expect(executorMock.executeApprovedDesktop).toHaveBeenCalledWith(
      plan,
      grant,
      { signal: undefined },
    )
  })

  it('ToolGate preview flows into the exact plan executed after approval', async () => {
    const tool = new ComputerUseTool()
    const args = { action: 'click', x: 100, y: 200 }
    const gate = await ToolGate.check(tool, args, { contextKind: 'ui' }, {
      requestConfirmation: async () => true,
    })
    expect(gate.allowed).toBe(true)
    expect(gate.approvalGrant).toBeDefined()

    const changedArgs = { action: 'type', text: 'changed after approval' }
    const result = await tool.execute(changedArgs, {
      contextKind: 'ui',
      approvalGrant: gate.approvalGrant,
    })
    expect(result.ok).toBe(true)
    expect(executorMock.executeApprovedDesktop).toHaveBeenCalledWith(
      plan,
      gate.approvalGrant,
      { signal: undefined },
    )
  })
})
