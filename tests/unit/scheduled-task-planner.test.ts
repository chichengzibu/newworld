import { describe, expect, it, vi } from 'vitest'
import {
  generatedStepsToTaskSteps,
  permissionForScheduledStep,
  planScheduledInstruction,
} from '../../electron/task/ScheduledTaskPlanner'

describe('ScheduledTaskPlanner', () => {
  it('生成步骤转为 TaskExecutor 可消费的结构并保留顺序', () => {
    const steps = generatedStepsToTaskSteps([
      { action: 'read_file', params: { filePath: 'A:/in.txt' }, description: '读取' },
      { action: 'write_file', params: { filePath: 'A:/out.txt', content: 'ok' }, description: '写入' },
    ])

    expect(steps).toHaveLength(2)
    expect(steps[0]).toMatchObject({ order: 1, type: 'read_file', status: 'pending' })
    expect(steps[1]).toMatchObject({ order: 2, type: 'write_file', status: 'pending' })
  })

  it('丢弃 TaskExecutor 不支持的动作，不能把未知动作带入执行层', () => {
    const steps = generatedStepsToTaskSteps([
      { action: 'format_disk', params: {} },
      { action: 'run_command', params: { command: 'echo', args: ['ok'] } },
    ])

    expect(steps).toHaveLength(1)
    expect(steps[0].type).toBe('run_command')
  })

  it.each([
    ['read_file', 'filesystem', 'read'],
    ['write_file', 'filesystem', 'write'],
    ['delete_directory', 'filesystem', 'write'],
    ['run_command', 'shell', 'execute'],
    ['clipboard_read', 'clipboard', 'read'],
    ['browser_type', 'network', 'write'],
    ['browser_get_text', 'network', 'read'],
  ] as const)('%s 映射到正确的权限门', (type, category, action) => {
    expect(permissionForScheduledStep({ type, params: { path: 'A:/x' } })).toMatchObject({
      category,
      action,
      resource: 'A:/x',
    })
  })

  it('规划器调用生产 InstructionGenerator 并通过生成器返回可执行步骤', async () => {
    const generateTaskSteps = vi.fn().mockResolvedValue([
      { action: 'run_command', params: { command: 'node', args: ['-v'] }, description: '查看版本' },
    ])

    const steps = await planScheduledInstruction('查看 node 版本', { generateTaskSteps } as any)

    expect(generateTaskSteps).toHaveBeenCalledWith('查看 node 版本')
    expect(steps?.[0]).toMatchObject({ type: 'run_command', description: '查看版本' })
  })

  it('模型无结果或仅返回未知动作时返回 null，让调度层明确失败', async () => {
    const empty = { generateTaskSteps: vi.fn().mockResolvedValue(null) }
    const unknown = { generateTaskSteps: vi.fn().mockResolvedValue([{ action: 'unknown', params: {} }]) }

    await expect(planScheduledInstruction('x', empty as any)).resolves.toBeNull()
    await expect(planScheduledInstruction('x', unknown as any)).resolves.toBeNull()
  })
})
