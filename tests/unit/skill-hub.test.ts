/**
 * New World - useSkillHub 单测(自 SkillsView.vue 抽出)
 *
 * 技能库簇此前只有全视图级覆盖, 本文件补 composable 直接单测:
 * 搜索(关键词 limit 30 / 空词 limit 0 / excludeInstalled false / 失败与 throw 保持原列表)/
 * 即时搜索 300ms 防抖(连续输入只触发一次)/ hubRating(rating 优先 / stars 兜底 / 非数与非有限归 null,
 * rating 存在但非法时不回退 stars 的现状口径锁定)/ isHubInstalled(id 对 slug/name/item.id 与 name 相等四口径、
 * 无 id 拒绝)/ 推荐(成功写 items+index 并清 searched, 失败静默)/ 索引刷新(成功更新索引+提示+刷推荐,
 * 失败用后端错误串, throw 兜底固定文案, refreshing 终态收口)/
 * 安装(M4-AC 确认门: 预览失败与 throw 均走「安装前预览失败」门、有可执行脚本展示数量与前 10 个清单与
 * 等共 N 个尾巴、无脚本直接装、取消不装; inc-415 信任门(官方+已扫描+干净不打扰, 非官方/未扫描/高危各自披露)/ 成功回写技能列表或兜底 reloadSkills; 失败/throw 记录错误 id 并清 installing)/
 * 来源管理(列表成功失败、打开对话框即加载、添加成功清 name/repo/indexUrl 保留 branch/kind、失败与 throw 文案、
 * 删除成功失败提示、allSources builtin 在前带标记、sourceRows 合并索引 reputation 信号 inc-417/缺失显示「—」)。
 * ElMessage/ElMessageBox 与 window.electronAPI.skills.* 全替身; console.error 经 spy 静默。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'

const ui = vi.hoisted(() => ({
  success: [] as string[],
  errors: [] as string[],
  confirmMode: 'ok' as 'ok' | 'cancel',
  confirmCalls: [] as any[],
}))

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: {
    success: (m: string) => { ui.success.push(String(m)) },
    error: (m: string) => { ui.errors.push(String(m)) },
  },
}))

vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: {
    confirm: async (message: string, title: string, opts: any) => {
      ui.confirmCalls.push({ message: String(message), title: String(title), opts })
      if (ui.confirmMode === 'cancel') throw new Error('cancel')
    },
  },
}))

const api = vi.hoisted(() => ({
  hubSearch: vi.fn(),
  hubRecommend: vi.fn(),
  hubRefresh: vi.fn(),
  hubPreview: vi.fn(),
  hubInstall: vi.fn(),
  hubSourcesList: vi.fn(),
  hubSourcesAdd: vi.fn(),
  hubSourcesRemove: vi.fn(),
}))

import { useSkillHub } from '../../src/composables/useSkillHub'

function setup(skills: any[] = []) {
  const skillsRef = ref(skills)
  const reloadSkills = vi.fn(async () => {})
  const hub = useSkillHub({ skills: skillsRef, reloadSkills })
  return { skillsRef, reloadSkills, hub }
}

function previewOk(executables: string[], over: Record<string, unknown> = {}) {
  return {
    success: true,
    data: {
      executables,
      // 【inc-415】默认=官方源+已扫描+干净 → 信任门不打扰(hubInstallGate.ts 钉组合)
      security: { findings: [], hasDanger: false, hasWarn: false },
      official: true,
      sourceName: '官方源',
      ...over,
    },
  }
}

beforeEach(() => {
  ui.success = []
  ui.errors = []
  ui.confirmMode = 'ok'
  ui.confirmCalls = []
  for (const fn of Object.values(api)) fn.mockReset()
  ;(window as any).electronAPI = { skills: api }
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('useSkillHub - 搜索', () => {
  it('searchHub: 关键词 trim, limit 30, excludeInstalled false, 成功写入结果', async () => {
    const { hub } = setup()
    api.hubSearch.mockResolvedValue({ success: true, data: [{ id: 'x' }] })
    hub.hubQuery.value = '  weather  '
    await hub.searchHub()
    expect(api.hubSearch).toHaveBeenCalledWith({ q: 'weather', limit: 30, excludeInstalled: false })
    expect(hub.hubItems.value).toEqual([{ id: 'x' }])
    expect(hub.hubSearched.value).toBe(true)
    expect(hub.hubInstallError.value).toBe('')
  })

  it('searchHub: 空关键词 limit 0', async () => {
    const { hub } = setup()
    api.hubSearch.mockResolvedValue({ success: true, data: [] })
    await hub.searchHub()
    expect(api.hubSearch).toHaveBeenCalledWith({ q: '', limit: 0, excludeInstalled: false })
  })

  it('searchHub: success:false 与 throw 均保持原列表', async () => {
    const { hub } = setup()
    hub.hubItems.value = [{ id: 'keep' }]
    api.hubSearch.mockResolvedValue({ success: false })
    await hub.searchHub()
    expect(hub.hubItems.value).toEqual([{ id: 'keep' }])
    api.hubSearch.mockRejectedValue(new Error('net'))
    await hub.searchHub()
    expect(hub.hubItems.value).toEqual([{ id: 'keep' }])
  })

  it('onHubQueryInput: 300ms 防抖, 连续输入只触发一次且用最新关键词', async () => {
    vi.useFakeTimers()
    const { hub } = setup()
    api.hubSearch.mockResolvedValue({ success: true, data: [] })
    hub.hubQuery.value = 'a'
    hub.onHubQueryInput()
    hub.hubQuery.value = 'ab'
    hub.onHubQueryInput()
    await vi.advanceTimersByTimeAsync(299)
    expect(api.hubSearch).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(api.hubSearch).toHaveBeenCalledTimes(1)
    expect(api.hubSearch).toHaveBeenCalledWith({ q: 'ab', limit: 30, excludeInstalled: false })
  })
})

describe('useSkillHub - hubRating / isHubInstalled', () => {
  it('hubRating: rating 优先, stars 兜底, 非数/非有限归 null, rating 存在但非法不回退 stars', () => {
    const { hub } = setup()
    expect(hub.hubRating({ rating: 4.5 })).toBe(4.5)
    expect(hub.hubRating({ stars: 10 })).toBe(10)
    expect(hub.hubRating({ rating: NaN })).toBe(null)
    expect(hub.hubRating({})).toBe(null)
    expect(hub.hubRating({ rating: 'x', stars: 3 })).toBe(null)
  })

  it('isHubInstalled: 四口径命中已安装, 无 id 或未命中拒绝', () => {
    const { hub } = setup([{ id: 'weather-skill', name: 'Weather' }])
    expect(hub.isHubInstalled({ id: 'anything', slug: 'weather-skill', name: 'x' })).toBe(true)
    expect(hub.isHubInstalled({ id: 'other', slug: '', name: 'Weather' })).toBe(true)
    expect(hub.isHubInstalled({ id: 'Weather-Skill', name: 'zzz' })).toBe(true)
    expect(hub.isHubInstalled({ id: '' })).toBe(false)
    expect(hub.isHubInstalled({ id: 'unknown', slug: 'nope', name: 'nope' })).toBe(false)
  })
})

describe('useSkillHub - 推荐与索引刷新', () => {
  it('loadHubRecommend: 成功写 items/index 并清 searched', async () => {
    const { hub } = setup()
    hub.hubSearched.value = true
    api.hubRecommend.mockResolvedValue({ success: true, data: { items: [{ id: 'r' }], index: { count: 5 } } })
    await hub.loadHubRecommend()
    expect(api.hubRecommend).toHaveBeenCalledWith({ limit: 12 })
    expect(hub.hubItems.value).toEqual([{ id: 'r' }])
    expect(hub.hubIndex.value).toEqual({ count: 5 })
    expect(hub.hubSearched.value).toBe(false)
  })

  it('loadHubRecommend: success:false 与 throw 均静默保持原列表', async () => {
    const { hub } = setup()
    hub.hubItems.value = [{ id: 'keep' }]
    api.hubRecommend.mockResolvedValue({ success: false })
    await hub.loadHubRecommend()
    expect(hub.hubItems.value).toEqual([{ id: 'keep' }])
    api.hubRecommend.mockRejectedValue(new Error('net'))
    await hub.loadHubRecommend()
    expect(hub.hubItems.value).toEqual([{ id: 'keep' }])
  })

  it('refreshHubIndex: 成功更新索引, 提示条数并刷推荐', async () => {
    const { hub } = setup()
    api.hubRefresh.mockResolvedValue({ success: true, data: { count: 7 } })
    api.hubRecommend.mockResolvedValue({ success: true, data: { items: [], index: { count: 7 } } })
    await hub.refreshHubIndex()
    expect(hub.hubIndex.value).toEqual({ count: 7 })
    expect(ui.success).toContain('索引已更新：7 条')
    expect(api.hubRecommend).toHaveBeenCalledTimes(1)
    expect(hub.hubRefreshing.value).toBe(false)
  })

  it('refreshHubIndex: 失败用后端错误串, throw 兜底固定文案, refreshing 收口', async () => {
    const { hub } = setup()
    api.hubRefresh.mockResolvedValue({ success: false, error: 'boom' })
    await hub.refreshHubIndex()
    expect(ui.errors).toContain('boom')
    expect(hub.hubRefreshing.value).toBe(false)
    api.hubRefresh.mockRejectedValue(new Error('x'))
    await hub.refreshHubIndex()
    expect(ui.errors).toContain('索引刷新失败（离线时不影响手动添加）')
    expect(hub.hubRefreshing.value).toBe(false)
  })
})

describe('useSkillHub - installHubSkill 与 M4-AC 确认门', () => {
  it('预览无可执行脚本: 跳过确认直接安装, 回写技能列表并刷推荐', async () => {
    const { hub, skillsRef, reloadSkills } = setup([])
    api.hubPreview.mockResolvedValue(previewOk([]))
    api.hubInstall.mockResolvedValue({ success: true, data: { skills: [{ id: 'new' }] } })
    api.hubRecommend.mockResolvedValue({ success: true, data: { items: [], index: null } })
    await hub.installHubSkill('skill-1')
    expect(ui.confirmCalls.length).toBe(0)
    expect(api.hubInstall).toHaveBeenCalledWith('skill-1')
    expect(skillsRef.value).toEqual([{ id: 'new' }])
    expect(reloadSkills).not.toHaveBeenCalled()
    expect(ui.success).toContain('已安装')
    expect(hub.hubInstalling.value).toBe('')
    expect(hub.hubInstallError.value).toBe('')
  })

  it('主进程未回传技能列表: 兜底走 reloadSkills', async () => {
    const { hub, reloadSkills } = setup([])
    api.hubPreview.mockResolvedValue(previewOk([]))
    api.hubInstall.mockResolvedValue({ success: true, data: {} })
    api.hubRecommend.mockResolvedValue({ success: true, data: { items: [], index: null } })
    await hub.installHubSkill('s')
    expect(reloadSkills).toHaveBeenCalledTimes(1)
  })

  it('预览 success:false 走「安装前预览失败」确认门, 确认后仍安装', async () => {
    const { hub } = setup([])
    api.hubPreview.mockResolvedValue({ success: false })
    api.hubInstall.mockResolvedValue({ success: true, data: { skills: [] } })
    api.hubRecommend.mockResolvedValue({ success: true, data: { items: [], index: null } })
    await hub.installHubSkill('s')
    expect(ui.confirmCalls.length).toBe(1)
    expect(ui.confirmCalls[0].title).toBe('安装前预览失败')
    expect(api.hubInstall).toHaveBeenCalledWith('s')
  })

  it('预览 throw 同样走预览失败确认门', async () => {
    const { hub } = setup([])
    api.hubPreview.mockRejectedValue(new Error('net'))
    api.hubInstall.mockResolvedValue({ success: true, data: { skills: [] } })
    api.hubRecommend.mockResolvedValue({ success: true, data: { items: [], index: null } })
    await hub.installHubSkill('s')
    expect(ui.confirmCalls[0].title).toBe('安装前预览失败')
    expect(api.hubInstall).toHaveBeenCalled()
  })

  it('预览含可执行脚本: 展示数量与前 10 清单, 确认后安装', async () => {
    const { hub } = setup([])
    api.hubPreview.mockResolvedValue(previewOk(['a.sh', 'b.sh']))
    api.hubInstall.mockResolvedValue({ success: true, data: { skills: [] } })
    api.hubRecommend.mockResolvedValue({ success: true, data: { items: [], index: null } })
    await hub.installHubSkill('s')
    expect(ui.confirmCalls[0].title).toBe('安装前确认')
    expect(ui.confirmCalls[0].message).toContain('2 个可执行脚本')
    expect(ui.confirmCalls[0].message).toContain('· a.sh')
    expect(ui.confirmCalls[0].message).toContain('· b.sh')
    expect(api.hubInstall).toHaveBeenCalled()
  })

  it('超过 10 个可执行脚本: 只列前 10 并带「等共 N 个」尾巴', async () => {
    const { hub } = setup([])
    const execs = Array.from({ length: 12 }, (_, i) => `s${i}.sh`)
    api.hubPreview.mockResolvedValue(previewOk(execs))
    api.hubInstall.mockResolvedValue({ success: true, data: { skills: [] } })
    api.hubRecommend.mockResolvedValue({ success: true, data: { items: [], index: null } })
    await hub.installHubSkill('s')
    expect(ui.confirmCalls[0].message).toContain('，等共 12 个')
    expect(ui.confirmCalls[0].message).toContain('· s9.sh')
    expect(ui.confirmCalls[0].message).not.toContain('· s10.sh')
  })

  it('【inc-415】非官方源干净: 信任披露门仍弹(未经官方审核), 确认后安装', async () => {
    const { hub } = setup([])
    api.hubPreview.mockResolvedValue(previewOk([], { official: false, sourceName: 'Skill-Shelf 社区技能库' }))
    api.hubInstall.mockResolvedValue({ success: true, data: { skills: [] } })
    api.hubRecommend.mockResolvedValue({ success: true, data: { items: [], index: null } })
    await hub.installHubSkill('s')
    expect(ui.confirmCalls.length).toBe(1)
    expect(ui.confirmCalls[0].message).toContain('未经官方审核')
    expect(ui.confirmCalls[0].message).toContain('Skill-Shelf 社区技能库')
    expect(api.hubInstall).toHaveBeenCalled()
  })

  it('【inc-415】扫描命中高危: error 框 + 高危标题, 确认后安装', async () => {
    const { hub } = setup([])
    api.hubPreview.mockResolvedValue(previewOk([], {
      security: {
        findings: [{ code: 'shell-pipe-exec', severity: 'danger', message: '检测到网络脚本管道执行' }],
        hasDanger: true,
        hasWarn: false,
      },
    }))
    api.hubInstall.mockResolvedValue({ success: true, data: { skills: [] } })
    api.hubRecommend.mockResolvedValue({ success: true, data: { items: [], index: null } })
    await hub.installHubSkill('s')
    expect(ui.confirmCalls[0].title).toContain('高危')
    expect(ui.confirmCalls[0].opts.type).toBe('error')
    expect(ui.confirmCalls[0].message).toContain('[高危]')
    expect(api.hubInstall).toHaveBeenCalled()
  })

  it('【inc-415】正文取不到(security=null): 如实披露未执行安全扫描, 不谎报干净', async () => {
    const { hub } = setup([])
    api.hubPreview.mockResolvedValue(previewOk([], { security: null }))
    api.hubInstall.mockResolvedValue({ success: true, data: { skills: [] } })
    api.hubRecommend.mockResolvedValue({ success: true, data: { items: [], index: null } })
    await hub.installHubSkill('s')
    expect(ui.confirmCalls.length).toBe(1)
    expect(ui.confirmCalls[0].message).toContain('未执行安全扫描')
    expect(api.hubInstall).toHaveBeenCalled()
  })

  it('用户取消: 不安装且 installing 不落', async () => {
    const { hub } = setup([])
    ui.confirmMode = 'cancel'
    api.hubPreview.mockResolvedValue(previewOk(['a.sh']))
    await hub.installHubSkill('s')
    expect(api.hubInstall).not.toHaveBeenCalled()
    expect(hub.hubInstalling.value).toBe('')
  })

  it('安装失败: 记录错误 id, 用后端错误串提示并清 installing', async () => {
    const { hub } = setup([])
    api.hubPreview.mockResolvedValue(previewOk([]))
    api.hubInstall.mockResolvedValue({ success: false, error: '磁盘满' })
    await hub.installHubSkill('s')
    expect(hub.hubInstallError.value).toBe('s')
    expect(ui.errors).toContain('磁盘满')
    expect(hub.hubInstalling.value).toBe('')
  })

  it('安装 throw: 记录错误 id 并兜底「安装失败」', async () => {
    const { hub } = setup([])
    api.hubPreview.mockResolvedValue(previewOk([]))
    api.hubInstall.mockRejectedValue(new Error('x'))
    await hub.installHubSkill('s')
    expect(hub.hubInstallError.value).toBe('s')
    expect(ui.errors).toContain('安装失败')
    expect(hub.hubInstalling.value).toBe('')
  })
})

describe('useSkillHub - 来源管理', () => {
  it('loadHubSources: 成功写入, success:false 保持原列表', async () => {
    const { hub } = setup()
    api.hubSourcesList.mockResolvedValue({ success: true, data: { builtin: [{ id: 'b' }], custom: [] } })
    await hub.loadHubSources()
    expect(hub.hubSources.value.builtin).toEqual([{ id: 'b' }])
    api.hubSourcesList.mockResolvedValue({ success: false })
    await hub.loadHubSources()
    expect(hub.hubSources.value.builtin).toEqual([{ id: 'b' }])
  })

  it('openSourcesDialog: 打开对话框并加载列表', async () => {
    const { hub } = setup()
    api.hubSourcesList.mockResolvedValue({ success: true, data: { builtin: [], custom: [] } })
    await hub.openSourcesDialog()
    expect(hub.sourcesDialog.value).toBe(true)
    expect(api.hubSourcesList).toHaveBeenCalledTimes(1)
  })

  it('addHubSource: 成功清 name/repo/indexUrl, 保留 branch/kind 并回写列表', async () => {
    const { hub } = setup()
    api.hubSourcesAdd.mockResolvedValue({ success: true, data: { builtin: [], custom: [{ id: 'c' }] } })
    hub.sourceForm.name = '我的'
    hub.sourceForm.repo = 'o/r'
    hub.sourceForm.branch = 'dev'
    hub.sourceForm.indexUrl = 'https://x/index.json'
    await hub.addHubSource()
    expect(api.hubSourcesAdd).toHaveBeenCalledWith({
      name: '我的', repo: 'o/r', branch: 'dev', indexUrl: 'https://x/index.json', kind: 'shelf-index',
    })
    expect(ui.success).toContain('已添加，点「刷新索引」后生效')
    expect(hub.sourceForm.name).toBe('')
    expect(hub.sourceForm.repo).toBe('')
    expect(hub.sourceForm.indexUrl).toBe('')
    expect(hub.sourceForm.branch).toBe('dev')
    expect(hub.sourceForm.kind).toBe('shelf-index')
    expect(hub.hubSources.value.custom).toEqual([{ id: 'c' }])
    expect(hub.sourceSaving.value).toBe(false)
  })

  it('addHubSource: 失败用后端错误串且不清空表单, throw 兜底「添加失败」', async () => {
    const { hub } = setup()
    hub.sourceForm.name = '保留'
    api.hubSourcesAdd.mockResolvedValue({ success: false, error: '仓库不存在' })
    await hub.addHubSource()
    expect(ui.errors).toContain('仓库不存在')
    expect(hub.sourceForm.name).toBe('保留')
    expect(hub.sourceSaving.value).toBe(false)
    api.hubSourcesAdd.mockRejectedValue(new Error('x'))
    await hub.addHubSource()
    expect(ui.errors).toContain('添加失败')
    expect(hub.sourceSaving.value).toBe(false)
  })

  it('removeHubSource: 成功/失败提示与调用参数', async () => {
    const { hub } = setup()
    api.hubSourcesRemove.mockResolvedValue({ success: true, data: { builtin: [], custom: [] } })
    await hub.removeHubSource('c1')
    expect(api.hubSourcesRemove).toHaveBeenCalledWith('c1')
    expect(ui.success).toContain('已删除，点「刷新索引」后生效')
    api.hubSourcesRemove.mockResolvedValue({ success: false })
    await hub.removeHubSource('c2')
    expect(ui.errors).toContain('删除失败')
  })

  it('allSources: builtin 在前带 true 标记, custom 带 false 标记', () => {
    const { hub } = setup()
    hub.hubSources.value = { builtin: [{ id: 'b1', name: 'B' }], custom: [{ id: 'c1', name: 'C' }] }
    expect(hub.allSources.value).toEqual([
      { id: 'b1', name: 'B', builtin: true },
      { id: 'c1', name: 'C', builtin: false },
    ])
  })

  it('sourceRows: 合并索引里的 reputation 信号为展示文案 (inc-417)', () => {
    const { hub } = setup()
    hub.hubSources.value = { builtin: [{ id: 'anthropic-skills', name: 'Anthropic 官方技能集' }], custom: [] }
    hub.hubIndex.value = {
      fetchedAt: Date.now(),
      sources: [
        { id: 'anthropic-skills', name: 'Anthropic 官方技能集', ok: true, count: 2, reputation: { entryCount: 2, licenseCoverage: 0.5, latestDate: '2026-03-01' } },
      ],
    }
    expect(hub.sourceRows.value).toEqual([
      {
        id: 'anthropic-skills',
        name: 'Anthropic 官方技能集',
        builtin: true,
        licenseCoverageText: '50%',
        latestDateText: '2026-03-01',
      },
    ])
  })

  it('sourceRows: 源未刷新/老缓存缺 reputation → 一律显示「—」不编造 (inc-417)', () => {
    const { hub } = setup()
    hub.hubSources.value = { builtin: [{ id: 'x', name: 'X' }], custom: [{ id: 'y', name: 'Y' }] }
    hub.hubIndex.value = { fetchedAt: Date.now(), sources: [{ id: 'x', name: 'X', ok: true, count: 0 }] }
    expect(hub.sourceRows.value.map(r => [r.licenseCoverageText, r.latestDateText]))
      .toEqual([['—', '—'], ['—', '—']])
  })
})
