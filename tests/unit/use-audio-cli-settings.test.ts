/**
 * New World - useAudioCliSettings 单测(机械镜像 useAudioSettings, inc-344)
 *
 * 本地 CLI 转写回退配置簇直接单测: 初始状态 / 加载(成功-非字符串防御-异常) /
 * 保存(成功含 command trim 与提示-非法 JSON 拒绝-非数组拒绝-异常含错误信息)。
 * electronAPI.config 全替身, ElMessage 深路径桩, t 为键直通桩(named.error 拼入)。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { nextTick } from 'vue'

const ui = vi.hoisted(() => ({
  success: [] as string[],
  errors: [] as string[],
  infos: [] as string[],
}))

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: {
    success: (m: string) => { ui.success.push(String(m)) },
    error: (m: string) => { ui.errors.push(String(m)) },
    info: (m: string) => { ui.infos.push(String(m)) },
  },
}))

const configApi = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  clearDialogMemory: vi.fn(),
}))

const novaApi = vi.hoisted(() => ({
  diagnoseAudioCli: vi.fn(),
  getAudioCliStartupDiagnostic: vi.fn(),
  getAudioCliDiagnosticHistory: vi.fn(),
  exportAudioCliDiagnosticHistory: vi.fn(),
  importAudioCliDiagnosticHistory: vi.fn(),
}))

const dialogApi = vi.hoisted(() => ({
  saveFile: vi.fn(),
  openFile: vi.fn(),
}))

import { useAudioCliSettings, type AudioCliFindingView, type AudioCliDiagnosticView } from '../../src/composables/useAudioCliSettings'

const t = (key: string, named?: Record<string, unknown>) => {
  if (named && typeof named.error === 'string') return key + ':' + named.error
  return key
}

function setup() {
  return useAudioCliSettings({ t })
}

beforeEach(() => {
  ui.success = []
  ui.errors = []
  ui.infos = []
  for (const fn of Object.values(configApi)) fn.mockReset()
  for (const fn of Object.values(novaApi)) fn.mockReset()
  for (const fn of Object.values(dialogApi)) fn.mockReset()
  ;(globalThis as any).window = (globalThis as any).window || {}
  ;(globalThis as any).window.electronAPI = { config: configApi, nova: novaApi, dialog: dialogApi }
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useAudioCliSettings: 初始状态', () => {
  it('初始: cliCommand/cliArgs 为空', () => {
    const m = setup()
    expect(m.cliCommand.value).toBe('')
    expect(m.cliArgs.value).toBe('')
  })
})

describe('useAudioCliSettings: 加载', () => {
  it('loadAudioCliSettings 成功填充 command 与 args', async () => {
    configApi.get.mockImplementation((key: string) =>
      Promise.resolve({ data: key === 'nova.audio.cli.command' ? 'whisper-cli' : '["-m", "x.bin"]' }),
    )
    const m = setup()
    await m.loadAudioCliSettings()
    expect(m.cliCommand.value).toBe('whisper-cli')
    expect(m.cliArgs.value).toBe('["-m", "x.bin"]')
  })

  it('loadAudioCliSettings 非字符串数据回退为空', async () => {
    configApi.get.mockResolvedValue({ data: 42 })
    const m = setup()
    await m.loadAudioCliSettings()
    expect(m.cliCommand.value).toBe('')
    expect(m.cliArgs.value).toBe('')
  })

  it('loadAudioCliSettings 异常保持为空不上抛', async () => {
    configApi.get.mockRejectedValue(new Error('boom'))
    const m = setup()
    await m.loadAudioCliSettings()
    expect(m.cliCommand.value).toBe('')
    expect(m.cliArgs.value).toBe('')
  })
})

describe('useAudioCliSettings: 保存', () => {
  it('saveAudioCliSettings 成功: 写入 trim 后的 command 与 args, 成功提示', async () => {
    configApi.set.mockResolvedValue({ success: true })
    const m = setup()
    m.cliCommand.value = '  whisper-cli  '
    m.cliArgs.value = '  ["-f", "{{AudioPath}}"]  '
    await m.saveAudioCliSettings()
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.cli.command', 'whisper-cli')
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.cli.args', '["-f", "{{AudioPath}}"]')
    expect(ui.success).toEqual(['models.cliSaved'])
    expect(ui.errors).toEqual([])
  })

  it('saveAudioCliSettings 非法 JSON: 错误提示且不保存', async () => {
    const m = setup()
    m.cliCommand.value = 'whisper-cli'
    m.cliArgs.value = '-m not json'
    await m.saveAudioCliSettings()
    expect(ui.errors).toEqual(['models.cliArgsInvalid'])
    expect(ui.success).toEqual([])
    expect(configApi.set).not.toHaveBeenCalled()
  })

  it('saveAudioCliSettings 非字符串数组: 错误提示且不保存', async () => {
    const m = setup()
    m.cliCommand.value = 'whisper-cli'
    m.cliArgs.value = '{"a":1}'
    await m.saveAudioCliSettings()
    expect(ui.errors).toEqual(['models.cliArgsInvalid'])
    expect(configApi.set).not.toHaveBeenCalled()
  })

  it('saveAudioCliSettings 异常: 失败提示携带错误信息', async () => {
    configApi.set.mockRejectedValue(new Error('disk full'))
    const m = setup()
    m.cliCommand.value = 'whisper-cli'
    m.cliArgs.value = '["-m"]'
    await m.saveAudioCliSettings()
    expect(ui.errors.length).toBe(1)
    expect(ui.errors[0]).toContain('models.cliSaveFail')
    expect(ui.errors[0]).toContain('disk full')
  })
})

describe('useAudioCliSettings: [inc-345] wavRequired', () => {
  it('load 填充布尔值', async () => {
    configApi.get.mockImplementation((key: string) =>
      Promise.resolve({ data: key === 'nova.audio.cli.wavRequired' ? true : 'x' }),
    )
    const m = setup()
    await m.loadAudioCliSettings()
    expect(m.cliWavRequired.value).toBe(true)
  })

  it('load 非布尔回退 false', async () => {
    configApi.get.mockResolvedValue({ data: 42 })
    const m = setup()
    await m.loadAudioCliSettings()
    expect(m.cliWavRequired.value).toBe(false)
  })

  it('save 成功: 三键写入(含 wavRequired 严格布尔)', async () => {
    configApi.set.mockResolvedValue({ success: true })
    const m = setup()
    m.cliCommand.value = 'whisper-cli'
    m.cliArgs.value = '["-m"]'
    m.cliWavRequired.value = true
    await m.saveAudioCliSettings()
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.cli.wavRequired', true)
    expect(ui.success).toEqual(['models.cliSaved'])
  })
})

describe('useAudioCliSettings: [inc-347] 音频 CLI 诊断', () => {
  it('初始: cliDiagnostic 为 null, cliDiagnosing 为 false', () => {
    const m = setup()
    expect(m.cliDiagnostic.value).toBe(null)
    expect(m.cliDiagnosing.value).toBe(false)
  })

  it('runAudioCliDiagnostic 成功: 填充诊断结果', async () => {
    const diag = { configured: true, command: 'whisper-cli', commandFound: true, commandPath: 'C:/tools/whisper-cli.exe', wavRequired: false, ffmpegFound: false, findings: [] }
    novaApi.diagnoseAudioCli.mockResolvedValue({ success: true, data: diag })
    const m = setup()
    await m.runAudioCliDiagnostic()
    expect(m.cliDiagnostic.value).toEqual(diag)
    expect(m.cliDiagnosing.value).toBe(false)
    expect(ui.errors).toEqual([])
  })

  it('runAudioCliDiagnostic 缺位诊断: findings 如实呈现', async () => {
    const diag = { configured: true, command: 'whisper-cli', commandFound: false, commandPath: null, wavRequired: false, ffmpegFound: false, findings: [ { checkId: 'audio-cli/command-not-found', severity: 'error', message: 'cli command not found: whisper-cli', path: 'nova.audio.cli.command', fixHint: 'place it in PATH (detection never changes configuration automatically)', category: 'fix-now' } ] }
    novaApi.diagnoseAudioCli.mockResolvedValue({ success: true, data: diag })
    const m = setup()
    await m.runAudioCliDiagnostic()
    expect(m.cliDiagnostic.value?.findings).toHaveLength(1)
    expect(m.cliDiagnostic.value?.findings[0].checkId).toBe('audio-cli/command-not-found')
  })

  it('runAudioCliDiagnostic 失败响应: 错误提示且 cliDiagnostic 保持 null', async () => {
    novaApi.diagnoseAudioCli.mockResolvedValue({ success: false, error: 'boom' })
    const m = setup()
    await m.runAudioCliDiagnostic()
    expect(m.cliDiagnostic.value).toBe(null)
    expect(m.cliDiagnosing.value).toBe(false)
    expect(ui.errors).toEqual(['boom'])
  })

  it('runAudioCliDiagnostic 无 nova 通道: 错误提示 cliDiagFail', async () => {
    ;(globalThis as any).window.electronAPI = { config: configApi }
    const m = setup()
    await m.runAudioCliDiagnostic()
    expect(m.cliDiagnostic.value).toBe(null)
    expect(ui.errors.length).toBe(1)
    expect(ui.errors[0]).toContain('models.cliDiagFail')
  })

  it('runAudioCliDiagnostic 异常: 失败提示携带错误信息', async () => {
    novaApi.diagnoseAudioCli.mockRejectedValue(new Error('net down'))
    const m = setup()
    await m.runAudioCliDiagnostic()
    expect(m.cliDiagnostic.value).toBe(null)
    expect(m.cliDiagnosing.value).toBe(false)
    expect(ui.errors.length).toBe(1)
    expect(ui.errors[0]).toContain('models.cliDiagFail')
    expect(ui.errors[0]).toContain('net down')
  })
})

describe('[inc-348] 启动音频 CLI 自动诊断拉取', () => {
  it('启动诊断成功: cliStartupDiagnostic 填充', async () => {
    const diag = {
      configured: true,
      command: 'whisper-cli',
      commandFound: false,
      commandPath: null,
      wavRequired: true,
      ffmpegFound: false,
      findings: [
        {
          checkId: 'audio-cli/command-not-found',
          severity: 'error',
          message: 'cli command not found: whisper-cli (nova.audio.cli.command)',
          path: 'nova.audio.cli.command',
          fixHint: 'place it in PATH (detection never changes configuration automatically)',
          category: 'fix-now',
        },
      ],
    }
    novaApi.getAudioCliStartupDiagnostic.mockResolvedValue({ success: true, data: diag })
    const m = setup()
    expect(m.cliStartupDiagnostic.value).toBeNull()
    await m.loadAudioCliStartupDiagnostic()
    expect(m.cliStartupDiagnostic.value).toEqual(diag)
  })

  it('启动诊断失败响应: 保持 null 且不弹错误(手动诊断面仍可用)', async () => {
    novaApi.getAudioCliStartupDiagnostic.mockResolvedValue({ success: false, error: 'boom' })
    const m = setup()
    await m.loadAudioCliStartupDiagnostic()
    expect(m.cliStartupDiagnostic.value).toBeNull()
    expect(ui.errors).toHaveLength(0)
  })

  it('启动诊断 data 缺 findings: 保持 null', async () => {
    novaApi.getAudioCliStartupDiagnostic.mockResolvedValue({ success: true, data: { configured: false } })
    const m = setup()
    await m.loadAudioCliStartupDiagnostic()
    expect(m.cliStartupDiagnostic.value).toBeNull()
  })

  it('无 nova 通道: 保持 null 不抛', async () => {
    ;(globalThis as any).window.electronAPI = { config: configApi }
    const m = setup()
    await m.loadAudioCliStartupDiagnostic()
    expect(m.cliStartupDiagnostic.value).toBeNull()
  })

  it('启动诊断通道抛异常: 保持 null 不抛', async () => {
    novaApi.getAudioCliStartupDiagnostic.mockRejectedValue(new Error('net down'))
    const m = setup()
    await m.loadAudioCliStartupDiagnostic()
    expect(m.cliStartupDiagnostic.value).toBeNull()
    expect(ui.errors).toHaveLength(0)
  })
})

describe('[inc-350] language/prompt 配置面', () => {
  it('load: language/prompt 填充', async () => {
    configApi.get.mockImplementation((key: string) =>
      Promise.resolve({
        data:
          key === 'nova.audio.cli.language' ? 'zh-CN'
          : key === 'nova.audio.cli.prompt' ? 'meeting notes'
          : key === 'nova.audio.cli.wavRequired' ? false
          : key === 'nova.audio.cli.command' ? 'whisper-cli'
          : '["-m"]',
      })
    )
    const m = setup()
    await m.loadAudioCliSettings()
    expect(m.cliLanguage.value).toBe('zh-CN')
    expect(m.cliPrompt.value).toBe('meeting notes')
  })

  it('save: language/prompt trim 后写入', async () => {
    const m = setup()
    m.cliLanguage.value = '  zh  '
    m.cliPrompt.value = '  notes  '
    await m.saveAudioCliSettings()
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.cli.language', 'zh')
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.cli.prompt', 'notes')
  })

  it('save: 空 language/prompt 写入空串(主进程读取侧归一缺省)', async () => {
    const m = setup()
    await m.saveAudioCliSettings()
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.cli.language', '')
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.cli.prompt', '')
  })
})

describe('[inc-351] 启动诊断结果面板复用面', () => {
  const notFoundFinding = {
    checkId: 'audio-cli/command-not-found',
    severity: 'error',
    message: 'cli command not found: whisper-cli',
    path: 'nova.audio.cli.command',
    fixHint: 'place it in PATH (detection never changes configuration automatically)',
    category: 'fix-now',
  }
  const startupDiag = (findings: unknown[]) => ({
    configured: true,
    command: 'whisper-cli',
    commandFound: findings.length === 0,
    commandPath: findings.length === 0 ? 'C:/tools/whisper-cli.exe' : null,
    wavRequired: false,
    ffmpegFound: false,
    findings,
  })
  const onDemandHealthy = {
    configured: true,
    command: 'whisper-cli',
    commandFound: true,
    commandPath: 'C:/tools/whisper-cli.exe',
    wavRequired: false,
    ffmpegFound: false,
    findings: [],
  }

  it('初始: cliActiveDiagnostic 为 null, cliDiagnosticFromStartup 为 false', () => {
    const m = setup()
    expect(m.cliActiveDiagnostic.value).toBeNull()
    expect(m.cliDiagnosticFromStartup.value).toBe(false)
  })

  it('按需优先: 按需健康结果也呈现(显式请求即反馈, 不受启动静默纪律限制)', async () => {
    novaApi.diagnoseAudioCli.mockResolvedValue({ success: true, data: onDemandHealthy })
    const m = setup()
    await m.runAudioCliDiagnostic()
    expect(m.cliActiveDiagnostic.value).toEqual(onDemandHealthy)
    expect(m.cliDiagnosticFromStartup.value).toBe(false)
  })

  it('启动回退: 按需 null + 启动有 findings → active = 启动结果, fromStartup true', async () => {
    const diag = startupDiag([notFoundFinding])
    novaApi.getAudioCliStartupDiagnostic.mockResolvedValue({ success: true, data: diag })
    const m = setup()
    await m.loadAudioCliStartupDiagnostic()
    expect(m.cliActiveDiagnostic.value).toEqual(diag)
    expect(m.cliDiagnosticFromStartup.value).toBe(true)
  })

  it('启动健康静默: 启动结果 findings 为空 → active 保持 null(健康态不被动报告)', async () => {
    novaApi.getAudioCliStartupDiagnostic.mockResolvedValue({ success: true, data: startupDiag([]) })
    const m = setup()
    await m.loadAudioCliStartupDiagnostic()
    expect(m.cliStartupDiagnostic.value).not.toBeNull()
    expect(m.cliActiveDiagnostic.value).toBeNull()
    expect(m.cliDiagnosticFromStartup.value).toBe(false)
  })

  it('按需覆盖启动: 两者并存 → active = 按需结果, fromStartup false', async () => {
    novaApi.getAudioCliStartupDiagnostic.mockResolvedValue({ success: true, data: startupDiag([notFoundFinding]) })
    novaApi.diagnoseAudioCli.mockResolvedValue({ success: true, data: onDemandHealthy })
    const m = setup()
    await m.loadAudioCliStartupDiagnostic()
    expect(m.cliDiagnosticFromStartup.value).toBe(true)
    await m.runAudioCliDiagnostic()
    expect(m.cliActiveDiagnostic.value).toEqual(onDemandHealthy)
    expect(m.cliDiagnosticFromStartup.value).toBe(false)
  })
})

describe('[inc-353] 保存触发启动诊断失效与重拉', () => {
  const staleDiag = {
    configured: true,
    command: 'old-cli',
    commandFound: false,
    commandPath: null,
    wavRequired: false,
    ffmpegFound: false,
    findings: [{
      checkId: 'audio-cli/command-not-found',
      severity: 'error',
      message: 'cli command not found: old-cli',
      path: 'nova.audio.cli.command',
      fixHint: 'place it in PATH (detection never changes configuration automatically)',
      category: 'fix-now',
    }],
  }
  const freshDiag = {
    configured: true,
    command: 'new-cli',
    commandFound: true,
    commandPath: 'C:/tools/new-cli.exe',
    wavRequired: false,
    ffmpegFound: false,
    findings: [{
      checkId: 'audio-cli/placeholder-unset',
      severity: 'info',
      message: 'language placeholder not set',
      path: 'nova.audio.cli.language',
      fixHint: 'set it in settings',
      category: 'recommended',
    }],
  }

  it('save 成功: 清空本地启动结果并重拉(新结果回填)', async () => {
    novaApi.getAudioCliStartupDiagnostic
      .mockResolvedValueOnce({ success: true, data: staleDiag })
      .mockResolvedValueOnce({ success: true, data: freshDiag })
    configApi.set.mockResolvedValue({ success: true })
    const m = setup()
    await m.loadAudioCliStartupDiagnostic()
    expect(m.cliStartupDiagnostic.value).toEqual(staleDiag)
    await m.saveAudioCliSettings()
    // 保存后: 渲染端同步清空本地结果并重拉(pull-or-run 与主进程防抖复核共享)
    expect(novaApi.getAudioCliStartupDiagnostic).toHaveBeenCalledTimes(2)
    // 瞬态清空不可观测: 重拉 mock 在微任务内即解析回填新结果(见下方 freshDiag 断言)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(m.cliStartupDiagnostic.value).toEqual(freshDiag)
    expect(m.cliActiveDiagnostic.value).toEqual(freshDiag)
    expect(m.cliDiagnosticFromStartup.value).toBe(true)
  })

  it('save 失败: 启动结果保持不动(配置未保存, 结果仍有效)', async () => {
    novaApi.getAudioCliStartupDiagnostic.mockResolvedValue({ success: true, data: staleDiag })
    configApi.set.mockRejectedValue(new Error('ipc fail'))
    const m = setup()
    await m.loadAudioCliStartupDiagnostic()
    await m.saveAudioCliSettings()
    expect(m.cliStartupDiagnostic.value).toEqual(staleDiag)
    expect(novaApi.getAudioCliStartupDiagnostic).toHaveBeenCalledTimes(1)
    expect(ui.errors.length).toBe(1)
  })
})

describe('[inc-355] 诊断历史对比面(历史读取 + 时间线 + 相邻差分)', () => {
  const findingA = {
    checkId: 'audio-cli/command-not-found',
    severity: 'error',
    message: 'cli command not found: old-cli',
    path: 'nova.audio.cli.command',
    fixHint: 'place it in PATH',
    category: 'fix-now',
  }
  const findingB = {
    checkId: 'audio-cli/placeholder-unset',
    severity: 'info',
    message: 'language placeholder not set',
    path: 'nova.audio.cli.language',
    fixHint: 'set it in settings',
    category: 'recommended',
  }
  const findingC = {
    checkId: 'audio-cli/ffmpeg-missing',
    severity: 'error',
    message: 'ffmpeg not found',
    path: null,
    fixHint: 'install ffmpeg',
    category: 'fix-now',
  }
  function histEntry(ts: number, findings: unknown[]) {
    return {
      recordedAt: ts,
      diagnostic: {
        configured: true,
        command: 'whisper-cli',
        commandFound: true,
        commandPath: 'C:/tools/whisper-cli.exe',
        wavRequired: false,
        ffmpegFound: false,
        findings,
      },
    }
  }

  it('初始: cliDiagnosticHistory 为 null(未加载诚实态), rows 为空', () => {
    const m = setup()
    expect(m.cliDiagnosticHistory.value).toBeNull()
    expect(m.cliHistoryLoading.value).toBe(false)
    expect(m.cliHistoryRows.value).toEqual([])
  })

  it('加载成功: 时间线最新在前, 每行带与上一次运行的差分(SonarQube 语义)', async () => {
    const older = histEntry(1000, [findingA, findingB])
    const newer = histEntry(2000, [findingB, findingC])
    novaApi.getAudioCliDiagnosticHistory.mockResolvedValue({ success: true, data: [older, newer] })
    const m = setup()
    await m.loadAudioCliDiagnosticHistory()
    expect(m.cliDiagnosticHistory.value).toHaveLength(2)
    const rows = m.cliHistoryRows.value
    expect(rows).toHaveLength(2)
    expect(rows[0].recordedAt).toBe(2000)
    expect(rows[1].recordedAt).toBe(1000)
    // 最新行差: 较上次新增 ffmpeg-missing, 修复 command-not-found
    expect(rows[0].delta?.added.map((f) => f.checkId)).toEqual(['audio-cli/ffmpeg-missing'])
    expect(rows[0].delta?.removed.map((f) => f.checkId)).toEqual(['audio-cli/command-not-found'])
    // 最旧行无可比前次: delta null
    expect(rows[1].delta).toBeNull()
    expect(m.cliHistoryLoading.value).toBe(false)
    expect(ui.errors).toEqual([])
  })

  it('空历史: 已加载态(rows 空), 与未加载 null 区分', async () => {
    novaApi.getAudioCliDiagnosticHistory.mockResolvedValue({ success: true, data: [] })
    const m = setup()
    await m.loadAudioCliDiagnosticHistory()
    expect(m.cliDiagnosticHistory.value).toEqual([])
    expect(m.cliHistoryRows.value).toEqual([])
  })

  it('形状防御: 损坏条目剔除, 有效条目保留', async () => {
    const good = histEntry(1000, [])
    const bad = { recordedAt: 'nope', diagnostic: null }
    novaApi.getAudioCliDiagnosticHistory.mockResolvedValue({ success: true, data: [bad, good] })
    const m = setup()
    await m.loadAudioCliDiagnosticHistory()
    expect(m.cliDiagnosticHistory.value).toHaveLength(1)
    expect(m.cliDiagnosticHistory.value?.[0].recordedAt).toBe(1000)
  })

  it('失败响应: 错误提示直传, 历史保持 null', async () => {
    novaApi.getAudioCliDiagnosticHistory.mockResolvedValue({ success: false, error: 'boom' })
    const m = setup()
    await m.loadAudioCliDiagnosticHistory()
    expect(m.cliDiagnosticHistory.value).toBeNull()
    expect(ui.errors).toEqual(['boom'])
    expect(m.cliHistoryLoading.value).toBe(false)
  })

  it('加载异常: 失败提示携带错误信息, 历史保持 null', async () => {
    novaApi.getAudioCliDiagnosticHistory.mockRejectedValue(new Error('disk full'))
    const m = setup()
    await m.loadAudioCliDiagnosticHistory()
    expect(m.cliDiagnosticHistory.value).toBeNull()
    expect(ui.errors.length).toBe(1)
    expect(ui.errors[0]).toContain('models.cliHistoryFail')
    expect(ui.errors[0]).toContain('disk full')
  })
})

describe('[inc-356] 来源标签(历史 source 贯穿 + 文案映射)', () => {
  const baseDiag = {
    configured: true,
    command: 'whisper-cli',
    commandFound: true,
    commandPath: 'C:/tools/whisper-cli.exe',
    wavRequired: false,
    ffmpegFound: false,
    findings: [],
  }

  it('带 source 条目: 时间线行携带 source; 旧条目无 source 为 undefined', async () => {
    novaApi.getAudioCliDiagnosticHistory.mockResolvedValue({
      success: true,
      data: [
        { recordedAt: 1000, diagnostic: baseDiag },
        { recordedAt: 2000, diagnostic: baseDiag, source: 'startup' },
        { recordedAt: 3000, diagnostic: baseDiag, source: 'recheck' },
      ],
    })
    const m = setup()
    await m.loadAudioCliDiagnosticHistory()
    const rows = m.cliHistoryRows.value
    expect(rows).toHaveLength(3)
    // 最新在前: 3000(recheck) / 2000(startup) / 1000(无 source)
    expect(rows[0].source).toBe('recheck')
    expect(rows[1].source).toBe('startup')
    expect(rows[2].source).toBeUndefined()
  })

  it('formatHistorySource: 三种来源 + 缺失回退 + 未知值回退', () => {
    const m = setup()
    expect(m.formatHistorySource('startup')).toBe('models.cliHistorySourceStartup')
    expect(m.formatHistorySource('recheck')).toBe('models.cliHistorySourceRecheck')
    expect(m.formatHistorySource('pull')).toBe('models.cliHistorySourcePull')
    expect(m.formatHistorySource(undefined)).toBe('models.cliHistorySourceUnknown')
    expect(m.formatHistorySource('weird')).toBe('models.cliHistorySourceUnknown')
  })
})

describe('[inc-357] 历史行展开完整 findings 面', () => {
  const diag = {
    configured: true,
    command: 'whisper-cli',
    commandFound: true,
    commandPath: 'C:/tools/whisper-cli.exe',
    wavRequired: false,
    ffmpegFound: false,
    findings: [],
  }

  it('初始: cliHistoryExpandedRows 为空', () => {
    const m = setup()
    expect(m.cliHistoryExpandedRows.value).toEqual([])
  })

  it('toggle: 展开加入索引, 再切换移出; 多行共存按切换序', () => {
    const m = setup()
    m.toggleCliHistoryRow(1)
    expect(m.cliHistoryExpandedRows.value).toEqual([1])
    m.toggleCliHistoryRow(0)
    expect(m.cliHistoryExpandedRows.value).toEqual([1, 0])
    m.toggleCliHistoryRow(1)
    expect(m.cliHistoryExpandedRows.value).toEqual([0])
  })

  it('加载成功清空展开集合(行被替换, 旧索引失效)', async () => {
    novaApi.getAudioCliDiagnosticHistory.mockResolvedValue({
      success: true,
      data: [{ recordedAt: 1000, diagnostic: diag }],
    })
    const m = setup()
    await m.loadAudioCliDiagnosticHistory()
    m.toggleCliHistoryRow(0)
    expect(m.cliHistoryExpandedRows.value).toEqual([0])
    await m.loadAudioCliDiagnosticHistory()
    expect(m.cliHistoryExpandedRows.value).toEqual([])
  })

  it('加载失败保持展开集合(行未替换, 现有时效不丢)', async () => {
    novaApi.getAudioCliDiagnosticHistory
      .mockResolvedValueOnce({ success: true, data: [{ recordedAt: 1000, diagnostic: diag }] })
      .mockResolvedValueOnce({ success: false, error: 'boom' })
    const m = setup()
    await m.loadAudioCliDiagnosticHistory()
    m.toggleCliHistoryRow(0)
    await m.loadAudioCliDiagnosticHistory()
    expect(m.cliHistoryExpandedRows.value).toEqual([0])
  })

  it('空历史加载成功亦清空展开集合', async () => {
    novaApi.getAudioCliDiagnosticHistory.mockResolvedValue({ success: true, data: [] })
    const m = setup()
    m.toggleCliHistoryRow(3)
    await m.loadAudioCliDiagnosticHistory()
    expect(m.cliHistoryExpandedRows.value).toEqual([])
  })
})


describe('[inc-358] 诊断历史导出面', () => {
  it('导出成功: 对话框选路径 -> 主进程写信封 -> 成功提示', async () => {
    dialogApi.saveFile.mockResolvedValue({ canceled: false, filePath: 'C:/tmp/evidence.json' })
    novaApi.exportAudioCliDiagnosticHistory.mockResolvedValue({
      success: true,
      data: { path: 'C:/tmp/evidence.json', entryCount: 2 },
    })
    const m = setup()
    await m.exportAudioCliDiagnosticHistory()
    expect(dialogApi.saveFile).toHaveBeenCalledTimes(1)
    expect(novaApi.exportAudioCliDiagnosticHistory).toHaveBeenCalledWith({ path: 'C:/tmp/evidence.json' })
    expect(ui.success).toEqual(['models.cliHistoryExported'])
    expect(ui.errors).toEqual([])
    expect(m.cliHistoryExporting.value).toBe(false)
  })

  it('用户取消: 静默, 不调用导出通道', async () => {
    dialogApi.saveFile.mockResolvedValue({ canceled: true })
    const m = setup()
    await m.exportAudioCliDiagnosticHistory()
    expect(novaApi.exportAudioCliDiagnosticHistory).not.toHaveBeenCalled()
    expect(ui.success).toEqual([])
    expect(ui.errors).toEqual([])
    expect(m.cliHistoryExporting.value).toBe(false)
  })

  it('未返回路径且非取消: 静默', async () => {
    dialogApi.saveFile.mockResolvedValue({})
    const m = setup()
    await m.exportAudioCliDiagnosticHistory()
    expect(novaApi.exportAudioCliDiagnosticHistory).not.toHaveBeenCalled()
    expect(ui.errors).toEqual([])
    expect(m.cliHistoryExporting.value).toBe(false)
  })

  it('写失败: 呈现主进程错误文案', async () => {
    dialogApi.saveFile.mockResolvedValue({ canceled: false, filePath: 'C:/tmp/evidence.json' })
    novaApi.exportAudioCliDiagnosticHistory.mockResolvedValue({ success: false, error: 'EACCES' })
    const m = setup()
    await m.exportAudioCliDiagnosticHistory()
    expect(ui.errors).toEqual(['EACCES'])
    expect(m.cliHistoryExporting.value).toBe(false)
  })

  it('对话框异常: 错误文案含导出失败键', async () => {
    dialogApi.saveFile.mockRejectedValue(new Error('dialog down'))
    const m = setup()
    await m.exportAudioCliDiagnosticHistory()
    expect(ui.errors.length).toBe(1)
    expect(ui.errors[0]).toContain('models.cliHistoryExportFail')
    expect(m.cliHistoryExporting.value).toBe(false)
  })

  it('exporting 标志: 在飞 true, 完成 false', async () => {
    let release: (v: { canceled: boolean }) => void = () => {}
    dialogApi.saveFile.mockReturnValue(new Promise((resolve) => { release = resolve }))
    const m = setup()
    const p = m.exportAudioCliDiagnosticHistory()
    await new Promise((r) => setTimeout(r, 0))
    expect(m.cliHistoryExporting.value).toBe(true)
    release({ canceled: true })
    await p
    expect(m.cliHistoryExporting.value).toBe(false)
  })
})


describe('[inc-359] finding 过滤面', () => {
  const findingError = { checkId: 'audio-cli/command-not-found', severity: 'error', message: 'm-err', path: 'nova.audio.cli.command', fixHint: 'h1', category: 'fix-now' }
  const findingInfo = { checkId: 'audio-cli/candidates-detected', severity: 'info', message: 'm-info', path: null, fixHint: 'h2', category: 'recommended' }
  const findingInfo2 = { checkId: 'audio-cli/candidates-detected', severity: 'info', message: 'm-info2', path: null, fixHint: 'h3', category: 'recommended' }

  async function runWithFindings(findings: unknown[]) {
    novaApi.diagnoseAudioCli.mockResolvedValue({
      success: true,
      data: { configured: true, command: 'whisper-cli', commandFound: false, commandPath: null, wavRequired: false, ffmpegFound: false, findings },
    })
    const m = setup()
    await m.runAudioCliDiagnostic()
    return m
  }

  it('默认: 三 severity 全可见, 面板 findings 全量且计数与选项准确', async () => {
    const m = await runWithFindings([findingError, findingInfo])
    expect(m.cliPanelFindings.value).toHaveLength(2)
    expect(m.cliFindingSeverityCounts.value).toEqual({ info: 1, warning: 0, error: 1 })
    expect(m.cliFindingCheckIdOptions.value).toEqual(['audio-cli/command-not-found', 'audio-cli/candidates-detected'])
  })

  it('取消勾选 error: 面板排除该级, 计数保持未过滤口径', async () => {
    const m = await runWithFindings([findingError, findingInfo])
    m.cliFindingSeverityShown.value.error = false
    expect(m.cliPanelFindings.value).toHaveLength(1)
    expect(m.cliPanelFindings.value[0].checkId).toBe('audio-cli/candidates-detected')
    expect(m.cliFindingSeverityCounts.value.error).toBe(1)
  })

  it('全取消勾选: 面板空(模板渲染诚实空态, 不复用健康行)', async () => {
    const m = await runWithFindings([findingError])
    m.cliFindingSeverityShown.value.error = false
    expect(m.cliPanelFindings.value).toHaveLength(0)
  })

  it('checkId 单选 only: 仅看该检查; 选项去重', async () => {
    const m = await runWithFindings([findingError, findingInfo, findingInfo2])
    expect(m.cliFindingCheckIdOptions.value).toHaveLength(2)
    m.cliFindingCheckIdFilter.value = 'audio-cli/candidates-detected'
    expect(m.cliPanelFindings.value).toHaveLength(2)
    m.cliFindingCheckIdFilter.value = ''
    expect(m.cliPanelFindings.value).toHaveLength(3)
  })

  it('组合语义 AND: severity 隐藏时该 checkId 亦不呈现', async () => {
    const m = await runWithFindings([findingError, findingInfo])
    m.cliFindingSeverityShown.value.error = false
    m.cliFindingCheckIdFilter.value = 'audio-cli/command-not-found'
    expect(m.cliPanelFindings.value).toHaveLength(0)
  })

  it('过滤状态跨诊断重跑保持(无隐藏自动重置)', async () => {
    const m = await runWithFindings([findingError, findingInfo])
    m.cliFindingSeverityShown.value.error = false
    novaApi.diagnoseAudioCli.mockResolvedValue({
      success: true,
      data: { configured: true, command: 'whisper-cli', commandFound: false, commandPath: null, wavRequired: false, ffmpegFound: false, findings: [findingInfo2] },
    })
    await m.runAudioCliDiagnostic()
    expect(m.cliFindingSeverityShown.value.error).toBe(false)
    expect(m.cliPanelFindings.value).toHaveLength(1)
    expect(m.cliPanelFindings.value[0].message).toBe('m-info2')
  })

  it('无激活诊断: 面板 findings 空数组, 选项空, 计数全零', () => {
    const m = setup()
    expect(m.cliPanelFindings.value).toEqual([])
    expect(m.cliFindingCheckIdOptions.value).toEqual([])
    expect(m.cliFindingSeverityCounts.value).toEqual({ info: 0, warning: 0, error: 0 })
  })
})

describe('[inc-361] finding 本地化映射面(checkId 身份键 -> i18n 模板)', () => {
  function spySetup() {
    const calls: Array<[string, Record<string, unknown> | undefined]> = []
    const spyT = (key: string, named?: Record<string, unknown>) => {
      calls.push([key, named])
      return key
    }
    const m = useAudioCliSettings({ t: spyT })
    return { m, calls }
  }

  function diag(command: string | null): AudioCliDiagnosticView {
    return {
      configured: true,
      command,
      commandFound: command !== null,
      commandPath: command ? 'C:/tools/whisper.exe' : null,
      wavRequired: false,
      ffmpegFound: true,
      findings: [],
    }
  }

  function finding(over: Partial<AudioCliFindingView>): AudioCliFindingView {
    return {
      checkId: 'audio-cli/command-not-found',
      severity: 'error',
      message: 'raw message',
      path: null,
      fixHint: 'raw hint',
      category: 'fix-now',
      ...over,
    }
  }

  it('command-not-found message: 有 diagnostic -> i18n 键 + command 具名插值', () => {
    const { m, calls } = spySetup()
    const f = finding({ checkId: 'audio-cli/command-not-found', message: 'cli command not found: whisper-cli' })
    expect(m.formatFindingMessage(f, diag('whisper-cli'))).toBe('models.cliDiagMsgCommandNotFound')
    expect(calls).toEqual([['models.cliDiagMsgCommandNotFound', { command: 'whisper-cli' }]])
  })

  it('command-not-found message: 无 diagnostic -> 原串回退', () => {
    const { m, calls } = spySetup()
    const f = finding({ checkId: 'audio-cli/command-not-found', message: 'cli command not found: whisper-cli' })
    expect(m.formatFindingMessage(f)).toBe('cli command not found: whisper-cli')
    expect(calls).toEqual([])
  })

  it('ffmpeg-not-found message: 静态 i18n 键无 named', () => {
    const { m, calls } = spySetup()
    const f = finding({ checkId: 'audio-cli/ffmpeg-not-found', message: 'ffmpeg not found' })
    expect(m.formatFindingMessage(f)).toBe('models.cliDiagMsgFfmpegNotFound')
    expect(calls).toEqual([['models.cliDiagMsgFfmpegNotFound', undefined]])
  })

  it('placeholder-unset language 变体: token 与 path 具名插值', () => {
    const { m, calls } = spySetup()
    const f = finding({
      checkId: 'audio-cli/placeholder-unset',
      severity: 'info',
      message: 'args template references {{Language}} but not set',
      path: 'nova.audio.cli.language',
    })
    expect(m.formatFindingMessage(f)).toBe('models.cliDiagMsgPlaceholderUnset')
    expect(calls).toEqual([['models.cliDiagMsgPlaceholderUnset', { token: '{{Language}}', path: 'nova.audio.cli.language' }]])
  })

  it('placeholder-unset prompt 变体: token 与 path 具名插值', () => {
    const { m, calls } = spySetup()
    const f = finding({
      checkId: 'audio-cli/placeholder-unset',
      severity: 'info',
      path: 'nova.audio.cli.prompt',
    })
    expect(m.formatFindingMessage(f)).toBe('models.cliDiagMsgPlaceholderUnset')
    expect(calls).toEqual([['models.cliDiagMsgPlaceholderUnset', { token: '{{Prompt}}', path: 'nova.audio.cli.prompt' }]])
  })

  it('candidates-detected: 前缀命中 -> 提取候选列表具名插值', () => {
    const { m, calls } = spySetup()
    const f = finding({
      checkId: 'audio-cli/candidates-detected',
      severity: 'info',
      message: 'detected local CLIs: whisper @ C:/w.exe',
    })
    expect(m.formatFindingMessage(f)).toBe('models.cliDiagMsgCandidates')
    expect(calls).toEqual([['models.cliDiagMsgCandidates', { candidates: 'whisper @ C:/w.exe' }]])
  })

  it('candidates-detected: 前缀不匹配 -> 原串回退', () => {
    const { m, calls } = spySetup()
    const f = finding({
      checkId: 'audio-cli/candidates-detected',
      severity: 'info',
      message: 'some other wording',
    })
    expect(m.formatFindingMessage(f)).toBe('some other wording')
    expect(calls).toEqual([])
  })

  it('未知 checkId: message 与 fixHint 均原串回退', () => {
    const { m, calls } = spySetup()
    const f = finding({ checkId: 'audio-cli/future-check', message: 'future message', fixHint: 'future hint' })
    expect(m.formatFindingMessage(f)).toBe('future message')
    expect(m.formatFindingFixHint(f)).toBe('future hint')
    expect(calls).toEqual([])
  })

  it('fixHint 映射: command-not-found 有/无 diagnostic 两态', () => {
    const { m, calls } = spySetup()
    const f = finding({ checkId: 'audio-cli/command-not-found' })
    expect(m.formatFindingFixHint(f, diag('whisper-cli'))).toBe('models.cliDiagHintCommandNotFound')
    expect(calls).toEqual([['models.cliDiagHintCommandNotFound', { command: 'whisper-cli' }]])
    expect(m.formatFindingFixHint(f)).toBe('raw hint')
  })

  it('fixHint 映射: ffmpeg/placeholder/candidates 三键', () => {
    const { m, calls } = spySetup()
    expect(m.formatFindingFixHint(finding({ checkId: 'audio-cli/ffmpeg-not-found' }))).toBe('models.cliDiagHintFfmpegNotFound')
    expect(m.formatFindingFixHint(finding({ checkId: 'audio-cli/placeholder-unset', path: 'nova.audio.cli.language' }))).toBe('models.cliDiagHintPlaceholderUnset')
    expect(m.formatFindingFixHint(finding({ checkId: 'audio-cli/candidates-detected' }))).toBe('models.cliDiagHintCandidates')
    expect(calls).toHaveLength(3)
    expect(calls[1]).toEqual(['models.cliDiagHintPlaceholderUnset', { token: '{{Language}}', path: 'nova.audio.cli.language' }])
  })

  it('formatHistoryFindings: 本地化串接与向后兼容单参调用', () => {
    const { m } = spySetup()
    const known = finding({ checkId: 'audio-cli/ffmpeg-not-found', message: 'ffmpeg missing' })
    const unknown = finding({ checkId: 'audio-cli/future-check', message: 'future message' })
    expect(m.formatHistoryFindings([known, unknown])).toBe('models.cliDiagMsgFfmpegNotFound; future message')
    expect(m.formatHistoryFindings([known], diag('whisper-cli'))).toBe('models.cliDiagMsgFfmpegNotFound')
    expect(m.formatHistoryFindings([finding({ checkId: 'audio-cli/command-not-found', message: 'not found: x' })])).toBe('not found: x')
  })
})

describe('[inc-362] finding category 显示名映射面', () => {
  function spySetup() {
    const calls: Array<[string, Record<string, unknown> | undefined]> = []
    const spyT = (key: string, named?: Record<string, unknown>) => {
      calls.push([key, named])
      return key
    }
    const m = useAudioCliSettings({ t: spyT })
    return { m, calls }
  }

  it('fix-now -> models.cliFindingCategoryFixNow 无 named', () => {
    const { m, calls } = spySetup()
    expect(m.formatFindingCategory('fix-now')).toBe('models.cliFindingCategoryFixNow')
    expect(calls).toEqual([['models.cliFindingCategoryFixNow', undefined]])
  })

  it('recommended -> models.cliFindingCategoryRecommended 无 named', () => {
    const { m, calls } = spySetup()
    expect(m.formatFindingCategory('recommended')).toBe('models.cliFindingCategoryRecommended')
    expect(calls).toEqual([['models.cliFindingCategoryRecommended', undefined]])
  })

  it('historical -> models.cliFindingCategoryHistorical(预留档)', () => {
    const { m, calls } = spySetup()
    expect(m.formatFindingCategory('historical')).toBe('models.cliFindingCategoryHistorical')
    expect(calls).toEqual([['models.cliFindingCategoryHistorical', undefined]])
  })

  it('未知 category -> 原串回退(未来优先级档前向兼容)', () => {
    const { m, calls } = spySetup()
    expect(m.formatFindingCategory('future-tier')).toBe('future-tier')
    expect(calls).toEqual([])
  })
})

describe('[inc-363] category 过滤面', () => {
  const findingFixNow = { checkId: 'audio-cli/command-not-found', severity: 'error', message: 'm-err', path: 'nova.audio.cli.command', fixHint: 'h1', category: 'fix-now' }
  const findingRec = { checkId: 'audio-cli/candidates-detected', severity: 'info', message: 'm-info', path: null, fixHint: 'h2', category: 'recommended' }
  const findingFuture = { checkId: 'audio-cli/legacy-config', severity: 'info', message: 'm-future', path: null, fixHint: 'h3', category: 'deprecated-key' }

  async function runWithFindings(findings: unknown[]) {
    novaApi.diagnoseAudioCli.mockResolvedValue({
      success: true,
      data: { configured: true, command: 'whisper-cli', commandFound: false, commandPath: null, wavRequired: false, ffmpegFound: false, findings },
    })
    const m = setup()
    await m.runAudioCliDiagnostic()
    return m
  }

  it('默认: category 全部, 面板全量, 选项按出现顺序去重', async () => {
    const m = await runWithFindings([findingFixNow, findingRec, findingFuture])
    expect(m.cliFindingCategoryFilter.value).toBe('')
    expect(m.cliPanelFindings.value).toHaveLength(3)
    expect(m.cliFindingCategoryOptions.value).toEqual(['fix-now', 'recommended', 'deprecated-key'])
  })

  it('category 单选 only: 仅看该优先级档; 空串回全量', async () => {
    const m = await runWithFindings([findingFixNow, findingRec, findingFuture])
    m.cliFindingCategoryFilter.value = 'recommended'
    expect(m.cliPanelFindings.value).toHaveLength(1)
    expect(m.cliPanelFindings.value[0].message).toBe('m-info')
    m.cliFindingCategoryFilter.value = ''
    expect(m.cliPanelFindings.value).toHaveLength(3)
  })

  it('组合语义 AND: checkId 匹配但 category 不匹配亦不呈现', async () => {
    const m = await runWithFindings([findingFixNow, findingRec])
    m.cliFindingCheckIdFilter.value = 'audio-cli/command-not-found'
    m.cliFindingCategoryFilter.value = 'recommended'
    expect(m.cliPanelFindings.value).toHaveLength(0)
    m.cliFindingCategoryFilter.value = 'fix-now'
    expect(m.cliPanelFindings.value).toHaveLength(1)
  })

  it('未来优先级档: 自动入选项且可过滤(未知值原串回退)', async () => {
    const m = await runWithFindings([findingFuture])
    expect(m.cliFindingCategoryOptions.value).toEqual(['deprecated-key'])
    m.cliFindingCategoryFilter.value = 'deprecated-key'
    expect(m.cliPanelFindings.value).toHaveLength(1)
    expect(m.formatFindingCategory('deprecated-key')).toBe('deprecated-key')
  })

  it('过滤状态跨诊断重跑保持(无隐藏自动重置)', async () => {
    const m = await runWithFindings([findingFixNow, findingRec])
    m.cliFindingCategoryFilter.value = 'recommended'
    novaApi.diagnoseAudioCli.mockResolvedValue({
      success: true,
      data: { configured: true, command: 'whisper-cli', commandFound: false, commandPath: null, wavRequired: false, ffmpegFound: false, findings: [findingFuture] },
    })
    await m.runAudioCliDiagnostic()
    expect(m.cliFindingCategoryFilter.value).toBe('recommended')
    expect(m.cliPanelFindings.value).toHaveLength(0)
  })

  it('无激活诊断: category 选项空', () => {
    const m = setup()
    expect(m.cliFindingCategoryOptions.value).toEqual([])
    expect(m.cliPanelFindings.value).toEqual([])
  })
})

describe('useAudioCliSettings: inc-364 过滤配置会话持久化面', () => {
  it('加载恢复: severity 与过滤键逐键恢复', async () => {
    configApi.get.mockImplementation((key: string) => {
      if (key === 'nova.audio.cli.filter.severityInfo') return Promise.resolve({ data: false })
      if (key === 'nova.audio.cli.filter.checkId') return Promise.resolve({ data: 'audio-cli/command-not-found' })
      if (key === 'nova.audio.cli.filter.category') return Promise.resolve({ data: 'fix-now' })
      return Promise.resolve(undefined)
    })
    const m = setup()
    await m.loadAudioCliFilterSettings()
    expect(m.cliFindingSeverityShown.value.info).toBe(false)
    expect(m.cliFindingSeverityShown.value.warning).toBe(true)
    expect(m.cliFindingSeverityShown.value.error).toBe(true)
    expect(m.cliFindingCheckIdFilter.value).toBe('audio-cli/command-not-found')
    expect(m.cliFindingCategoryFilter.value).toBe('fix-now')
  })

  it('无持久化值: 默认全显与全类别', async () => {
    const m = setup()
    await m.loadAudioCliFilterSettings()
    expect(m.cliFindingSeverityShown.value).toEqual({ info: true, warning: true, error: true })
    expect(m.cliFindingCheckIdFilter.value).toBe('')
    expect(m.cliFindingCategoryFilter.value).toBe('')
  })

  it('损坏值逐键回退: severity 非布尔回 true, 过滤键非字符串回空串', async () => {
    configApi.get.mockImplementation((key: string) => {
      if (key === 'nova.audio.cli.filter.severityWarning') return Promise.resolve({ data: 'yes' })
      if (key === 'nova.audio.cli.filter.checkId') return Promise.resolve({ data: 42 })
      return Promise.resolve(undefined)
    })
    const m = setup()
    await m.loadAudioCliFilterSettings()
    expect(m.cliFindingSeverityShown.value.warning).toBe(true)
    expect(m.cliFindingCheckIdFilter.value).toBe('')
    expect(m.cliFindingCategoryFilter.value).toBe('')
  })

  it('load 后写回: severity 切换写三布尔键', async () => {
    const m = setup()
    await m.loadAudioCliFilterSettings()
    m.cliFindingSeverityShown.value.error = false
    await nextTick()
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.cli.filter.severityError', false)
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.cli.filter.severityInfo', true)
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.cli.filter.severityWarning', true)
  })

  it('load 后写回: checkId 与 category 变更各自写回', async () => {
    const m = setup()
    await m.loadAudioCliFilterSettings()
    m.cliFindingCheckIdFilter.value = 'audio-cli/command-not-found'
    m.cliFindingCategoryFilter.value = 'fix-now'
    await nextTick()
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.cli.filter.checkId', 'audio-cli/command-not-found')
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.cli.filter.category', 'fix-now')
  })

  it('load 前不写回: 恢复完成前的变更不写回', async () => {
    const m = setup()
    m.cliFindingCheckIdFilter.value = 'audio-cli/command-not-found'
    m.cliFindingCategoryFilter.value = 'fix-now'
    await nextTick()
    expect(configApi.set).not.toHaveBeenCalled()
  })

  it('load 赋值本身不触发写回: 每次挂载无冗余落盘', async () => {
    configApi.get.mockImplementation((key: string) => {
      if (key === 'nova.audio.cli.filter.severityInfo') return Promise.resolve({ data: false })
      return Promise.resolve(undefined)
    })
    const m = setup()
    await m.loadAudioCliFilterSettings()
    expect(configApi.set).not.toHaveBeenCalled()
  })

  it('持久化失败 fail-open: 写回异常不崩, 会话内状态保留', async () => {
    configApi.set.mockRejectedValue(new Error('boom'))
    const m = setup()
    await m.loadAudioCliFilterSettings()
    m.cliFindingCheckIdFilter.value = 'audio-cli/command-not-found'
    await nextTick()
    expect(configApi.set).toHaveBeenCalledTimes(1)
    expect(m.cliFindingCheckIdFilter.value).toBe('audio-cli/command-not-found')
  })
})

describe('[inc-365] warning 级检查面本地化映射(args-invalid-format + config-value-unused)', () => {
  function spySetup() {
    const calls: Array<[string, Record<string, unknown> | undefined]> = []
    const spyT = (key: string, named?: Record<string, unknown>) => {
      calls.push([key, named])
      return key
    }
    const m = useAudioCliSettings({ t: spyT })
    return { m, calls }
  }

  function finding(over: Partial<AudioCliFindingView>): AudioCliFindingView {
    return {
      checkId: 'audio-cli/args-invalid-format',
      severity: 'warning',
      message: 'raw message',
      path: null,
      fixHint: 'raw hint',
      category: 'fix-now',
      ...over,
    }
  }

  it('args-invalid-format: message 与 fixHint 静态 i18n 键无 named', () => {
    const { m, calls } = spySetup()
    const f = finding({})
    expect(m.formatFindingMessage(f)).toBe('models.cliDiagMsgArgsInvalidFormat')
    expect(m.formatFindingFixHint(f)).toBe('models.cliDiagHintArgsInvalidFormat')
    expect(calls).toEqual([
      ['models.cliDiagMsgArgsInvalidFormat', undefined],
      ['models.cliDiagHintArgsInvalidFormat', undefined],
    ])
  })

  it('config-value-unused language 变体: message 与 fixHint token+path 具名插值', () => {
    const { m, calls } = spySetup()
    const f = finding({ checkId: 'audio-cli/config-value-unused', path: 'nova.audio.cli.language', category: 'recommended' })
    expect(m.formatFindingMessage(f)).toBe('models.cliDiagMsgConfigValueUnused')
    expect(m.formatFindingFixHint(f)).toBe('models.cliDiagHintConfigValueUnused')
    expect(calls).toEqual([
      ['models.cliDiagMsgConfigValueUnused', { token: '{{Language}}', path: 'nova.audio.cli.language' }],
      ['models.cliDiagHintConfigValueUnused', { token: '{{Language}}', path: 'nova.audio.cli.language' }],
    ])
  })

  it('config-value-unused prompt 变体: token 推导循 path', () => {
    const { m, calls } = spySetup()
    const f = finding({ checkId: 'audio-cli/config-value-unused', path: 'nova.audio.cli.prompt', category: 'recommended' })
    expect(m.formatFindingMessage(f)).toBe('models.cliDiagMsgConfigValueUnused')
    expect(calls[0]).toEqual([
      'models.cliDiagMsgConfigValueUnused',
      { token: '{{Prompt}}', path: 'nova.audio.cli.prompt' },
    ])
  })
})

describe('[inc-366] finding 确认面(acknowledgedCheckIds allowlist)', () => {
  const ackKey = 'nova.audio.cli.acknowledgedCheckIds'
  const findingError = { checkId: 'audio-cli/command-not-found', severity: 'error', message: 'm-err', path: 'nova.audio.cli.command', fixHint: 'h1', category: 'fix-now' }
  const findingInfo = { checkId: 'audio-cli/candidates-detected', severity: 'info', message: 'm-info', path: null, fixHint: 'h2', category: 'recommended' }

  async function runWithFindings(findings: unknown[]) {
    novaApi.diagnoseAudioCli.mockResolvedValue({
      success: true,
      data: { configured: true, command: 'whisper-cli', commandFound: false, commandPath: null, wavRequired: false, ffmpegFound: false, findings },
    })
    const m = setup()
    await m.runAudioCliDiagnostic()
    return m
  }

  it('加载恢复: 持久化 acknowledged 集恢复(元素级防御 + 去重)', async () => {
    configApi.get.mockImplementation((key: string) => {
      if (key === ackKey) return Promise.resolve({ data: ['audio-cli/command-not-found', 'audio-cli/candidates-detected', 'audio-cli/command-not-found'] })
      return Promise.resolve(undefined)
    })
    const m = setup()
    await m.loadAudioCliAcknowledgedSettings()
    expect(m.cliAcknowledgedCheckIds.value).toEqual(['audio-cli/command-not-found', 'audio-cli/candidates-detected'])
  })

  it('无持久化值: 默认空集', async () => {
    const m = setup()
    await m.loadAudioCliAcknowledgedSettings()
    expect(m.cliAcknowledgedCheckIds.value).toEqual([])
  })

  it('损坏值防御: 非数组保持默认, 混合元素过滤 + 去重', async () => {
    configApi.get.mockImplementation((key: string) => {
      if (key === ackKey) return Promise.resolve({ data: ['a-check', 42, null, 'a-check', 'b-check'] })
      return Promise.resolve(undefined)
    })
    const m1 = setup()
    await m1.loadAudioCliAcknowledgedSettings()
    expect(m1.cliAcknowledgedCheckIds.value).toEqual(['a-check', 'b-check'])
    configApi.get.mockImplementation((key: string) => {
      if (key === ackKey) return Promise.resolve({ data: 'not-an-array' })
      return Promise.resolve(undefined)
    })
    const m2 = setup()
    await m2.loadAudioCliAcknowledgedSettings()
    expect(m2.cliAcknowledgedCheckIds.value).toEqual([])
  })

  it('acknowledge 写回: 去重追加; 重复确认不再写回', async () => {
    const m = setup()
    await m.loadAudioCliAcknowledgedSettings()
    m.acknowledgeCliFinding('a-check')
    await nextTick()
    expect(configApi.set).toHaveBeenCalledTimes(1)
    expect(configApi.set).toHaveBeenCalledWith(ackKey, ['a-check'])
    m.acknowledgeCliFinding('a-check')
    await nextTick()
    expect(configApi.set).toHaveBeenCalledTimes(1)
    expect(m.cliAcknowledgedCheckIds.value).toEqual(['a-check'])
  })

  it('unacknowledge 与 clear 各自写回', async () => {
    const m = setup()
    await m.loadAudioCliAcknowledgedSettings()
    m.acknowledgeCliFinding('a-check')
    m.acknowledgeCliFinding('b-check')
    await nextTick()
    expect(configApi.set).toHaveBeenCalledWith(ackKey, ['a-check', 'b-check'])
    m.unacknowledgeCliFinding('a-check')
    await nextTick()
    expect(configApi.set).toHaveBeenCalledWith(ackKey, ['b-check'])
    expect(m.cliAcknowledgedCheckIds.value).toEqual(['b-check'])
    m.clearCliAcknowledgedFindings()
    await nextTick()
    expect(configApi.set).toHaveBeenCalledWith(ackKey, [])
    expect(m.cliAcknowledgedCheckIds.value).toEqual([])
  })

  it('面板第四轴: acknowledged checkId 从 cliPanelFindings 排除 + hiddenCount 披露', async () => {
    const m = await runWithFindings([findingError, findingInfo])
    expect(m.cliPanelFindings.value).toHaveLength(2)
    expect(m.cliAcknowledgedHiddenCount.value).toBe(0)
    m.acknowledgeCliFinding('audio-cli/command-not-found')
    expect(m.cliPanelFindings.value).toHaveLength(1)
    expect(m.cliPanelFindings.value[0].checkId).toBe('audio-cli/candidates-detected')
    expect(m.cliAcknowledgedHiddenCount.value).toBe(1)
  })

  it('确认轴与既有过滤轴 AND 叠加', async () => {
    const m = await runWithFindings([findingError, findingInfo])
    m.cliFindingCheckIdFilter.value = 'audio-cli/candidates-detected'
    m.acknowledgeCliFinding('audio-cli/candidates-detected')
    expect(m.cliPanelFindings.value).toHaveLength(0)
    expect(m.cliAcknowledgedHiddenCount.value).toBe(1)
  })

  it('load 前不写回: 恢复完成前的确认不写回', async () => {
    const m = setup()
    m.acknowledgeCliFinding('a-check')
    await nextTick()
    expect(configApi.set).not.toHaveBeenCalled()
    expect(m.cliAcknowledgedCheckIds.value).toEqual(['a-check'])
  })

  it('load 赋值本身不触发写回: 恢复无冗余落盘', async () => {
    configApi.get.mockImplementation((key: string) => {
      if (key === ackKey) return Promise.resolve({ data: ['a-check'] })
      return Promise.resolve(undefined)
    })
    const m = setup()
    await m.loadAudioCliAcknowledgedSettings()
    expect(configApi.set).not.toHaveBeenCalled()
  })

  it('读失败 fail-open: 保持默认空集不崩', async () => {
    configApi.get.mockRejectedValue(new Error('boom'))
    const m = setup()
    await m.loadAudioCliAcknowledgedSettings()
    expect(m.cliAcknowledgedCheckIds.value).toEqual([])
  })
})

describe('[inc-367] args 空元素检查面本地化映射', () => {
  function spySetup() {
    const calls: Array<[string, Record<string, unknown> | undefined]> = []
    const spyT = (key: string, named?: Record<string, unknown>) => {
      calls.push([key, named])
      return key
    }
    const m = useAudioCliSettings({ t: spyT })
    return { m, calls }
  }

  it('message: count 具名插值(candidates-detected 切片先例)', () => {
    const { m, calls } = spySetup()
    const f: AudioCliFindingView = {
      checkId: 'audio-cli/args-empty-element',
      severity: 'warning',
      message: 'nova.audio.cli.args contains 2 empty or whitespace-only element(s) (the values are passed to the CLI verbatim)',
      path: 'nova.audio.cli.args',
      fixHint: 'remove the empty elements from the args template (detection never changes configuration automatically)',
      category: 'recommended',
    }
    expect(m.formatFindingMessage(f)).toBe('models.cliDiagMsgArgsEmptyElement')
    expect(calls).toEqual([['models.cliDiagMsgArgsEmptyElement', { count: 2 }]])
  })

  it('fixHint: 静态键无 named', () => {
    const { m, calls } = spySetup()
    const f: AudioCliFindingView = {
      checkId: 'audio-cli/args-empty-element',
      severity: 'warning',
      message: 'raw message',
      path: 'nova.audio.cli.args',
      fixHint: 'raw hint',
      category: 'recommended',
    }
    expect(m.formatFindingFixHint(f)).toBe('models.cliDiagHintArgsEmptyElement')
    expect(calls).toEqual([['models.cliDiagHintArgsEmptyElement', undefined]])
  })

  it('message 不符形态 / count 非正 → 回退原串', () => {
    const { m, calls } = spySetup()
    const base: AudioCliFindingView = {
      checkId: 'audio-cli/args-empty-element',
      severity: 'warning',
      message: 'raw message',
      path: 'nova.audio.cli.args',
      fixHint: 'raw hint',
      category: 'recommended',
    }
    expect(m.formatFindingMessage(base)).toBe('raw message')
    const zero: AudioCliFindingView = {
      ...base,
      message: 'nova.audio.cli.args contains 0 empty or whitespace-only element(s)',
    }
    expect(m.formatFindingMessage(zero)).toBe('nova.audio.cli.args contains 0 empty or whitespace-only element(s)')
    expect(calls).toHaveLength(0)
  })
})

describe('[inc-368] docsUrl 字段面: 视图镜像原样贯穿', () => {
  it('诊断结果 docsUrl 原样贯穿面板 findings(IPC 无逐字段拷贝)', async () => {
    const docsUrl = 'https://github.com/chichengzibu/newworld/blob/master/docs/release/research-args-empty-element-check-2026-12-14.md'
    const diag = { configured: true, command: 'whisper-cli', commandFound: true, commandPath: 'C:/tools/whisper-cli.exe', wavRequired: false, ffmpegFound: true, findings: [ { checkId: 'audio-cli/args-empty-element', severity: 'warning', message: 'raw message', path: 'nova.audio.cli.args', fixHint: 'raw hint', category: 'recommended', docsUrl } ] }
    novaApi.diagnoseAudioCli.mockResolvedValue({ success: true, data: diag })
    const m = setup()
    await m.runAudioCliDiagnostic()
    expect(m.cliDiagnostic.value?.findings[0].docsUrl).toBe(docsUrl)
  })

  it('旧条目无 docsUrl → undefined(渲染端 v-if 前向兼容)', async () => {
    const diag = { configured: true, command: 'whisper-cli', commandFound: true, commandPath: null, wavRequired: false, ffmpegFound: false, findings: [ { checkId: 'audio-cli/command-not-found', severity: 'error', message: 'raw message', path: 'nova.audio.cli.command', fixHint: 'raw hint', category: 'fix-now' } ] }
    novaApi.diagnoseAudioCli.mockResolvedValue({ success: true, data: diag })
    const m = setup()
    await m.runAudioCliDiagnostic()
    expect(m.cliDiagnostic.value?.findings[0].docsUrl).toBeUndefined()
  })
})

describe('[inc-369] 启动诊断时间戳面: 信封 ranAt 贯穿与防御', () => {
  it('ranAt 数值贯穿: cliStartupDiagnosticAt 填充', async () => {
    novaApi.getAudioCliStartupDiagnostic.mockResolvedValue({
      success: true,
      data: { configured: true, command: 'whisper-cli', commandFound: true, commandPath: 'C:/tools/whisper-cli.exe', wavRequired: false, ffmpegFound: true, findings: [] },
      ranAt: 1734192000000,
    })
    const m = setup()
    await m.loadAudioCliStartupDiagnostic()
    expect(m.cliStartupDiagnosticAt.value).toBe(1734192000000)
  })

  it('旧信封无 ranAt → null(前向兼容不伪报新鲜度)', async () => {
    novaApi.getAudioCliStartupDiagnostic.mockResolvedValue({
      success: true,
      data: { configured: true, command: 'whisper-cli', commandFound: true, commandPath: null, wavRequired: false, ffmpegFound: false, findings: [] },
    })
    const m = setup()
    await m.loadAudioCliStartupDiagnostic()
    expect(m.cliStartupDiagnostic.value).not.toBeNull()
    expect(m.cliStartupDiagnosticAt.value).toBeNull()
  })

  it('ranAt 非数值 → null(形状防御)', async () => {
    novaApi.getAudioCliStartupDiagnostic.mockResolvedValue({
      success: true,
      data: { configured: false, command: null, commandFound: false, commandPath: null, wavRequired: false, ffmpegFound: false, findings: [] },
      ranAt: 'not-a-number',
    })
    const m = setup()
    await m.loadAudioCliStartupDiagnostic()
    expect(m.cliStartupDiagnostic.value).not.toBeNull()
    expect(m.cliStartupDiagnosticAt.value).toBeNull()
  })
})


describe('[inc-370] 诊断历史导入面', () => {
  it('用户取消: 静默, 不发起 IPC', async () => {
    dialogApi.openFile.mockResolvedValue({ canceled: true, filePaths: [] })
    const m = setup()
    await m.importAudioCliDiagnosticHistory()
    expect(novaApi.importAudioCliDiagnosticHistory).not.toHaveBeenCalled()
    expect(ui.success).toHaveLength(0)
    expect(ui.errors).toHaveLength(0)
    expect(m.cliHistoryImporting.value).toBe(false)
  })

  it('filePaths 为空数组(未选文件): 静默', async () => {
    dialogApi.openFile.mockResolvedValue({ canceled: false, filePaths: [] })
    const m = setup()
    await m.importAudioCliDiagnosticHistory()
    expect(novaApi.importAudioCliDiagnosticHistory).not.toHaveBeenCalled()
    expect(ui.errors).toHaveLength(0)
  })

  it('导入成功: 计数提示 + 历史重拉刷新', async () => {
    dialogApi.openFile.mockResolvedValue({ canceled: false, filePaths: ['C:/tools/import.json'] })
    novaApi.importAudioCliDiagnosticHistory.mockResolvedValue({ success: true, data: { imported: 3, skipped: 1 } })
    novaApi.getAudioCliDiagnosticHistory.mockResolvedValue({ success: true, data: [] })
    const m = setup()
    await m.importAudioCliDiagnosticHistory()
    expect(novaApi.importAudioCliDiagnosticHistory).toHaveBeenCalledWith({ path: 'C:/tools/import.json' })
    expect(ui.success[0]).toContain('models.cliHistoryImported')
    expect(novaApi.getAudioCliDiagnosticHistory).toHaveBeenCalledTimes(1)
    expect(m.cliHistoryImporting.value).toBe(false)
  })

  it('失败响应: 错误提示带主进程 error, 不重拉历史', async () => {
    dialogApi.openFile.mockResolvedValue({ canceled: false, filePaths: ['C:/tools/import.json'] })
    novaApi.importAudioCliDiagnosticHistory.mockResolvedValue({ success: false, error: 'bad envelope' })
    const m = setup()
    await m.importAudioCliDiagnosticHistory()
    expect(ui.errors[0]).toContain('bad envelope')
    expect(novaApi.getAudioCliDiagnosticHistory).not.toHaveBeenCalled()
  })

  it('通道抛异常: 错误消息拼入异常信息', async () => {
    dialogApi.openFile.mockResolvedValue({ canceled: false, filePaths: ['C:/tools/import.json'] })
    novaApi.importAudioCliDiagnosticHistory.mockRejectedValue(new Error('net down'))
    const m = setup()
    await m.importAudioCliDiagnosticHistory()
    expect(ui.errors[0]).toContain('models.cliHistoryImportFail')
    expect(ui.errors[0]).toContain('net down')
  })
})


describe('[inc-371] 导出/导入路径记忆面', () => {
  it('导出无记忆: defaultPath 回退既有默认文件名', async () => {
    dialogApi.saveFile.mockResolvedValue({ canceled: true })
    const m = setup()
    await m.exportAudioCliDiagnosticHistory()
    expect(dialogApi.saveFile).toHaveBeenCalledWith({
      title: 'models.cliHistoryExport',
      defaultPath: 'audio-cli-diagnostic-history.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    })
  })

  it('导出有记忆: defaultPath 预填记忆目录段 + 默认文件名', async () => {
    configApi.get.mockImplementation((key: string) =>
      key === 'nova.audio.cli.historyLastExportPath'
        ? Promise.resolve({ data: 'C:/evidence/old.json' })
        : Promise.resolve(undefined),
    )
    dialogApi.saveFile.mockResolvedValue({ canceled: true })
    const m = setup()
    await m.exportAudioCliDiagnosticHistory()
    expect(dialogApi.saveFile).toHaveBeenCalledWith({
      title: 'models.cliHistoryExport',
      defaultPath: 'C:/evidence/audio-cli-diagnostic-history.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    })
  })

  it('导出成功: 记忆完整路径(仅成功时写)', async () => {
    dialogApi.saveFile.mockResolvedValue({ canceled: false, filePath: 'C:/evidence/new.json' })
    novaApi.exportAudioCliDiagnosticHistory.mockResolvedValue({ success: true, data: { path: 'C:/evidence/new.json', entryCount: 0 } })
    const m = setup()
    await m.exportAudioCliDiagnosticHistory()
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.cli.historyLastExportPath', 'C:/evidence/new.json')
  })

  it('导出取消: 不记忆(诚实状态)', async () => {
    dialogApi.saveFile.mockResolvedValue({ canceled: true })
    const m = setup()
    await m.exportAudioCliDiagnosticHistory()
    const keys = configApi.set.mock.calls.map((c) => c[0])
    expect(keys).not.toContain('nova.audio.cli.historyLastExportPath')
  })

  it('导入有记忆: openFile defaultPath 预填记忆目录段', async () => {
    configApi.get.mockImplementation((key: string) =>
      key === 'nova.audio.cli.historyLastImportPath'
        ? Promise.resolve({ data: 'C:/exchange/old.json' })
        : Promise.resolve(undefined),
    )
    dialogApi.openFile.mockResolvedValue({ canceled: true, filePaths: [] })
    const m = setup()
    await m.importAudioCliDiagnosticHistory()
    expect(dialogApi.openFile).toHaveBeenCalledWith({
      title: 'models.cliHistoryImport',
      defaultPath: 'C:/exchange',
      filters: [{ name: 'JSON', extensions: ['json'] }],
      properties: ['openFile'],
    })
  })

  it('导入无记忆: defaultPath undefined(既有行为)', async () => {
    dialogApi.openFile.mockResolvedValue({ canceled: true, filePaths: [] })
    const m = setup()
    await m.importAudioCliDiagnosticHistory()
    expect(dialogApi.openFile).toHaveBeenCalledWith({
      title: 'models.cliHistoryImport',
      defaultPath: undefined,
      filters: [{ name: 'JSON', extensions: ['json'] }],
      properties: ['openFile'],
    })
  })

  it('导入成功: 记忆完整路径 + 重拉历史', async () => {
    dialogApi.openFile.mockResolvedValue({ canceled: false, filePaths: ['C:/exchange/new.json'] })
    novaApi.importAudioCliDiagnosticHistory.mockResolvedValue({ success: true, data: { imported: 1, skipped: 0 } })
    novaApi.getAudioCliDiagnosticHistory.mockResolvedValue({ success: true, data: [] })
    const m = setup()
    await m.importAudioCliDiagnosticHistory()
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.cli.historyLastImportPath', 'C:/exchange/new.json')
    expect(novaApi.getAudioCliDiagnosticHistory).toHaveBeenCalledTimes(1)
  })

  it('config 读抛异常: fail-open 回退默认行为, 不弹错误', async () => {
    configApi.get.mockRejectedValue(new Error('cfg down'))
    dialogApi.saveFile.mockResolvedValue({ canceled: true })
    const m = setup()
    await m.exportAudioCliDiagnosticHistory()
    expect(dialogApi.saveFile).toHaveBeenCalledWith({
      title: 'models.cliHistoryExport',
      defaultPath: 'audio-cli-diagnostic-history.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    })
    expect(ui.errors).toHaveLength(0)
  })
})

describe('useAudioCliSettings: inc-374 对话框记忆清除面', () => {
  it('清除成功(双键有记忆): success 提示计数 + loading 复位', async () => {
    configApi.clearDialogMemory.mockResolvedValue({ success: true, data: { cleared: { exportPath: true, importPath: true } } })
    const m = setup()
    await m.clearAudioCliDialogMemory()
    expect(configApi.clearDialogMemory).toHaveBeenCalledTimes(1)
    expect(ui.success).toContain('models.cliHistoryMemoryCleared')
    expect(m.cliDialogMemoryClearing.value).toBe(false)
  })

  it('清除无记忆: info 提示(诚实状态)', async () => {
    configApi.clearDialogMemory.mockResolvedValue({ success: true, data: { cleared: { exportPath: false, importPath: false } } })
    const m = setup()
    await m.clearAudioCliDialogMemory()
    expect(ui.success).toHaveLength(0)
    expect(ui.infos).toContain('models.cliHistoryMemoryNone')
  })

  it('清除失败: 信封错误原样透出(循既有失败面惯例)', async () => {
    configApi.clearDialogMemory.mockResolvedValue({ success: false, error: 'boom' })
    const m = setup()
    await m.clearAudioCliDialogMemory()
    expect(ui.errors).toContain('boom')
    expect(m.cliDialogMemoryClearing.value).toBe(false)
  })
})

describe('useAudioCliSettings: inc-396 CLI 专用 VAD 旋钮', () => {
  it('初始: auto / undefined / undefined(跟随共享)', () => {
    const m = setup()
    expect(m.cliVadSegmentMode.value).toBe('auto')
    expect(m.cliVadNoiseDb.value).toBeUndefined()
    expect(m.cliVadMinSilenceSeconds.value).toBeUndefined()
  })

  it('load 合法值透传', async () => {
    configApi.get.mockImplementation((key: string) =>
      Promise.resolve({
        data: key === 'nova.audio.cli.vadSegmentMode' ? 'time'
          : key === 'nova.audio.cli.vadNoiseDb' ? -50
          : key === 'nova.audio.cli.vadMinSilenceSeconds' ? 0.8
          : undefined,
      }),
    )
    const m = setup()
    await m.loadAudioCliSettings()
    expect(m.cliVadSegmentMode.value).toBe('time')
    expect(m.cliVadNoiseDb.value).toBe(-50)
    expect(m.cliVadMinSilenceSeconds.value).toBe(0.8)
  })

  it('load 越界/非法 → 回退跟随形态', async () => {
    configApi.get.mockImplementation((key: string) =>
      Promise.resolve({
        data: key === 'nova.audio.cli.vadSegmentMode' ? 'auto'
          : key === 'nova.audio.cli.vadNoiseDb' ? -95
          : key === 'nova.audio.cli.vadMinSilenceSeconds' ? 11
          : undefined,
      }),
    )
    const m = setup()
    await m.loadAudioCliSettings()
    expect(m.cliVadSegmentMode.value).toBe('auto')
    expect(m.cliVadNoiseDb.value).toBeUndefined()
    expect(m.cliVadMinSilenceSeconds.value).toBeUndefined()
  })

  it('save: auto → 空串标记, 空旋钮 → 0(与主进程同约定)', async () => {
    configApi.set.mockResolvedValue({ success: true })
    const m = setup()
    m.cliCommand.value = 'whisper-cli'
    m.cliVadSegmentMode.value = 'auto'
    m.cliVadNoiseDb.value = undefined
    m.cliVadMinSilenceSeconds.value = undefined
    await m.saveAudioCliSettings()
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.cli.vadSegmentMode', '')
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.cli.vadNoiseDb', 0)
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.cli.vadMinSilenceSeconds', 0)
  })

  it('save: time / 合法旋钮值原样写入', async () => {
    configApi.set.mockResolvedValue({ success: true })
    const m = setup()
    m.cliCommand.value = 'whisper-cli'
    m.cliVadSegmentMode.value = 'time'
    m.cliVadNoiseDb.value = -25
    m.cliVadMinSilenceSeconds.value = 0.5
    await m.saveAudioCliSettings()
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.cli.vadSegmentMode', 'time')
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.cli.vadNoiseDb', -25)
    expect(configApi.set).toHaveBeenCalledWith('nova.audio.cli.vadMinSilenceSeconds', 0.5)
  })
})
