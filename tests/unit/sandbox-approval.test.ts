/**
 * New World - useSandboxApproval 单测(自 Settings.vue 抽出)
 *
 * 执行安全与审批簇的直接单测:沙箱档位切换与三档说明 / 低风险自动审查 /
 * 工作目录白名单(选取-去重-移除-保存) / 网络请求归因开关。
 * 所有写路径"失败即回滚";electronAPI.sandbox/dialog 全替身。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const sandboxApi = vi.hoisted(() => ({
  getNetworkAttribution: vi.fn(),
  setNetworkAttribution: vi.fn(),
  getApprovalConfig: vi.fn(),
  setApprovalConfig: vi.fn(),
}))
const dialogApi = vi.hoisted(() => ({
  selectDirectory: vi.fn(),
}))

import { useSandboxApproval } from '../../src/composables/useSandboxApproval'

function setup() {
  return useSandboxApproval()
}

beforeEach(() => {
  for (const fn of [...Object.values(sandboxApi), ...Object.values(dialogApi)]) fn.mockReset()
  ;(globalThis as any).window = (globalThis as any).window || {}
  ;(globalThis as any).window.electronAPI = {
    sandbox: sandboxApi,
    dialog: dialogApi,
  }
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useSandboxApproval: 初始状态与档位说明', () => {
  it('初始默认:workspace 档,其余全关,列表为空', () => {
    const m = setup()
    expect(m.sandboxTier.value).toBe('workspace')
    expect(m.autoReviewEnabled.value).toBe(false)
    expect(m.workspaceDirs.value).toEqual([])
    expect(m.defaultProjectDir.value).toBe('')
    expect(m.workspaceDirsSaved.value).toBe(false)
    expect(m.workspaceDirsError.value).toBe('')
    expect(m.networkAttributionEnabled.value).toBe(false)
    expect(m.networkAttributionRunning.value).toBe(false)
    expect(m.networkAttributionPort.value).toBe(0)
  })

  it('sandboxTierOptions 三档按 read-only/workspace/full 排列', () => {
    const m = setup()
    expect(m.sandboxTierOptions.value.map(o => o.value)).toEqual(['read-only', 'workspace', 'full'])
  })

  it('sandboxTierDesc 三档各给对应说明', () => {
    const m = setup()
    expect(m.sandboxTierDesc.value).toContain('工作区内可读写可执行')
    m.sandboxTier.value = 'read-only'
    expect(m.sandboxTierDesc.value).toContain('只允许查询类命令')
    m.sandboxTier.value = 'full'
    expect(m.sandboxTierDesc.value).toContain('不受限制')
  })
})

describe('useSandboxApproval: 审批配置读取', () => {
  it('loadApprovalConfig 成功填充全部字段', async () => {
    sandboxApi.getApprovalConfig.mockResolvedValue({
      success: true,
      data: { tier: 'read-only', autoReview: true, workspaceDirs: ['D:\\a'], defaultProjectDir: 'D:\\p' },
    })
    const m = setup()
    await m.loadApprovalConfig()
    expect(m.sandboxTier.value).toBe('read-only')
    expect(m.autoReviewEnabled.value).toBe(true)
    expect(m.workspaceDirs.value).toEqual(['D:\\a'])
    expect(m.defaultProjectDir.value).toBe('D:\\p')
  })

  it('loadApprovalConfig 缺省字段回退空列表与空串', async () => {
    sandboxApi.getApprovalConfig.mockResolvedValue({
      success: true,
      data: { tier: 'full', autoReview: false },
    })
    const m = setup()
    await m.loadApprovalConfig()
    expect(m.sandboxTier.value).toBe('full')
    expect(m.workspaceDirs.value).toEqual([])
    expect(m.defaultProjectDir.value).toBe('')
  })

  it('loadApprovalConfig 异常保持默认值不上抛', async () => {
    sandboxApi.getApprovalConfig.mockRejectedValue(new Error('boom'))
    const m = setup()
    await m.loadApprovalConfig()
    expect(m.sandboxTier.value).toBe('workspace')
    expect(m.autoReviewEnabled.value).toBe(false)
  })
})

describe('useSandboxApproval: 网络请求归因', () => {
  it('loadNetworkAttribution 成功填充 enabled/running/port', async () => {
    sandboxApi.getNetworkAttribution.mockResolvedValue({
      success: true,
      data: { enabled: true, running: true, port: 9527 },
    })
    const m = setup()
    await m.loadNetworkAttribution()
    expect(m.networkAttributionEnabled.value).toBe(true)
    expect(m.networkAttributionRunning.value).toBe(true)
    expect(m.networkAttributionPort.value).toBe(9527)
  })

  it('loadNetworkAttribution 读失败或异常保持默认关闭', async () => {
    sandboxApi.getNetworkAttribution.mockResolvedValue({ success: false })
    const m = setup()
    await m.loadNetworkAttribution()
    expect(m.networkAttributionEnabled.value).toBe(false)

    sandboxApi.getNetworkAttribution.mockRejectedValue(new Error('boom'))
    await m.loadNetworkAttribution()
    expect(m.networkAttributionEnabled.value).toBe(false)
  })

  it('handleNetworkAttributionChange 成功保持新状态', async () => {
    sandboxApi.setNetworkAttribution.mockResolvedValue({ success: true })
    const m = setup()
    await m.handleNetworkAttributionChange(true)
    expect(m.networkAttributionEnabled.value).toBe(true)
    expect(sandboxApi.setNetworkAttribution).toHaveBeenCalledWith(true)
  })

  it('handleNetworkAttributionChange 失败或异常回滚', async () => {
    const m = setup()
    sandboxApi.setNetworkAttribution.mockResolvedValue({ success: false })
    await m.handleNetworkAttributionChange(true)
    expect(m.networkAttributionEnabled.value).toBe(false)

    sandboxApi.setNetworkAttribution.mockRejectedValue(new Error('boom'))
    await m.handleNetworkAttributionChange(true)
    expect(m.networkAttributionEnabled.value).toBe(false)
  })
})

describe('useSandboxApproval: 档位与自动审查切换', () => {
  it('handleSandboxTierChange 成功保持并写入配置', async () => {
    sandboxApi.setApprovalConfig.mockResolvedValue({ success: true })
    const m = setup()
    await m.handleSandboxTierChange('read-only')
    expect(m.sandboxTier.value).toBe('read-only')
    expect(sandboxApi.setApprovalConfig).toHaveBeenCalledWith({ tier: 'read-only' })
  })

  it('handleSandboxTierChange 失败或异常回滚', async () => {
    const m = setup()
    sandboxApi.setApprovalConfig.mockResolvedValue({ success: false })
    await m.handleSandboxTierChange('full')
    expect(m.sandboxTier.value).toBe('workspace')

    sandboxApi.setApprovalConfig.mockRejectedValue(new Error('boom'))
    await m.handleSandboxTierChange('read-only')
    expect(m.sandboxTier.value).toBe('workspace')
  })

  it('handleAutoReviewChange 成功保持并写入配置', async () => {
    sandboxApi.setApprovalConfig.mockResolvedValue({ success: true })
    const m = setup()
    await m.handleAutoReviewChange(true)
    expect(m.autoReviewEnabled.value).toBe(true)
    expect(sandboxApi.setApprovalConfig).toHaveBeenCalledWith({ autoReview: true })
  })

  it('handleAutoReviewChange 失败或异常回滚', async () => {
    const m = setup()
    sandboxApi.setApprovalConfig.mockResolvedValue({ success: false })
    await m.handleAutoReviewChange(true)
    expect(m.autoReviewEnabled.value).toBe(false)

    sandboxApi.setApprovalConfig.mockRejectedValue(new Error('boom'))
    await m.handleAutoReviewChange(true)
    expect(m.autoReviewEnabled.value).toBe(false)
  })
})

describe('useSandboxApproval: 工作目录白名单', () => {
  it('handlePickWorkspaceDir 取消选择:列表不变且不写盘', async () => {
    dialogApi.selectDirectory.mockResolvedValue({ success: true, data: { canceled: true, path: '' } })
    const m = setup()
    await m.handlePickWorkspaceDir()
    expect(m.workspaceDirs.value).toEqual([])
    expect(sandboxApi.setApprovalConfig).not.toHaveBeenCalled()
  })

  it('handlePickWorkspaceDir 重复选择被忽略', async () => {
    dialogApi.selectDirectory.mockResolvedValue({ success: true, data: { canceled: false, path: 'D:\\dup' } })
    const m = setup()
    m.workspaceDirs.value = ['D:\\dup']
    await m.handlePickWorkspaceDir()
    expect(m.workspaceDirs.value).toEqual(['D:\\dup'])
    expect(sandboxApi.setApprovalConfig).not.toHaveBeenCalled()
  })

  it('handlePickWorkspaceDir 正常选取:追加并持久化、给保存提示', async () => {
    dialogApi.selectDirectory.mockResolvedValue({ success: true, data: { canceled: false, path: 'D:\\new' } })
    sandboxApi.setApprovalConfig.mockResolvedValue({ success: true })
    const m = setup()
    await m.handlePickWorkspaceDir()
    expect(m.workspaceDirs.value).toEqual(['D:\\new'])
    expect(sandboxApi.setApprovalConfig).toHaveBeenCalledWith({ workspaceDirs: ['D:\\new'] })
    expect(m.workspaceDirsSaved.value).toBe(true)
    expect(m.workspaceDirsError.value).toBe('')
  })

  it('handlePickWorkspaceDir 选择器异常给可读错误', async () => {
    dialogApi.selectDirectory.mockRejectedValue(new Error('boom'))
    const m = setup()
    await m.handlePickWorkspaceDir()
    expect(m.workspaceDirsError.value).toBe('打开文件夹选择器失败，请重试。')
    expect(m.workspaceDirs.value).toEqual([])
  })

  it('handleRemoveWorkspaceDir 移除指定项并持久化', async () => {
    sandboxApi.setApprovalConfig.mockResolvedValue({ success: true })
    const m = setup()
    m.workspaceDirs.value = ['D:\\a', 'D:\\b', 'D:\\c']
    await m.handleRemoveWorkspaceDir(1)
    expect(m.workspaceDirs.value).toEqual(['D:\\a', 'D:\\c'])
    expect(sandboxApi.setApprovalConfig).toHaveBeenCalledWith({ workspaceDirs: ['D:\\a', 'D:\\c'] })
  })

  it('持久化失败或异常给保存失败提示', async () => {
    sandboxApi.setApprovalConfig.mockResolvedValue({ success: false })
    const m = setup()
    await m.handleRemoveWorkspaceDir(0)
    expect(m.workspaceDirsError.value).toBe('保存失败，请重试。')

    sandboxApi.setApprovalConfig.mockRejectedValue(new Error('boom'))
    await m.handleRemoveWorkspaceDir(0)
    expect(m.workspaceDirsError.value).toBe('保存失败，请重试。')
  })

  it('保存提示 2 秒后自动消失', async () => {
    vi.useFakeTimers()
    dialogApi.selectDirectory.mockResolvedValue({ success: true, data: { canceled: false, path: 'D:\\t' } })
    sandboxApi.setApprovalConfig.mockResolvedValue({ success: true })
    const m = setup()
    await m.handlePickWorkspaceDir()
    expect(m.workspaceDirsSaved.value).toBe(true)
    vi.advanceTimersByTime(2000)
    expect(m.workspaceDirsSaved.value).toBe(false)
  })
})