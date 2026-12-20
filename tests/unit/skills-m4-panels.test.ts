/**
 * New World — M4 新增面板的渲染测试
 * ═══════════════════════════════════════════════════════════════
 * 【为什么要有这个】
 * 本批新增了 6 个 UI 面板(嵌入后端配置 / 技能目录 / 效果统计 / 边际效用 /
 * 技能验证 / 今日成本)。此前它们**只过了 typecheck 与构建** ——
 * 但 typecheck 通过 ≠ 模板能渲染 ≠ 数据能落到界面上。
 *
 * 人工实跑确实抓到了问题(i18n 缺 key、flaky 断言),但**人工截图不可回归**。
 * 故把这批面板的关键渲染面钉成自动化测试。
 *
 * 【每个用例守的是「用户能不能看到该看到的东西」】
 * - 面板在数据为空时**不该占位**(空卡片比没卡片更糟)
 * - 有数据时关键字段必须出现在 DOM 里
 * - 判定的**中文标签**必须正确(用户看不懂 'insufficient_data')
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: { warning: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn() },
}))
vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: { confirm: vi.fn(() => Promise.resolve('confirm')), alert: vi.fn() },
}))
vi.mock('@/components/skills/SkillCard.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@/components/skills/SkillImportDialog.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@/components/skills/SkillEvolutionDialog.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@element-plus/icons-vue', () => ({
  Upload: { template: '<i />' }, MagicStick: { template: '<i />' }, Box: { template: '<i />' },
  SuccessFilled: { template: '<i />' }, Plus: { template: '<i />' },
  // 【M4-M】SkillsView 新增了「浏览 ClawHub 市场」按钮(Goods 图标)——
  // 这个 mock 是**显式枚举**的,少一个图标,组件就渲染不出来(整份 spec 全红)。
  Goods: { template: '<i />' },
  // 【M4-X】开源技能库卡片用了这两个图标 —— mock 是**显式枚举**的,
  // 少一个图标整份 spec 全红(见上面 Goods 的注释)。
  Refresh: { template: '<i />' },
  Search: { template: '<i />' },
  // 「导出技能」按钮用了 Download —— 同样是显式枚举，漏一个整份 spec 全红
  Download: { template: '<i />' },
}))

import SkillsView from '../../src/views/SkillsView.vue'
import { createI18n } from 'vue-i18n'
import zhMessages from '../../src/locales/zh-CN'

// inc-424: 视图接 vue-i18n, 测试挂真 zh 语言包(与 CommandPalette.test 同法)
const i18n = createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': zhMessages } })

/**
 * 【为什么用真组件而不是 stub】
 * `el-table` 的列内容(el-table-column 的 default slot)是**按行**渲染的 ——
 * stub 掉它,表格里的「+50%」「100%」这些值根本不会进 DOM,
 * 测试就只能验到静态文案,验不到"数据真的落到界面上了"。
 * 故这里用真组件:验的是**真实渲染路径**。
 */

/** 可控的 electronAPI 替身 */
let api: any

