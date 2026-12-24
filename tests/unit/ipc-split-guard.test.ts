/**
 * IpcServer 拆分守卫（v4.10）
 * ═══════════════════════════════════════════════════════════════
 * 【背景】把 3424 行 / 216 个 handler 的 `registerHandlers()` 按域拆到
 * electron/ipc/ 下：dialog-backup / window / app-config …
 *
 * 【拆分最容易出的两类错，本守卫专门盯这两条】
 *   ① **漏注册**：代码搬到新文件了，但忘了在 IpcServer 里调用 registerXxxIpc
 *      → 该域所有 IPC 静默失效（前端调用得到 "No handler registered"）
 *   ② **重复注册**：原处没删干净，新处又注册一次
 *      → ipcMain 对同 channel 二次 handle 会抛错
 *
 * ① 只能靠"channel 总数对得上"来兜：拆分前后 renderer 能调用的 channel
 *   必须一个不少。所以这里把每个域文件里出现的 channel 名收集起来做核对。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { resolve, join } from 'node:path'

const root = resolve(__dirname, '../..')
const ipcServerPath = join(root, 'electron/core/IpcServer.ts')
const ipcDir = join(root, 'electron/ipc')

const ipcServer = readFileSync(ipcServerPath, 'utf8')

/**
 * 抽取某文件里所有 ipcMain.handle('x:y', ...) 的 channel 名。
 *
 * 【为什么用跨行正则】prettier 会把超长调用格式化成
 *     ipcMain.handle(
 *       'skills:clawhub:registry:install',
 *       async (...) => {...}
 *     )
 * 只匹配单行的正则（ipcMain\.handle\('x'）会**整条漏掉** ——
 * 第七轮就是这样漏掉了 skills:clawhub:registry:install，
 * 是「IpcServer 只剩编排逻辑」那条断言把它揪出来的。
 *
 * 【P1-10 registry 感知】insight 域的 handler 已改引 channelRegistry 的
 *   insightChannels 常量,字符串字面量正则看不见它们;这里解析 registry
 *   的导出常量表,把 `insightChannels.key` 引用也解析成 channel 名。
 *   只解析 registry 文件里真实存在的导出对象,不会误伤其他域。
 */
const registryChannelMaps = new Map<string, Map<string, string>>()
{
  const registryPath = join(ipcDir, 'channelRegistry.ts')
  if (existsSync(registryPath)) {
    const registrySrc = readFileSync(registryPath, 'utf8')
    const objectRe = /export const (\w+)\s*=\s*\{([^}]*)\}/g
    let om: RegExpExecArray | null
    while ((om = objectRe.exec(registrySrc)) !== null) {
      const entries = new Map<string, string>()
      const entryRe = /(\w+):\s*'([^']+)'/g
      let em: RegExpExecArray | null
      while ((em = entryRe.exec(om[2])) !== null) entries.set(em[1], em[2])
      if (entries.size > 0) registryChannelMaps.set(om[1], entries)
    }
  }
}

function channelsIn(src: string): string[] {
  const out: string[] = []
  // 允许 handle( 与字符串之间有换行和空白
  const re = /ipcMain\.handle\(\s*['"]([^'"]+)['"]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src)) !== null) out.push(m[1])
  // registry 常量引用(仅解析已知 registry 导出对象)
  const refRe = /\b(\w+)\.(\w+)\b/g
  let rm: RegExpExecArray | null
  while ((rm = refRe.exec(src)) !== null) {
    const mapped = registryChannelMaps.get(rm[1])?.get(rm[2])
    if (mapped) out.push(mapped)
  }
  return out
}

const domainFiles = readdirSync(ipcDir)
  .filter((f) => f.endsWith('.ts') && f !== 'types.ts' && f !== 'channelRegistry.ts')
  .sort()