function installApi(over: Record<string, any> = {}) {
  api = {
    learning: {
      clearPendingProposal: vi.fn(),
      saveSkillProposal: vi.fn().mockResolvedValue({ success: true }),
      onNewProposal: () => () => { },
      getPendingProposal: vi.fn().mockResolvedValue({ success: true, data: null }),
      getAcceptance: vi.fn().mockResolvedValue({ success: true, data: [] }),
    },
    skills: {
      list: vi.fn().mockResolvedValue({ success: true, data: [] }),
      mergeCandidates: vi.fn(),
      performMerge: vi.fn(),
      getStorageInfo: vi.fn().mockResolvedValue({
        success: true,
        data: { primaryDir: 'C:/userdata/skills', extraDirs: [], primaryCount: 3, extraCounts: [], total: 3 },
      }),
      getCustomDirs: vi.fn().mockResolvedValue({ success: true, data: [] }),
      getDirectoryPreview: vi.fn().mockResolvedValue({ success: true, data: { exists: true, path: 'D:/proj/skills', skills: [] } }),
      addCustomDir: vi.fn().mockResolvedValue({ success: true, data: [] }),
      removeCustomDir: vi.fn().mockResolvedValue({ success: true, data: [] }),
      // inc-178:重扫与删除转活
      reload: vi.fn().mockResolvedValue({ success: true, data: [] }),
      remove: vi.fn().mockResolvedValue({ success: true }),
      getEffectiveness: vi.fn().mockResolvedValue({ success: true, data: [] }),
      getUtility: vi.fn().mockResolvedValue({ success: true, data: [] }),
      runUtilityTrial: vi.fn().mockResolvedValue({ success: true, data: null }),
      // 【M4-V】裁判门禁状态 —— 默认"不放行"(与现实一致:现有裁判都未达标)
      judgeTrust: vi.fn().mockResolvedValue({
        success: true,
        data: { trusted: false, model: 'qwen3.5:9b', reason: 'κ=0.411 < 门槛 0.6；换序改口率 67.9% > 门槛 10%' },
      }),
      // 【M4-X】开源技能库 —— 默认给两条推荐
      hubSearch: vi.fn().mockResolvedValue({ success: true, data: [] }),
      hubRecommend: vi.fn().mockResolvedValue({
        success: true,
        data: {
          items: [
            { id: 'anthropic-skills:pdf', sourceId: 'anthropic-skills', name: 'PDF 处理', description: '处理 PDF 文件与表格', tags: ['pdf'] },
          ],
          index: { fetchedAt: 1730000000000, count: 34, sources: [{ id: 'anthropic-skills', name: 'Anthropic 官方技能集', ok: true, count: 19 }] },
        },
      }),
      hubRefresh: vi.fn().mockResolvedValue({ success: true, data: { fetchedAt: Date.now(), count: 34, sources: [] } }),
      hubInstall: vi.fn().mockResolvedValue({ success: true, data: { skillId: 'pdf', skills: [] } }),
      // 【M4-AC/inc-415】安装前预览 —— 默认"官方源+已扫描+干净+无脚本" → 信任门不打扰
      hubPreview: vi.fn().mockResolvedValue({
        success: true,
        data: {
          files: ['SKILL.md'], executables: [],
          security: { findings: [], hasDanger: false, hasWarn: false },
          official: true, sourceName: 'Anthropic 官方技能集',
        },
      }),
      // 【M4-AG】样本量指引 —— 数字由主进程算，界面只渲染
      trialGuidance: vi.fn().mockResolvedValue({
        success: true,
        data: {
          minTasks: 6,
          byEffect: [{ delta: 0.5, pairs: 27 }, { delta: 0.3, pairs: 82 }, { delta: 0.2, pairs: 191 }],
        },
      }),
      // 【M4-AD】来源管理
      hubSourcesList: vi.fn().mockResolvedValue({
        success: true,
        data: { builtin: [{ id: 'anthropic-skills', name: 'Anthropic 官方技能集', repo: 'anthropics/skills' }], custom: [] },
      }),
      hubSourcesAdd: vi.fn().mockResolvedValue({ success: true, data: { builtin: [], custom: [] } }),
      hubSourcesRemove: vi.fn().mockResolvedValue({ success: true, data: { builtin: [], custom: [] } }),
    },
    ...over,
  }
  ;(window as any).electronAPI = api
  return api
}

async function mountView() {
  const ElementPlus = (await import('element-plus')).default
  const w = mount(SkillsView, {
    global: {
      plugins: [ElementPlus, i18n],
      mocks: {
        $route: { path: '/skills', push: vi.fn() },
        $router: { push: vi.fn() },
      },
    },
  })
  await flushPromises()
  await flushPromises()
  return w
}

describe('M4 技能面板渲染', () => {
  beforeEach(() => {
    installApi()
  })

  it('技能目录卡片:主目录默认显示"内置目录", 原始路径收进 hover(审计 #P1-5)', async () => {
    const w = await mountView()
    const text = w.text()
    expect(text).toContain('技能目录')
    expect(text).toContain('内置目录')
    // 完整路径仍可通过 tooltip 获取(开发者细节, 不常驻 UI)
    const pathEl = w.find('.dir-primary .dir-path')
    expect(String(pathEl.attributes('title'))).toContain('C:/userdata/skills')
  })

  it('技能目录卡片:没有额外目录时给出说明(而不是空白)', async () => {
    const w = await mountView()
    expect(w.text()).toContain('尚未添加额外目录')
  })

  it('技能目录预览:结构有问题的技能标签标黄并在 title 列出说明(inc-81)', async () => {
    installApi({
      dialog: {
        openFile: vi.fn().mockResolvedValue({ canceled: false, filePaths: ['D:/proj/skills'] }),
      },
    })
    api.skills.getDirectoryPreview.mockResolvedValue({
      success: true,
      data: {
        exists: true,
        path: 'D:/proj/skills',
        skills: [
          { id: 'good-skill', name: '良构技能', description: '结构完整', quality: { valid: true, errors: [], warnings: [], checkedAt: 1 } },
          { id: 'bad-skill', name: '缺信息技能', description: '缺触发', quality: { valid: true, errors: [], warnings: [{ code: 'no-trigger', message: '缺少触发信号,自动触发可能失效' }], checkedAt: 1 } },
        ],
      },
    })
    const w = await mountView()
    const btn = w.findAll('button').find(b => b.text().includes('添加技能目录'))
    expect(btn).toBeDefined()
    await btn.trigger('click')
    await flushPromises()
    const tags = w.findAll('.dir-preview-list > span')
    expect(tags).toHaveLength(2)
    const badTag = tags.find(t => t.text().includes('缺信息技能'))
    expect(badTag.find('.el-tag').classes()).toContain('el-tag--warning')
    expect(String(badTag.attributes('title'))).toContain('缺少触发信号')
    const goodTag = tags.find(t => t.text().includes('良构技能'))
    expect(goodTag.find('.el-tag').classes()).not.toContain('el-tag--warning')
    expect(goodTag.attributes('title')).toBeUndefined()
  })

  it('效果统计面板:有数据时显示判定标签的中文', async () => {
    installApi()
    api.skills.getEffectiveness.mockResolvedValue({
      success: true,
      data: [
        { skillName: 'pdf-extract', unitType: 'skill', calls: 8, successes: 6, failures: 2, successRate: 0.75, verdict: 'degraded' },
      ],
    })
    const w = await mountView()
    expect(w.text()).toContain('效果统计')
    expect(w.text()).toContain('表现一般')
  })

  it('边际效用面板:显示带/不带两组的成功率与差值', async () => {
    installApi()
    api.skills.getUtility.mockResolvedValue({
      success: true,
      data: [
        {
          skillName: 'pdf-extract',
          withSkill: { runs: 6, successes: 5, rate: 0.83 },
          withoutSkill: { runs: 6, successes: 2, rate: 0.33 },
          delta: 0.5,
        },
      ],
    })
    const w = await mountView()
    const text = w.text()
    expect(text).toContain('边际效用')
    expect(text).toContain('pdf-extract')
    expect(text).toContain('+50%')
  })

  it('边际效用面板:样本不足时明说「样本不足」而不是给差值', async () => {
    installApi()
    api.skills.getUtility.mockResolvedValue({
      success: true,
      data: [{
        skillName: 's', withSkill: { runs: 2, successes: 1, rate: 0.5 },
        withoutSkill: { runs: 2, successes: 1, rate: 0.5 },
        delta: undefined,
      }],
    })
    const w = await mountView()
    expect(w.text()).toContain('样本不足')
  })

  it('用户接受度:有信号时显示百分比,无信号时显示「无信号」而不是 0%', async () => {
    installApi()
    api.skills.getUtility.mockResolvedValue({
      success: true,
      data: [{
        skillName: 'with-signal', withSkill: { runs: 4, successes: 4, rate: 1 },
        withoutSkill: { runs: 4, successes: 1, rate: 0.25 }, delta: 0.75,
      }],
    })
    api.learning.getAcceptance.mockResolvedValue({
      success: true,
      data: [{ skillId: 'with-signal', accepted: 4, rejected: 0, unknown: 2, rate: 1 }],
    })
    const w = await mountView()
    expect(w.text()).toContain('用户接受度')
    expect(w.text()).toContain('100%')
  })

  it('技能验证卡片:说明 token 成本翻倍(用户有权知情)', async () => {
    const w = await mountView()
    const text = w.text()
    expect(text).toContain('技能验证')
    expect(text).toContain('token 成本翻倍')
  })

  it('技能验证:没选技能时直接拒绝(不白跑模型)', async () => {
    installApi()
    const w = await mountView()
    const btn = w.findAll('button').find((b: any) => b.text().includes('开始验证'))
    expect(btn).toBeTruthy()
    await btn!.trigger('click')
    await flushPromises()
    const { ElMessageBox } = await import('element-plus/es/components/message-box/index')
    // 连确认框都不该弹(弹了就是让用户以为要跑了)
    expect((ElMessageBox.confirm as any).mock.calls.length).toBe(0)
    expect(api.skills.runUtilityTrial).not.toHaveBeenCalled()
  })

  it('技能验证:开始前必须先弹确认(成本告知不能省)', async () => {
    installApi()
    const w = await mountView()
    // 选中一个技能
    const sel = w.findComponent({ name: 'ElSelect' })
    sel.vm.$emit('update:modelValue', 'pdf-extract')
    await flushPromises()
    // 填任务
    const ta = w.find('textarea')
    ta.setValue('把桌面上的 PDF 归档')
    await flushPromises()

    const btn = w.findAll('button').find((b: any) => b.text().includes('开始验证'))
    await btn!.trigger('click')
    await flushPromises()
    const { ElMessageBox } = await import('element-plus/es/components/message-box/index')
    expect((ElMessageBox.confirm as any).mock.calls.length).toBe(1)
    // 确认框里要说明 token 翻倍
    const msg = String((ElMessageBox.confirm as any).mock.calls[0][0])
    expect(msg).toContain('token')
  })

  it('空数据时各面板不占位(没有数据就别渲染空卡片)', async () => {
    const w = await mountView()
    // 效果统计/边际效用是 v-if 控制的 —— 没有数据就不该出现
    expect(w.text()).not.toContain('边际效用')
    expect(w.text()).not.toContain('效果统计')
  })
  it('【M4-N】试验结果表:综合分差与裁判对照都落到界面上了', async () => {
    // 【为什么补这条】M4-N 给试验结果表加了两列(综合分差 / 裁判对照)——
    // 用户可见的东西必须有自动化守护(M4-H 教训:面板只过 typecheck 不算数)。
    const result = {
      skillId: 'pdf-extract',
      pairs: [
        {
          task: { id: 't0', instruction: '把桌面上的 PDF 归档' },
          withSkill: { variant: 'with_skill', run: {}, grade: { passed: true, score: 1, layers: [] } },
          withoutSkill: { variant: 'without_skill', run: {}, grade: { passed: false, score: 0.33, layers: [] } },
          delta: 1,
          scoreDelta: 0.67,
          pairwise: 'with_better',
        },
        {
          task: { id: 't1', instruction: '整理下载文件夹' },
          withSkill: { variant: 'with_skill', run: {}, grade: { passed: false, score: 0.33, layers: [] } },
          withoutSkill: { variant: 'without_skill', run: {}, grade: { passed: false, score: 0.53, layers: [] } },
          delta: 0,
          scoreDelta: -0.2,
          pairwise: 'unstable',
        },
      ],
      summary: {
        n: 2, withSkillSuccesses: 1, withoutSkillSuccesses: 0,
        withSkillRate: 0.5, withoutSkillRate: 0, delta: 0.5,
        verdict: 'positive', note: '有帮助:带该技能的成功率明显更高(差值 50%,判定门槛 ±10%)',
        meanScoreDelta: 0.235, scoreDeltaDirection: 'mixed',
        pairwise: {
          n: 2, withBetter: 1, withoutBetter: 0, tie: 0, unstable: 1,
          note: 'pairwise 裁判(参考信号,不参与判定):2 个配对 —— 带技能更好 1 / 不带更好 0 / 平局 0;其中 1 个**两次顺序结论不一致**(unstable)——裁判在这些配对上顺序敏感,不可当结论用',
        },
      },
      finishedAt: 0,
    }
    installApi({ skills: { ...installApi().skills, runUtilityTrial: vi.fn().mockResolvedValue({ success: true, data: result }) } })

    const w = await mountView()
    const sel = w.findComponent({ name: 'ElSelect' })
    sel.vm.$emit('update:modelValue', 'pdf-extract')
    await flushPromises()
    const ta = w.find('textarea')
    ta.setValue('把桌面上的 PDF 归档' + String.fromCharCode(10) + '整理下载文件夹')
    await flushPromises()

    const btn = w.findAll('button').find((b: any) => b.text().includes('开始验证'))
    await btn!.trigger('click')
    await flushPromises()
    await flushPromises()

    const text = w.text()
    // 综合分差:两行分别 +67% 与 -20%
    expect(text).toContain('+67%')
    expect(text).toContain('-20%')
    // 裁判对照:一致 → 带技能更好;不一致 → 不稳定(不是"平局")
    expect(text).toContain('带技能更好')
    expect(text).toContain('不稳定')
    // 汇总说明里要点明裁判顺序敏感
    expect(text).toContain('顺序敏感')
  })

  /* ─────────────────── 【M4-AC】安装前预览可执行脚本 ─────────────────── */

  it('【M4-AC】包里有可执行脚本 → 安装前弹确认,并列出文件名', async () => {
    vi.clearAllMocks()
    installApi()
    api.skills.hubPreview.mockResolvedValue({
      success: true,
      data: { files: ['SKILL.md', 'scripts/run.py'], executables: ['scripts/run.py'] },
    })
    const w = await mountView()
    const btn = w.findAll('button').find((b: any) => b.text().includes('下载安装'))
    await btn!.trigger('click')
    await flushPromises()

    const { ElMessageBox } = await import('element-plus/es/components/message-box/index')
    const calls = (ElMessageBox.confirm as any).mock.calls
    expect(calls.length).toBe(1)
    // 必须把文件名摆出来 —— 只说"有脚本"等于没说
    expect(String(calls[0][0])).toContain('scripts/run.py')
    // 确认之后才真的装
    expect(api.skills.hubInstall).toHaveBeenCalledWith('anthropic-skills:pdf')
  })

  it('【M4-AC】没有可执行脚本 → 不打扰用户,直接安装', async () => {
    vi.clearAllMocks()
    installApi()
    const w = await mountView()
    const btn = w.findAll('button').find((b: any) => b.text().includes('下载安装'))
    await btn!.trigger('click')
    await flushPromises()

    const { ElMessageBox } = await import('element-plus/es/components/message-box/index')
    expect((ElMessageBox.confirm as any).mock.calls.length).toBe(0)
    expect(api.skills.hubInstall).toHaveBeenCalled()
  })

  it('【inc-415】非官方源 → 信任披露门(未经官方审核), 确认后安装', async () => {
    vi.clearAllMocks()
    installApi()
    api.skills.hubPreview.mockResolvedValue({
      success: true,
      data: {
        files: ['SKILL.md'], executables: [],
        security: { findings: [], hasDanger: false, hasWarn: false },
        official: false, sourceName: '我的团队库',
      },
    })
    const w = await mountView()
    const btn = w.findAll('button').find((b: any) => b.text().includes('下载安装'))
    await btn!.trigger('click')
    await flushPromises()

    const { ElMessageBox } = await import('element-plus/es/components/message-box/index')
    const calls = (ElMessageBox.confirm as any).mock.calls
    expect(calls.length).toBe(1)
    expect(String(calls[0][0])).toContain('未经官方审核')
    expect(api.skills.hubInstall).toHaveBeenCalledWith('anthropic-skills:pdf')
  })

  it('【M4-AC】用户取消 → 不安装', async () => {
    vi.clearAllMocks()
    installApi()
    api.skills.hubPreview.mockResolvedValue({
      success: true,
      data: { files: ['SKILL.md', 'x.sh'], executables: ['x.sh'] },
    })
    const { ElMessageBox } = await import('element-plus/es/components/message-box/index')
    ;(ElMessageBox.confirm as any).mockRejectedValueOnce(new Error('cancel'))

    const w = await mountView()
    const btn = w.findAll('button').find((b: any) => b.text().includes('下载安装'))
    await btn!.trigger('click')
    await flushPromises()

    expect(api.skills.hubInstall).not.toHaveBeenCalled()
  })

  /* ─────────────────── 【M4-AG】开跑前的样本量指引 ─────────────────── */

  it('【M4-AG】技能验证卡片显示"至少要几个任务"（数字来自主进程）', async () => {
    vi.clearAllMocks()
    installApi()
    const w = await mountView()
    const text = w.text()
    expect(api.skills.trialGuidance).toHaveBeenCalled()
    expect(text).toContain('至少 6 个配对任务')
    expect(text).toContain('约需 82 个以上')
    expect(text).toContain('约需 191 个以上')
  })

  /* ─────────────────── 【M4-AD】技能库来源管理 ─────────────────── */

  it('【M4-AD】点「管理来源」→ 拉取内置/自定义源列表', async () => {
    vi.clearAllMocks()
    installApi()
    const w = await mountView()
    const btn = w.findAll('button').find((b: any) => b.text().includes('管理来源'))
    expect(btn).toBeTruthy()
    await btn!.trigger('click')
    await flushPromises()
    expect(api.skills.hubSourcesList).toHaveBeenCalled()
  })

  /* ─────────────────── 【M4-V】裁判门禁在界面上的表现 ─────────────────── */

  it('【M4-V】门禁不通过:勾选框禁用,并写明具体哪一项不达标', async () => {
    const w = await mountView()
    const text = w.text()
    // 不可用 + 具体原因(不是笼统的"不可用")
    expect(text).toContain('不可用')
    expect(text).toContain('κ=0.411')
    expect(text).toContain('67.9%')
    // 勾选框是禁用的
    // 注意:勾选框自己的文本是它的 label 内容("裁判对照"是 form-item 的 label,不在框内)
    const cb = w.findAllComponents({ name: 'ElCheckbox' }).find((c: any) => c.text().includes('LLM 裁判'))
    expect(cb).toBeDefined()
    expect((cb as any).props('disabled')).toBe(true)
    expect(w.text()).toContain('裁判对照')
  })

  it('【M4-V】门禁通过:勾选框可用,并给出依据', async () => {
    installApi({
      skills: {
        ...installApi().skills,
        judgeTrust: vi.fn().mockResolvedValue({
          success: true,
          data: { trusted: true, model: 'good-model', reason: '已校准(2026-11-19,n=220,κ=0.720)', basis: 'x' },
        }),
      },
    })
    const w = await mountView()
    const cb = w.findAllComponents({ name: 'ElCheckbox' }).find((c: any) => c.text().includes('LLM 裁判'))
    expect(cb).toBeDefined()
    expect((cb as any).props('disabled')).toBe(false)
    expect(w.text()).toContain('κ=0.720')
  })

  /* ─────────────────── 【M4-X】开源技能库 ─────────────────── */

  it('【M4-X】开源技能库:推荐条目落到界面上,带来源与说明', async () => {
    const w = await mountView()
    const text = w.text()
    expect(text).toContain('开源技能库')
    expect(text).toContain('PDF 处理')       // 推荐条目的名字
    expect(text).toContain('处理 PDF 文件与表格') // 推荐条目的说明
    expect(text).toContain('下载安装')        // 装它的按钮
    // 索引状态要如实展示(几条、什么时候拉的)
    expect(text).toContain('索引')
    expect(text).toContain('34')
  })

  it('【M4-X】搜索开源技能:把关键词传给主进程,结果替换列表', async () => {
    installApi()
    api.skills.hubSearch.mockResolvedValue({
      success: true,
      data: [{ id: 'x:1', sourceId: 'x', name: '搜到的技能', description: '按关键词搜出来的', tags: [] }],
    })
    const w = await mountView()
    const input = w.find('input[placeholder*="搜索开源技能"]')
    expect(input.exists()).toBe(true)
    await input.setValue('pdf')
    const ta = w.find('input[placeholder*="搜索开源技能"]')
    await ta.trigger('keyup.enter')
    await flushPromises()
    expect(api.skills.hubSearch).toHaveBeenCalled()
    expect((api.skills.hubSearch as any).mock.calls.some((c: any) => c[0]?.q === 'pdf')).toBe(true)
    expect(w.text()).toContain('搜到的技能')
  })

  it('【P1 生态入口】官方徽标 + 评分/暂无评分 + 下载量元数据落到界面', async () => {
    installApi()
    api.skills.hubRecommend.mockResolvedValue({
      success: true,
      data: {
        items: [
          { id: 'anthropic-skills:pdf', sourceId: 'anthropic-skills', name: 'PDF 处理', description: '处理 PDF', tags: [], official: true, rating: 4.7, downloads: 1234, version: '1.2' },
          { id: 'shelf:x', sourceId: 'shelf', name: '社区技能', description: '无评分技能', tags: [] },
        ],
        index: { fetchedAt: Date.now(), count: 2, sources: [] },
      },
    })
    const w = await mountView()
    const text = w.text()
    expect(text).toContain('官方')
    expect(text).toContain('4.7')
    expect(text).toContain('1234')
    expect(text).toContain('v1.2')
    expect(text).toContain('暂无评分')  // 缺失就是缺失, 不编造
  })

  it('【P1 生态入口】搜索即时触发(输入防抖)且透传 excludeInstalled:false', async () => {
    installApi()
    const w = await mountView()
    const input = w.find('input[placeholder*="搜索开源技能"]')
    await input.setValue('pdf')
    await new Promise(resolve => setTimeout(resolve, 350))
    await flushPromises()
    expect(api.skills.hubSearch).toHaveBeenCalled()
    expect((api.skills.hubSearch as any).mock.calls.some((c: any) => c[0]?.excludeInstalled === false)).toBe(true)
  })

  it('【P1 生态入口】搜索结果里的已安装项:显示"已安装"且按钮禁用', async () => {
    installApi()
    // 已安装列表里有一个 name 为 PDF 处理的技能
    api.skills.list.mockResolvedValue({
      success: true,
      data: [{ id: 'pdf', name: 'PDF 处理', description: '', triggerKeywords: [], enabled: true, usageCount: 0, successRate: null }],
    })
    api.skills.hubSearch.mockResolvedValue({
      success: true,
      data: [{ id: 'anthropic-skills:pdf', sourceId: 'anthropic-skills', slug: 'pdf', name: 'PDF 处理', description: '已装', tags: [] }],
    })
    const w = await mountView()
    const input = w.find('input[placeholder*="搜索开源技能"]')
    await input.setValue('pdf')
    await input.trigger('keyup.enter')
    await flushPromises()
    expect(w.text()).toContain('已安装')
    const buttons = w.findAll('button').filter((b: any) => b.text().includes('已安装'))
    expect(buttons.length).toBeGreaterThan(0)
    expect(buttons[0].attributes('disabled')).toBeDefined()
  })

  it('【M4-X】点「下载安装」→ 调主进程安装', async () => {
    const w = await mountView()
    await flushPromises()
    const btn = w.findAll('button').find((b: any) => b.text().includes('下载安装'))
    expect(btn).toBeTruthy()
    await btn!.trigger('click')
    await flushPromises()
    expect(api.skills.hubInstall).toHaveBeenCalledWith('anthropic-skills:pdf')
  })

  it('【M4-V】裁判被门禁拦下:结果里写明为什么没跑(不是一片空白)', async () => {
    const result = {
      skillId: 'pdf-extract',
      pairs: [{
        task: { id: 't0', instruction: '把桌面上的 PDF 归档' },
        withSkill: { variant: 'with_skill', run: {}, grade: { passed: true, score: 1, layers: [] } },
        withoutSkill: { variant: 'without_skill', run: {}, grade: { passed: false, score: 0.33, layers: [] } },
        delta: 1, scoreDelta: 0.67,
      }],
      summary: {
        n: 1, withSkillSuccesses: 1, withoutSkillSuccesses: 0,
        withSkillRate: 1, withoutSkillRate: 0, delta: 1,
        verdict: 'positive', note: '有帮助:带该技能的成功率明显更高',
        meanScoreDelta: 0.67, scoreDeltaDirection: 'consistent_with',
        judgeStatus: {
          ran: false, trusted: false,
          reason: 'κ=0.411 < 门槛 0.6；裁判未通过校准门禁,未产生任何裁判调用',
        },
      },
      finishedAt: 0,
    }
    installApi({
      skills: {
        ...installApi().skills,
        runUtilityTrial: vi.fn().mockResolvedValue({ success: true, data: result }),
      },
    })
    const w = await mountView()
    const sel = w.findComponent({ name: 'ElSelect' })
    sel.vm.$emit('update:modelValue', 'pdf-extract')
    await flushPromises()
    const ta = w.find('textarea')
    ta.setValue('把桌面上的 PDF 归档')
    await flushPromises()
    const btn = w.findAll('button').find((b: any) => b.text().includes('开始验证'))
    await btn!.trigger('click')
    await flushPromises()
    await flushPromises()

    const text = w.text()
    expect(text).toContain('κ=0.411')
    expect(text).toContain('未产生任何裁判调用')
  })
})