describe('IpcServer 拆分完整性', () => {
  it('ipc/ 目录下每个域都导出了 registerXxxIpc 且被 IpcServer 调用', () => {
    expect(domainFiles.length, '至少应有 3 个已拆域').toBeGreaterThanOrEqual(3)

    for (const f of domainFiles) {
      const src = readFileSync(join(ipcDir, f), 'utf8')
      const m = src.match(/export function (register\w+Ipc)\s*\(/)
      expect(m, `${f} 必须有 export function registerXxxIpc`).toBeTruthy()
      const fnName = m![1]

      // IpcServer 里必须 import 且调用它 —— 漏了就是整域静默失效
      expect(ipcServer, `IpcServer 未 import ${fnName}（来自 ${f}）`).toContain(fnName)
      const called = new RegExp(`${fnName}\\s*\\(`).test(
        ipcServer.replace(/^import[\s\S]*?;$/gm, ''),
      )
      expect(called, `IpcServer 未调用 ${fnName} —— 该域所有 handler 不会注册`).toBe(true)
    }
  })

  it('域模块不得 import IpcServer（避免循环依赖）', () => {
    for (const f of domainFiles) {
      const src = readFileSync(join(ipcDir, f), 'utf8')
      expect(src, `${f} 不得 import core/IpcServer`).not.toMatch(/from\s+['"][^'"]*core\/IpcServer['"]/)
    }
  })

  it('同一个 channel 不允许在两处注册（ipcMain 会抛重复 handler）', () => {
    const all = [
      ...channelsIn(ipcServer).map((c) => ({ c, where: 'IpcServer.ts' })),
      ...domainFiles.flatMap((f) =>
        channelsIn(readFileSync(join(ipcDir, f), 'utf8')).map((c) => ({ c, where: f })),
      ),
    ]
    const seen = new Map<string, string>()
    const dups: string[] = []
    for (const { c, where } of all) {
      if (seen.has(c)) dups.push(`${c}: ${seen.get(c)} ↔ ${where}`)
      else seen.set(c, where)
    }
    expect(dups, `重复注册的 channel：\n${dups.join('\n')}`).toEqual([])
  })

  it('核心 channel 一个都不能丢（回归清单）', () => {
    // 这些是 renderer 高频依赖的，拆分时必须全部还在
    const all = new Set([
      ...channelsIn(ipcServer),
      ...domainFiles.flatMap((f) => channelsIn(readFileSync(join(ipcDir, f), 'utf8'))),
    ])
    const mustHave = [
      'dialog:openFile', 'dialog:selectDirectory', 'dialog:saveFile',
      'backup:create', 'backup:list', 'backup:restore', 'backup:exportToFile',
      'window:minimize', 'window:maximize', 'window:close', 'window:hideToTray',
      'app:version', 'config:get', 'config:set', 'config:getAll',
      // 未拆的域也要在（防误删）
      'chat:message:send', 'execution:mode:get', 'execution:mode:set',
    ]
    const missing = mustHave.filter((c) => !all.has(c))
    expect(missing, `以下 channel 丢失：${missing.join(', ')}`).toEqual([])
  })

  it('IpcServer.ts 不再是巨型文件（拆分生效的量化证据）', () => {
    const lines = ipcServer.split(/\r?\n/).length
    // 3424→3157(①)→2644(②)→2294(③)→1934(④)→1554(⑤)→1133(⑥)→492(⑦终轮)
    // 拆前 3424 行 → 现在 492 行，−86%。这个上限只许往下调，不许上调。
    expect(lines, `IpcServer.ts 仍有 ${lines} 行，拆分未生效或已回潮`).toBeLessThan(510)
  })

  it('IpcServer 只剩编排逻辑（不再直接注册 handler）', () => {
    // 只剩 1 个"不该拆"的单通道:conversation:export。它只有一个 handler,为该建文件反而更碎。
    // inc-162 零消费者审计:agent:list / llm:chat / webcontainer:renderer-ready 移除
    // (零消费者),详见 inc162-classification.md。
    //
    // 【这条断言的实际价值】第七轮它抓到了 skills:clawhub:registry:install ——
    // 那个 handler 被 prettier 格式化成了跨行写法（ipcMain.handle( 单独一行），
    // 我的抽取脚本正则只匹配行首，漏了它。总量断言把它揪了出来。
    const ch = channelsIn(ipcServer)
    expect(ch.length, `IpcServer 里还有 ${ch.length} 个 handler：${ch.join(', ')}`).toBeLessThanOrEqual(1)
    const allowed = new Set([
      'conversation:export',
    ])
    const unexpected = ch.filter((c) => !allowed.has(c))
    expect(unexpected, `IpcServer 里出现了意外的 handler：${unexpected.join(', ')}`).toEqual([])
  })

  it('跨行写法的 handler 也能被正确统计（prettier 会把长调用换行）', () => {
    // skills:clawhub:registry:install 就是这种写法，第七轮差点漏掉
    const skillsCh = channelsIn(readFileSync(join(ipcDir, 'skills.ts'), 'utf8'))
    expect(skillsCh, 'skills 域应含跨行写法的 clawhub:registry:install').toContain(
      'skills:clawhub:registry:install',
    )
    expect(skillsCh.length, 'skills 域应为 31 个（30 + inc-83 的 setSecurityApproval）').toBe(31)
  })

  it('ipc/types.ts 提供 IpcContext 且两处一致', () => {
    expect(existsSync(join(ipcDir, 'types.ts'))).toBe(true)
    const t = readFileSync(join(ipcDir, 'types.ts'), 'utf8')
    expect(t).toMatch(/export interface IpcContext/)
    expect(t).toMatch(/log:\s*LogManager/)
    expect(t).toMatch(/novaBoot:/)
  })

  /**
   * skills 域是拆分中最大的单域（29 个 channel），且原来散在 IpcServer 的
   * 4 个不相邻片段里（383 / 982 / 2293 / 2631 附近）。批量搬迁最容易在这里
   * 漏掉一两块 —— 而漏掉的表现是"某个技能的按钮点了没反应"，
   * 很难联想到是拆分造成的。所以这里把全部 channel 名逐个钉死
   * （inc-83 新增 skills:setSecurityApproval 时本守卫及时报红，职责所在）。
   */
  it('skills 域 31 个 channel 一个都不能少', () => {
    const src = readFileSync(join(ipcDir, 'skills.ts'), 'utf8')
    const expected = [
      'skills:list', 'skills:runUtilityTrial',
      'skills:hub:search', 'skills:hub:recommend', 'skills:hub:refresh',
      'skills:hub:sources:list', 'skills:hub:sources:add', 'skills:hub:sources:remove',
      'skills:hub:preview', 'skills:hub:install',
      'skills:trialGuidance', 'skills:judgeTrust',
      'skills:getEffectiveness', 'skills:getUtility',
      'skills:addCustomDir', 'skills:removeCustomDir', 'skills:getCustomDirs',
      'skills:getDirectoryPreview', 'skills:getStorageInfo',
      'skills:remove', 'skills:toggle', 'skills:reload',
      'skills:importFile', 'skills:importUrl', 'skills:importZip', 'skills:importFolder',
      'skills:merge-candidates', 'skills:perform-merge',
      'skills:clawhub:registry:list',
      // 第七轮补搬：这个 handler 被 prettier 格式化成跨行写法
      // （ipcMain.handle( 单独一行），第二轮抽取时正则只匹配行首，漏了它。
      // 是第七轮「IpcServer 只剩编排逻辑」那条总量断言把它揪出来的。
      'skills:clawhub:registry:install',
      // inc-83: 高风险技能允许/撤销 —— 新增 channel 必须在此显式登记
      'skills:setSecurityApproval',
    ]
    const actual = new Set(channelsIn(src))
    const missing = expected.filter((c) => !actual.has(c))
    expect(missing, `skills 域缺少 channel：${missing.join(', ')}`).toEqual([])
    expect(actual.size, 'skills 域 channel 数应为 31（30 + inc-83 的 setSecurityApproval）').toBe(31)
  })

  /**
   * learning / insight 各自归位。
   * 【v4.10 三轮后】insight 拆到 ipc/insight.ts。
   * 【v4.10 五轮后】learning 也拆到 ipc/learning.ts。
   */
  it('learning / insight 各自归位（第五轮拆 learning 后）', () => {
    const skillsSrc = readFileSync(join(ipcDir, 'skills.ts'), 'utf8')
    const inSkills = channelsIn(skillsSrc).filter((c) => c.startsWith('learning:') || c.startsWith('insight:'))
    expect(inSkills, `这些通道不该出现在 skills 域：${inSkills.join(', ')}`).toEqual([])

    // 两个域都已独立，且都不许在 IpcServer 残留
    const all = new Set(channelsIn(ipcServer))
    for (const c of ['learning:recordAcceptance', 'learning:getAcceptance', 'insight:setPricing', 'insight:getPricing']) {
      expect(all.has(c), `${c} 不该再留在 IpcServer`).toBe(false)
    }

    // insight 域 14 个（P1-9 观测看板追加 trends / anomalies / export；P1 失败归因追加 attribution；
    // P1-9 趋势告警追加 alerts:view / alerts:config；P1-9 多维下钻追加 agent-runs:breakdown；
    // P1-6 预算预测追加 agent-runs:budget-forecast；inc-88 路由证据追加 agent-runs:routing-evidence）
    const insightCh = channelsIn(readFileSync(join(ipcDir, 'insight.ts'), 'utf8'))
    expect(insightCh.length, 'insight 域应有 14 个 channel').toBe(14)
    for (const c of [
      'insight:setPricing', 'insight:getPricing', 'insight:cost:today', 'insight:agent-runs',
      'insight:agent-runs:trends', 'insight:agent-runs:breakdown', 'insight:agent-runs:anomalies', 'insight:export',
      'insight:agent-runs:attribution', 'insight:alerts:view', 'insight:alerts:config',
      'insight:agent-runs:budget-forecast', 'insight:agent-runs:routing-evidence',
    ]) {
      expect(insightCh, `insight 域缺少 ${c}`).toContain(c)
    }

    // learning 域 10 个（7 + 3 个技能自进化通道）
    const learningCh = channelsIn(readFileSync(join(ipcDir, 'learning.ts'), 'utf8'))
    expect(learningCh.length, 'learning 域应有 10 个 channel').toBe(10)
    for (const c of [
      'learning:recordAcceptance', 'learning:getAcceptance',
      'learning:get-stats', 'learning:reset',
      'learning:save-skill-proposal', 'learning:get-pending-proposal',
      'learning:clear-pending-proposal',
      'learning:revise-skill', 'learning:skill-history', 'learning:rollback-skill',
    ]) {
      expect(learningCh, `learning 域缺少 ${c}`).toContain(c)
    }
  })

  it('公网 IM 回调域独立注册，且六个 channel 全部保留', () => {
    const source = readFileSync(join(ipcDir, 'im-webhook.ts'), 'utf8')
    const channels = channelsIn(source)
    expect(channels).toHaveLength(6)
    expect(channels.every((channel) => channel.startsWith('channel-webhook:'))).toBe(true)
    for (const channel of [
      'channel-webhook:get',
      'channel-webhook:save-settings',
      'channel-webhook:set-channel',
      'channel-webhook:rotate-key',
      'channel-webhook:revoke-key',
      'channel-webhook:status',
    ]) {
      expect(channels, `im-webhook.ts 缺少 ${channel}`).toContain(channel)
    }
    expect(ipcServer).toContain('registerIMWebhookIpc')
  })

  /**
   * 第三轮拆出的四个域，channel 数量必须对得上。
   * 这四个域原来都散落在非相邻位置（insight 2 处、nova 3 处、channel 2 处），
   * 批量搬迁最容易漏。
   */
  it('第三轮四域 channel 数守恒（sandbox4 / insight14 / nova10 / channel17+5）', () => {
    const expectCount: Record<string, number> = {
      // channel.ts 在第七轮把 permission:*（IM 用户授权，5 个）并了进来，
      // 所以是 7 + 5 = 12; inc-239 新增死信台账检视/重投 2 通道(channel:send-failure-ledger /
      // channel:send-failure-resend,有真实渲染端消费者)后是 9 + 5 = 14; inc-240 失败冷却态可视化
      // 追加 1 通道(channel:send-guard-state,有真实渲染端消费者)后是 10 + 5 = 15; inc-287 bot 线程所有权展示面追加 1 通道(channel:thread-ownership-list,有真实渲染端消费者)后是 11 + 5 = 16; inc-294 消息反应操作面追加 1 通道(channel:message-react,有真实渲染端消费者)后是 12 + 5 = 17; inc-295 会话允许反应预取追加 1 通道(channel:allowed-reactions,有真实渲染端消费者)后是 13 + 5 = 18; inc-299 消息反应读取面追加 1 通道(channel:message-reactions,有真实渲染端消费者)后是 14 + 5 = 19; inc-301 移除本 bot 全部反应追加 1 通道(channel:reaction-remove-own,有真实渲染端消费者)后是 15 + 5 = 20; inc-302 消息动作面追加 1 通道(channel:message-action,有真实渲染端消费者)后是 16 + 5 = 21; inc-306 置顶存量盘点追加 1 通道(channel:pinned-messages,有真实渲染端消费者)后是 17 + 5 = 22; inc-307 入站反应事件留痕追加 1 通道(channel:reaction-events,有真实渲染端消费者)后是 18 + 5 = 23; inc-316 入站置顶事件留痕追加 1 通道(channel:pin-events,有真实渲染端消费者)后是 19 + 5 = 24; inc-323 入站媒体内联预览追加 1 通道(channel:read-inbound-media,有真实渲染端消费者)后是 20 + 5 = 25; inc-327 附件投递台账可见面追加 1 通道(channel:attach-delivery-ledger,有真实渲染端消费者)后是 21 + 5 = 26; inc-328 附件重投面追加 1 通道(channel:attach-delivery-resubmit,有真实渲染端消费者)后是 22 + 5 = 27; inc-332 附件自动重试观测面追加 1 通道(channel:attach-retry-status,有真实渲染端消费者)后是 23 + 5 = 28; inc-338 EventBus 历史面观测面追加 1 通道(channel:event-history,有真实渲染端消费者)后是 24 + 5 = 29。不是回归,是有意的归档。
      // insight.ts 在趋势告警追加 alerts:view / alerts:config 后是 8 + 2 = 10，
      // 用户画像 v2 可见性追加 agent-runs:user-profile 后是 10 + 1 = 11，
      // P1-9 多维下钻追加 agent-runs:breakdown 后是 11 + 1 = 12。
      // P1-6 预算预测追加 agent-runs:budget-forecast 后是 12 + 1 = 13。
      // inc-88 路由证据追加 agent-runs:routing-evidence 后是 13 + 1 = 14。
      // inc-355 诊断历史对比面追加 1 通道(nova:audio:cli:history, 有真实渲染端消费者)后是 8 + 1 = 9。
      // inc-358 诊断历史导出面追加 1 通道(nova:audio:cli:history:export, 有真实渲染端消费者)后是 9 + 1 = 10。
      // inc-370 诊断历史导入面追加 1 通道(nova:audio:cli:history:import, 有真实渲染端消费者)后是 10 + 1 = 11。
      // inc-439 独立搜索页退役,nova:search handler 移除后是 11 - 1 = 10。
      'sandbox.ts': 4, 'insight.ts': 14, 'nova.ts': 10, 'channel.ts': 29,
    }
    for (const [file, n] of Object.entries(expectCount)) {
      const src = readFileSync(join(ipcDir, file), 'utf8')
      const got = channelsIn(src)
      expect(got.length, `${file} 应有 ${n} 个 channel，实际 ${got.length}：${got.join(', ')}`).toBe(n)
    }
    // 这四类前缀不应再出现在 IpcServer
    const leftovers = channelsIn(ipcServer).filter((c) =>
      /^(sandbox|insight|nova|channel):/.test(c),
    )
    expect(leftovers, `IpcServer 里仍有残留：${leftovers.join(', ')}`).toEqual([])
  })

  it('nova 域的模块级 seeded 标志不再挂在 IpcServer 上', () => {
    // 曾经是 IpcServer 的 private static 字段，搬到 nova.ts 模块作用域
    expect(ipcServer).not.toContain('novaSearchSeeded')
    expect(ipcServer).not.toContain('novaVoiceSeeded')
    const novaSrc = readFileSync(join(ipcDir, 'nova.ts'), 'utf8')
    // inc-439：搜索 provider 的 seeded 标志随 nova:search handler 退役移除(WebSearchTool 自带 ensureProvider)
    expect(novaSrc).not.toContain('novaSearchSeeded')
    expect(novaSrc).toContain('let novaVoiceSeeded')
  })

  /**
   * 第四轮：models / permissions / file（31 个 channel,inc-165 新增 file:extract-office）。
   *
   * 这轮最大的陷阱是**单复数同名**：
   *   models:*      模型配置管理   ≠ model:*      评分/用量统计（insight 域）
   *   permissions:* 权限集 CRUD     ≠ permission:* IM 用户授权（channel 域）
   * 如果按"前缀相似"合并，会把两个完全不同的域搅在一起。
   */
  it('第四轮三域 channel 数守恒（models10 / permissions11 / file10）', () => {
    const expectCount: Record<string, number> = {
      'models.ts': 10, 'permissions.ts': 11, 'file.ts': 10,
    }
    for (const [file, n] of Object.entries(expectCount)) {
      const got = channelsIn(readFileSync(join(ipcDir, file), 'utf8'))
      expect(got.length, `${file} 应有 ${n} 个 channel，实际 ${got.length}`).toBe(n)
    }
    const leftovers = channelsIn(ipcServer).filter((c) => /^(models|permissions|file):/.test(c))
    expect(leftovers, `IpcServer 里仍有残留：${leftovers.join(', ')}`).toEqual([])
  })

  it('单复数前缀没有被混在一起（models≠model / permissions≠permission）', () => {
    // models.ts 只能有 models:，不能混入 model:
    const modelsCh = channelsIn(readFileSync(join(ipcDir, 'models.ts'), 'utf8'))
    expect(modelsCh.filter((c) => /^model:/.test(c)), 'models.ts 混入了单数 model:').toEqual([])

    // permissions.ts 只能有 permissions:，不能混入 permission:
    const permCh = channelsIn(readFileSync(join(ipcDir, 'permissions.ts'), 'utf8'))
    expect(permCh.filter((c) => /^permission:/.test(c)), 'permissions.ts 混入了单数 permission:').toEqual([])

    // 反过来：单数前缀必须还在原来的域
    const channelCh = channelsIn(readFileSync(join(ipcDir, 'channel.ts'), 'utf8'))
    for (const c of ['channel:list']) expect(channelCh).toContain(c)
    const all = new Set([
      ...channelsIn(ipcServer),
      ...readdirSync(ipcDir).filter((f) => f.endsWith('.ts') && f !== 'types.ts')
        .flatMap((f) => channelsIn(readFileSync(join(ipcDir, f), 'utf8'))),
    ])
    // permission:* (IM 授权) 与 model:* (用量统计) 都必须还在某处
    for (const c of ['permission:grant', 'permission:revoke', 'model:rate', 'model:usage-total']) {
      expect(all.has(c), `${c} 在拆分中丢失`).toBe(true)
    }
  })

  it('resolveArtifact 已提到 file.ts 模块级（不再是 registerHandlers 的局部闭包）', () => {
    expect(ipcServer).not.toContain('const resolveArtifact')
    const fileSrc = readFileSync(join(ipcDir, 'file.ts'), 'utf8')
    // 必须是模块级（顶格声明），不是嵌在 register 函数体里（那样会有 4 空格缩进）
    expect(fileSrc, 'file.ts 缺少模块级 resolveArtifact').toMatch(/^(const|function) resolveArtifact/m)
    // 且必须出现在 registerFileIpc 之前
    const fnIdx = fileSrc.indexOf('export function registerFileIpc')
    const raIdx = fileSrc.search(/^(const|function) resolveArtifact/m)
    expect(raIdx).toBeGreaterThan(-1)
    expect(raIdx, 'resolveArtifact 必须在 registerFileIpc 之外（之前）声明').toBeLessThan(fnIdx)
  })

  /**
   * 第五轮：task / task-log / gateway / learning（31 个 channel）。
   *
   * 本轮的三个陷阱：
   *   ① task:log:* (8) 虽然是 task: 的子命名空间，但依赖完全不同
   *      （TaskLog 8/10 vs TaskExecutor），拆成独立文件 task-log.ts
   *   ② chat:task:confirm 与 execution:mode:* 物理夹在 task 段中间，
   *      必须留下（属于 chat / 执行模式域）
   *   ③ learning:* 原来散在两处（397 附近 + 1299 附近），要收拢
   */
  it('第五轮四域 channel 数守恒（task3 / tasklog8 / gateway8 / learning10）', () => {
    // inc-159 收口决策队列 #3:移除 task:executeTool/task:confirm-preview 两个损坏
    // 死通道,task 域 7→5(第五轮时 task 域即为 5,「31 个 channel」注释口径恢复吻合)。
    // inc-162 零消费者审计:移除 task:execute(主侧活路径取代)/task:trace(no-op),task 域 5→3。
    const expectCount: Record<string, number> = {
      'task.ts': 3, 'task-log.ts': 8, 'gateway.ts': 8, 'learning.ts': 10,
    }
    for (const [file, n] of Object.entries(expectCount)) {
      const got = channelsIn(readFileSync(join(ipcDir, file), 'utf8'))
      expect(got.length, `${file} 应有 ${n} 个 channel，实际 ${got.length}：${got.join(', ')}`).toBe(n)
    }
    const leftovers = channelsIn(ipcServer).filter((c) =>
      /^(task|gateway|learning):/.test(c),
    )
    expect(leftovers, `IpcServer 里仍有残留：${leftovers.join(', ')}`).toEqual([])
  })

  it('task 与 task:log 分属两个文件（依赖不同的数据通路）', () => {
    const taskCh = channelsIn(readFileSync(join(ipcDir, 'task.ts'), 'utf8'))
    const logCh = channelsIn(readFileSync(join(ipcDir, 'task-log.ts'), 'utf8'))
    // task.ts 不许有 task:log:*
    expect(taskCh.filter((c) => c.startsWith('task:log:')), 'task.ts 混入了 task:log:*').toEqual([])
    // task-log.ts 必须全是 task:log:*
    expect(logCh.every((c) => c.startsWith('task:log:')), 'task-log.ts 混入了非 task:log 通道').toBe(true)
  })

  it('夹在 task 段中间的 chat:task:confirm 与 execution:mode:* 没有被误搬', () => {
    const all = new Set([
      ...channelsIn(ipcServer),
      ...readdirSync(ipcDir).filter((f) => f.endsWith('.ts') && f !== 'types.ts')
        .flatMap((f) => channelsIn(readFileSync(join(ipcDir, f), 'utf8'))),
    ])
    for (const c of ['chat:task:confirm', 'execution:mode:get', 'execution:mode:set']) {
      expect(all.has(c), `${c} 在拆分中丢失`).toBe(true)
    }
    // 且不能跑进 task 域
    const taskSrc = readFileSync(join(ipcDir, 'task.ts'), 'utf8')
    expect(taskSrc).not.toContain("'chat:task:confirm'")
    expect(taskSrc).not.toContain("'execution:mode:")
  })

  /**
   * 第六轮：七个小型域一次搬完（33 个 channel）。
   * schedule6 / hermes8 / model-usage6 / crash4 / routing3 /
   * channel-config4 / execution2
   */
  it('第六轮七域 channel 数守恒', () => {
    const expectCount: Record<string, number> = {
      // inc-429 新增 schedule:notifications:list(通知意图环形缓冲读取面,e2e 探针 + 渲染端同源消费): schedule 6->7。
      'schedule.ts': 7, 'hermes.ts': 8, 'model-usage.ts': 6, 'crash.ts': 4,
      'routing.ts': 3, 'channel-config.ts': 4, 'execution.ts': 2,
    }
    for (const [file, n] of Object.entries(expectCount)) {
      const got = channelsIn(readFileSync(join(ipcDir, file), 'utf8'))
      expect(got.length, `${file} 应有 ${n} 个，实际 ${got.length}：${got.join(', ')}`).toBe(n)
    }
    const prefixes = ['schedule', 'hermes', 'model', 'crash', 'routing', 'channel-config', 'execution']
    const re = new RegExp('^(' + prefixes.join('|') + '):')
    const leftovers = channelsIn(ipcServer).filter((c) => re.test(c))
    expect(leftovers, `IpcServer 里仍有残留：${leftovers.join(', ')}`).toEqual([])
  })

  it('model-usage.ts 只放 model:（单数），不与 models.ts 混淆', () => {
    const muCh = channelsIn(readFileSync(join(ipcDir, 'model-usage.ts'), 'utf8'))
    expect(muCh.every((c) => c.startsWith('model:')), `model-usage.ts 混入了非 model: 通道：${muCh.join(', ')}`).toBe(true)
    const modelsCh = channelsIn(readFileSync(join(ipcDir, 'models.ts'), 'utf8'))
    expect(modelsCh.every((c) => c.startsWith('models:')), 'models.ts 混入了非 models: 通道').toBe(true)
    // 两边不能有交集
    expect(muCh.filter((c) => modelsCh.includes(c))).toEqual([])
  })

  it('execution 域已独立（曾夹在 task 段中间）', () => {
    const exCh = channelsIn(readFileSync(join(ipcDir, 'execution.ts'), 'utf8'))
    expect(exCh.sort()).toEqual(['execution:mode:get', 'execution:mode:set'])
    expect(channelsIn(ipcServer).filter((c) => c.startsWith('execution:'))).toEqual([])
  })

  /**
   * 第七轮（终轮）：chat / mcp / openclaw / demo + permission 并入 channel。
   * 拆前我一直担心 chat 与 mcp 是"状态型、handler 间有隐式耦合"，
   * 实际核查发现：两个域都零方法级局部状态，状态全在单例里。
   * 所以它们和普通域一样能整块搬。这个担心是多余的。
   */
  it('终轮四域 channel 数守恒（chat19 / mcp20 / openclaw1 / demo6）', () => {
    const expectCount: Record<string, number> = {
      // chat 新增 conversation:search 会话全文检索通道（17→18）。
      // inc-430 会话回退数据面新增 checkpoints:list 检查点摘要通道（18→19）。
      // 本守卫是第三处计数钉扎点（另两处:channel-registry / event-channel-guard,
      // a0392b0 已更新）,全量 vitest 暴露漏更,随 inc-430 e2e 批补注。
      // MCP resources / prompts 新增 6 个接口：list/read resources + list/get prompts。
      // inc-162 零消费者审计:openclaw 域移除 batch-execute/check-permission/get-audit-logs/
      // health-check 四个渲染端桥,5→1(execute 保留为 P0 安全 e2e 入口)。
      'chat.ts': 19, 'mcp.ts': 20, 'openclaw.ts': 1, 'demo.ts': 6,
    }
    for (const [file, n] of Object.entries(expectCount)) {
      const got = channelsIn(readFileSync(join(ipcDir, file), 'utf8'))
      expect(got.length, `${file} 应有 ${n} 个，实际 ${got.length}：${got.join(', ')}`).toBe(n)
    }
  })

  it('permission:*（IM 用户授权）并入 channel 域，且与 permissions:* 分离', () => {
    const chCh = channelsIn(readFileSync(join(ipcDir, 'channel.ts'), 'utf8'))
    const permInChannel = chCh.filter((c) => c.startsWith('permission:'))
    expect(permInChannel.length, 'channel.ts 应有 5 个 permission:*').toBe(5)

    // 复数 permissions:* 必须在 permissions.ts，不进 channel.ts
    const pluralInChannel = chCh.filter((c) => c.startsWith('permissions:'))
    expect(pluralInChannel, 'channel.ts 混入了复数 permissions:*').toEqual([])

    // 两套都在，一个不少
    const all = new Set([
      ...channelsIn(ipcServer),
      ...readdirSync(ipcDir).filter((f) => f.endsWith('.ts') && f !== 'types.ts')
        .flatMap((f) => channelsIn(readFileSync(join(ipcDir, f), 'utf8'))),
    ])
    for (const c of ['permission:grant', 'permission:revoke', 'permission:export', 'permission:import', 'permission:list']) {
      expect(all.has(c), `${c} 丢失`).toBe(true)
    }
    expect(channelsIn(readFileSync(join(ipcDir, 'permissions.ts'), 'utf8')).length).toBe(11)
  })

  it('全仓 channel 总数守恒（拆前 216 个一个不少）', () => {
    const all = [
      ...channelsIn(ipcServer),
      ...readdirSync(ipcDir)
        .filter((f) => f.endsWith('.ts') && f !== 'types.ts')
        .flatMap((f) => channelsIn(readFileSync(join(ipcDir, f), 'utf8'))),
    ]
    const dup = all.filter((c, i) => all.indexOf(c) !== i)
    expect(dup, `重复的 channel：${[...new Set(dup)].join(', ')}`).toEqual([])
    // 拆前 216 个 handler；拆分过程中的删除/新增要能解释，这里锁总量下界
    expect(all.length, `全仓 channel 只有 ${all.length} 个，明显少于拆前 216`).toBeGreaterThan(200)
  })
})