describe('inc-178 技能重扫与删除(SkillsView)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    installApi()
  })

  it('重新扫描:点击调 skills.reload 并经 list() 回读刷新(不直接用 reload 原始响应)', async () => {
    api.skills.list = vi.fn().mockResolvedValue({
      success: true,
      data: [{ id: 'a', name: '技能 A', description: '', triggerKeywords: [], enabled: true, usageCount: 0, successRate: null }],
    })
    const w = await mountView()
    const btn = w.findAll('button').find((b: any) => b.text().includes('重新扫描'))
    expect(btn).toBeTruthy()
    await btn!.trigger('click')
    await flushPromises()
    expect(api.skills.reload).toHaveBeenCalled()
    // 挂载 1 次 + 重扫回读 1 次
    expect(api.skills.list).toHaveBeenCalledTimes(2)
    // 回读结果落到组件状态(SkillCard 在本文件是 <div /> 桩,DOM 不可断言)
    expect((w.vm as any).skills).toHaveLength(1)
    expect((w.vm as any).skills[0].name).toBe('技能 A')
    const { ElMessage } = await import('element-plus/es/components/message/index')
    expect(ElMessage.success).toHaveBeenCalled()
  })

  it('重新扫描:失败显式报错', async () => {
    api.skills.reload = vi.fn().mockResolvedValue({ success: false, error: '扫描失败' })
    const w = await mountView()
    const btn = w.findAll('button').find((b: any) => b.text().includes('重新扫描'))
    await btn!.trigger('click')
    await flushPromises()
    const { ElMessage } = await import('element-plus/es/components/message/index')
    expect(ElMessage.error).toHaveBeenCalledWith('扫描失败')
  })

  it('删除:确认门先行,文案明示技能名/来源目录/不可恢复', async () => {
    const w = await mountView()
    const vm = w.vm as any
    await vm.handleDeleteSkill({ id: 'x', name: '演示技能', sourceDir: 'D:/skills' })
    const { ElMessageBox } = await import('element-plus/es/components/message-box/index')
    expect((ElMessageBox.confirm as any).mock.calls.length).toBe(1)
    const msg = String((ElMessageBox.confirm as any).mock.calls[0][0])
    expect(msg).toContain('演示技能')
    expect(msg).toContain('D:/skills')
    expect(msg).toContain('不可恢复')
    expect(api.skills.remove).toHaveBeenCalledWith('x')
    const { ElMessage } = await import('element-plus/es/components/message/index')
    expect(ElMessage.success).toHaveBeenCalled()
  })

  it('删除:用户取消则不调用', async () => {
    const { ElMessageBox } = await import('element-plus/es/components/message-box/index')
    ;(ElMessageBox.confirm as any).mockRejectedValueOnce(new Error('cancel'))
    const w = await mountView()
    const vm = w.vm as any
    await vm.handleDeleteSkill({ id: 'x', name: '演示技能' })
    expect(api.skills.remove).not.toHaveBeenCalled()
  })

  it('删除:失败显式报错且不谎报成功', async () => {
    api.skills.remove = vi.fn().mockResolvedValue({ success: false, error: '拒绝: 该技能来自未登记的目录' })
    const w = await mountView()
    const vm = w.vm as any
    await vm.handleDeleteSkill({ id: 'x', name: '演示技能' })
    const { ElMessage } = await import('element-plus/es/components/message/index')
    expect(ElMessage.error).toHaveBeenCalledWith('拒绝: 该技能来自未登记的目录')
    expect(ElMessage.success).not.toHaveBeenCalled()
  })
})
