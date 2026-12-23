import { test, expect, shouldRunElectronE2E, addProviderAndReload } from './helpers/electron-app'
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnMockLlm } from './helpers/mock-llm-spawn'

/**
 * inc-429「调度产品化三件套」e2e —— 调度通知四语义的端到端验收。
 *
 * 覆盖(与 tests/unit/schedule-notifier.test.ts / schedule-expiry.test.ts 互补,
 * 这里钉的是**真实 Electron 进程内**的发射/落账/UI 消费链路):
 *   · date 型到期 → 一次性 expire intent + 任务停用落账 + 不弹浮面(fail 唯一必达)
 *   · 执行失败 → fail intent 携带 reason/logId(日志 id 前缀契约)+ 右下角浮面
 *     双按钮(查看详情/立即重试)+ 点「立即重试」浮面即 dismiss
 *   · schedule.notify.fail 开关关 → 任务照跑照落账,但 fail intent 与浮面都不发射
 *   · success 语义(残余1+B):开关关(默认)→ 任务真成功但零意图发射、失败计数不受
 *     影响;开关开 → success intent 入环形缓冲(mock LLM marker 驱动)+ 日志钉
 *     OS 通知决策行
 *   · 浮面「查看详情」→ 路由 /schedule + 任务过滤下钻:历史面板只剩被钻任务的日志
 *
 * 【成功触发的确定性】(残余1,取代旧「有意不覆盖 success」缺口):自启专用 mock
 * LLM(端口 9977,与 mock-llm.spec 的 9974 / learning-loop 的 9975/9976 错开)并
 * 注入为启用 provider;指令含 [NW_E2E_SUCCESS] marker 时 mock 回 clipboard_read
 * 步骤链(无 params、无 resource,safe 模板放行,gateway 直达 clipboard.readText(),
 * 零 fs/网络依赖)。OS 弹窗断言采用【日志证据路】(残余B):showOsNotification 在
 * 主进程日志文件留决策行(「系统通知已发出 task=... kind=...」或「跳过」,taskId
 * 嵌消息串保单行),本 spec 轮询 userData/logs/*.log 正/负钉「调用点被到达」;
 * 视觉弹窗渲染本身仍不做像素断言(OS 级、CI 不可控,人工巡览覆盖)。missed
 * 补执行文案变体由 schedule-notifier.test.ts 单测钉死。
 *
 * 跑法(须先 npm run build 生成 dist-electron/main.js):
 *   $env:E2E_ELECTRON='1'; npx playwright test tests/e2e/schedule-notify.spec.ts
 * 【注意】.spec.ts 属 @playwright/test runner;勿塞进 vitest(会假失败,
 * 见 vitest.e2e.config.ts 头注)。
 *
 * 【失败触发的确定性】每个测试用全新 userData(无 provider)→ 规划器解析不出
 * 步骤 → executeTask 抛「无法解析指令为可执行步骤」→ 必发 fail intent;
 * once 型任务把执行时间设在 ~1.2-2.5s 后,tick(1s)必命中。
 */

const repoRoot = path.resolve(__dirname, '..', '..')
const mainEntry = path.join(repoRoot, 'dist-electron', 'main.js')

async function launch(userDataDir: string): Promise<{ app: ElectronApplication; window: Page }> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && value !== undefined,
    ),
  ) as Record<string, string>
  const app = await electron.launch({
    args: [mainEntry, '--no-sandbox', `--user-data-dir=${userDataDir}`],
    cwd: repoRoot,
    env: {
      ...env,
      NW_E2E: '1',
      NW_SKIP_SPLASH: '1',
      NW_APPCONTAINER_CACHE: path.join(userDataDir, 'appcontainer-grants-v1.txt'),
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
    },
    timeout: 30_000,
  })
  const window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  await window.waitForSelector('#app', { timeout: 15_000 })
  await window.waitForTimeout(800)
  return { app, window }
}

/** 读主进程通知环形缓冲副本(与渲染端角标/横幅/浮面同源)。 */
async function listIntents(window: Page): Promise<any[]> {
  return window.evaluate(async () => {
    const result = await (window as any).electronAPI.schedule.notificationsList()
    return result?.data ?? []
  })
}

/** 轮询等待满足条件的 intent;超时抛出带环形缓冲摘要的错误(便于诊断)。 */
async function waitForIntent(
  window: Page,
  predicate: (intent: any) => boolean,
  timeoutMs = 30_000,
): Promise<any> {
  const deadline = Date.now() + timeoutMs
  let last: any[] = []
  while (Date.now() < deadline) {
    last = await listIntents(window)
    const hit = last.find(predicate)
    if (hit) return hit
    await window.waitForTimeout(500)
  }
  const summary = last.map((intent) => `${intent.kind}:${intent.taskName}`).join(', ') || '(空)'
  throw new Error(`等待通知意图超时(${timeoutMs}ms);当前环形缓冲: ${summary}`)
}

async function addTask(window: Page, payload: Record<string, unknown>): Promise<any> {
  return window.evaluate(async (taskPayload: Record<string, unknown>) => {
    const result = await (window as any).electronAPI.schedule.add(taskPayload)
    if (!result?.success) throw new Error(`schedule.add 失败: ${result?.error}`)
    return result.data
  }, payload)
}

async function listTasks(window: Page): Promise<any[]> {
  return window.evaluate(async () => {
    const result = await (window as any).electronAPI.schedule.list()
    return result?.data ?? []
  })
}

/** 读主进程日志文件(electron-log 写 userData/logs/*.log);目录不存在返回 ''。
 *  【残余B】OS 通知断言的日志证据路:showOsNotification 决策行落此文件。 */
function readMainLogs(userDataDir: string): string {
  const logsDir = path.join(userDataDir, 'logs')
  try {
    return fs
      .readdirSync(logsDir)
      .filter((name) => name.endsWith('.log'))
      .map((name) => fs.readFileSync(path.join(logsDir, name), 'utf-8'))
      .join('\n')
  } catch {
    return ''
  }
}

test.describe('schedule notifications (inc-429)', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1')

  test('date expiry fires a one-shot expire intent and disables the task', async () => {
    test.setTimeout(120_000)
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newworld-schedule-notify-expire-'))
    let app: ElectronApplication | null = null
    try {
      const launched = await launch(userDataDir)
      app = launched.app
      const window = launched.window

      // at 已过期 → 下一个 tick(≤1s)即应停用并发 expire
      const task = await addTask(window, {
        name: 'e2e到期任务',
        instruction: '读取文件',
        scheduleType: 'daily',
        scheduleValue: '09:00',
        retryCount: 0,
        enabled: true,
        expires: { kind: 'date', at: Date.now() - 1000 },
      })
      expect(task?.id).toBeTruthy()

      const intent = await waitForIntent(
        window,
        (candidate) => candidate.kind === 'expire' && candidate.taskId === task.id,
        30_000,
      )

      // intent 契约:渲染端角标/横幅/浮面消费的字段齐全且类型正确
      expect(typeof intent.id).toBe('string')
      expect(intent.taskName).toBe('e2e到期任务')
      expect(intent.title).toContain('e2e到期任务')
      expect(intent.title).toContain('已到期停用')
      expect(typeof intent.text).toBe('string')
      expect(intent.text.length).toBeGreaterThan(0)
      expect(intent.params).toBeTruthy()
      expect(typeof intent.at).toBe('number')

      // 任务落账:停用 + 无下次运行 + 一次性通知标记持久化
      const listed = (await listTasks(window)).find((item) => item.id === task.id)
      expect(listed?.enabled).toBe(false)
      expect(listed?.nextRunTime).toBeUndefined()
      expect(typeof listed?.expireNotifiedAt).toBe('number')

      // expire 不弹浮面(fail 唯一必达)
      await expect(window.locator('[data-testid="schedule-fail-toast"]')).toHaveCount(0)

      // 一次性:多过几个 tick 后同任务仍只有一条 expire
      await window.waitForTimeout(3500)
      const again = (await listIntents(window)).filter(
        (candidate) => candidate.kind === 'expire' && candidate.taskId === task.id,
      )
      expect(again).toHaveLength(1)
    } finally {
      if (app) await app.close().catch(() => {})
      fs.rmSync(userDataDir, { recursive: true, force: true })
    }
  })

  test('fail intent carries reason/logId and drives the retry toast', async () => {
    test.setTimeout(120_000)
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newworld-schedule-notify-fail-'))
    let app: ElectronApplication | null = null
    try {
      const launched = await launch(userDataDir)
      app = launched.app
      const window = launched.window

      const task = await addTask(window, {
        name: 'e2e失败任务',
        instruction: '读取文件',
        scheduleType: 'once',
        scheduleValue: new Date(Date.now() + 1500).toISOString(),
        retryCount: 0,
        enabled: true,
      })
      expect(task?.id).toBeTruthy()

      // 全新 profile 无 provider → 规划失败 → 确定性 fail
      const intent = await waitForIntent(
        window,
        (candidate) => candidate.kind === 'fail' && candidate.taskId === task.id,
        40_000,
      )

      expect(intent.title).toContain('e2e失败任务')
      expect(intent.title).toContain('执行失败')
      expect(typeof intent.text).toBe('string')
      expect(intent.text.length).toBeGreaterThan(0)
      // 深链参数:reason 人话化的原料非空;logId 符合 schedule_<taskId>_<ts> 契约
      expect(typeof intent.params?.reason).toBe('string')
      expect(String(intent.params?.reason).length).toBeGreaterThan(0)
      expect(String(intent.params?.logId)).toMatch(new RegExp(`^schedule_${task.id}_\\d+$`))

      // 浮面:任务名 + 双按钮
      const toast = window.locator('[data-testid="schedule-fail-toast"]')
      await expect(toast).toBeVisible({ timeout: 10_000 })
      await expect(toast).toContainText('e2e失败任务')
      await expect(toast).toContainText('查看详情')
      await expect(toast).toContainText('立即重试')

      // 任务落账:lastStatus=failed,runCount +1(inc-429 执行计数,失败也计)
      const listed = (await listTasks(window)).find((item) => item.id === task.id)
      expect(listed?.lastStatus).toBe('failed')
      expect(listed?.runCount).toBe(1)

      // 立即重试:浮面即 dismiss(规划失败条目 steps 为空,重跑语义由单测钉;
      // 这里钉 UI 契约 —— 点按后浮面不再呈现)
      await toast.getByRole('button', { name: '立即重试' }).click()
      await expect(toast).toBeHidden({ timeout: 10_000 })
    } finally {
      if (app) await app.close().catch(() => {})
      fs.rmSync(userDataDir, { recursive: true, force: true })
    }
  })

  test('fail switch off suppresses both the intent and the toast', async () => {
    test.setTimeout(120_000)
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newworld-schedule-notify-off-'))
    let app: ElectronApplication | null = null
    try {
      const launched = await launch(userDataDir)
      app = launched.app
      const window = launched.window

      const setOk = await window.evaluate(async () => {
        const result = await (window as any).electronAPI.config.set('schedule.notify.fail', false)
        return result?.success !== false
      })
      expect(setOk).toBe(true)

      const task = await addTask(window, {
        name: 'e2e开关关任务',
        instruction: '读取文件',
        scheduleType: 'once',
        scheduleValue: new Date(Date.now() + 1500).toISOString(),
        retryCount: 0,
        enabled: true,
      })
      expect(task?.id).toBeTruthy()

      // 先证明任务真的跑过且失败(否则「无 intent」可能是「没跑」的假阴性)
      await window.waitForFunction(
        async (taskId: string) => {
          const result = await (window as any).electronAPI.schedule.list()
          const target = (result?.data ?? []).find((item: any) => item.id === taskId)
          return target?.lastStatus === 'failed'
        },
        task.id,
        { timeout: 40_000 },
      )

      // 通知发射窗口给足(开关在发射时读取;3s > 3 个 tick)
      await window.waitForTimeout(3000)

      const failIntents = (await listIntents(window)).filter(
        (candidate) => candidate.kind === 'fail' && candidate.taskId === task.id,
      )
      expect(failIntents).toHaveLength(0)
      await expect(window.locator('[data-testid="schedule-fail-toast"]')).toHaveCount(0)

      // 【保真修正钉】推送关只抑制意图/浮面/系统通知;角标/横幅计数源是专用持久失败
      // 日志(notificationsList.failCount24h,与 schedule:fail-count 广播同源),
      // 此失败必须仍被计数。
      const failCount = await window.evaluate(async () => {
        const result = await (window as any).electronAPI.schedule.notificationsList()
        return result?.failCount24h
      })
      expect(typeof failCount).toBe('number')
      expect(failCount).toBeGreaterThanOrEqual(1)
    } finally {
      if (app) await app.close().catch(() => {})
      fs.rmSync(userDataDir, { recursive: true, force: true })
    }
  })

  test('success semantics: silent by default, intent emitted when the switch is on', async () => {
    test.setTimeout(150_000)
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newworld-schedule-notify-success-'))
    // 【残余1】专用端口 mock LLM:spawnMockLlm 健康等待通过后才继续(启动失败响亮抛出)
    const mock = await spawnMockLlm(9977)
    let app: ElectronApplication | null = null
    try {
      const launched = await launch(userDataDir)
      app = launched.app
      const window = launched.window

      // 注入启用 provider → 调度规划器经 InstructionGenerator 向 mock 要成功步骤链
      await addProviderAndReload(window, {
        name: 'e2e-success-mock',
        baseUrl: `${mock.baseUrl}/v1`,
        models: [{ id: 'mock-model', name: 'mock-model', capabilities: ['chat'] }],
      })

      // 任务一:success 开关默认关 → 任务真成功,但零意图发射、失败计数不受影响
      const taskQuiet = await addTask(window, {
        name: 'e2e成功静默任务',
        instruction: '[NW_E2E_SUCCESS] 验证 success 默认静默',
        scheduleType: 'once',
        scheduleValue: new Date(Date.now() + 1500).toISOString(),
        retryCount: 0,
        enabled: true,
      })
      expect(taskQuiet?.id).toBeTruthy()
      // 先证明任务真的跑成功了(否则「无 intent」可能是「没跑/跑了但失败」的假阴性)
      await window.waitForFunction(
        async (taskId: string) => {
          const result = await (window as any).electronAPI.schedule.list()
          const target = (result?.data ?? []).find((item: any) => item.id === taskId)
          return target?.lastStatus === 'success' && target?.runCount === 1
        },
        taskQuiet.id,
        { timeout: 60_000 },
      )
      // 发射窗口给足(3s > 3 个 tick):该任务零意图、零浮面
      await window.waitForTimeout(3000)
      const quietIntents = (await listIntents(window)).filter((candidate) => candidate.taskId === taskQuiet.id)
      expect(quietIntents).toHaveLength(0)
      await expect(window.locator('[data-testid="schedule-fail-toast"]')).toHaveCount(0)
      // 成功不碰失败计数:全新 profile 无任何失败 → 0(failLog 路也不被误写)
      const quietFailCount = await window.evaluate(async () => {
        const result = await (window as any).electronAPI.schedule.notificationsList()
        return result?.failCount24h
      })
      expect(quietFailCount).toBe(0)

      // 【残余B】OS 通知负钉:开关关 → 零意图 → showOsNotification 恒不被到达;
      // 此刻任务二尚未创建,日志文件里不该有该任务的任何系统通知决策行(无干扰源)
      const quietLogHit = readMainLogs(userDataDir)
        .split(/\r?\n/)
        .some((line) => line.includes('[ScheduleNotifier] 系统通知') && line.includes(taskQuiet.id))
      expect(quietLogHit).toBe(false)

      // 任务二:打开 success 开关 → success intent 入环形缓冲(浮面只承载 fail,无 toast)
      const setOk = await window.evaluate(async () => {
        const result = await (window as any).electronAPI.config.set('schedule.notify.success', true)
        return result?.success !== false
      })
      expect(setOk).toBe(true)

      const taskLoud = await addTask(window, {
        name: 'e2e成功发射任务',
        instruction: '[NW_E2E_SUCCESS] 验证开关打开后 success intent 发射',
        scheduleType: 'once',
        scheduleValue: new Date(Date.now() + 1500).toISOString(),
        retryCount: 0,
        enabled: true,
      })
      expect(taskLoud?.id).toBeTruthy()

      const intent = await waitForIntent(
        window,
        (candidate) => candidate.kind === 'success' && candidate.taskId === taskLoud.id,
        60_000,
      )
      // intent 契约:标题 = 任务名 + 状态词;正文非空;kind/taskId 对齐
      expect(intent.kind).toBe('success')
      expect(intent.title).toContain('e2e成功发射任务')
      expect(intent.title).toContain('执行成功')
      expect(typeof intent.text).toBe('string')
      expect(intent.text.length).toBeGreaterThan(0)

      // 任务落账:lastStatus=success,runCount=1;成功仍不碰失败计数
      const listed = (await listTasks(window)).find((item) => item.id === taskLoud.id)
      expect(listed?.lastStatus).toBe('success')
      expect(listed?.runCount).toBe(1)
      const loudFailCount = await window.evaluate(async () => {
        const result = await (window as any).electronAPI.schedule.notificationsList()
        return result?.failCount24h
      })
      expect(loudFailCount).toBe(0)
      // success 永不产浮面(浮面只承载 fail)
      await expect(window.locator('[data-testid="schedule-fail-toast"]')).toHaveCount(0)

      // 【残余B】OS 通知正钉(日志证据路):主进程必须到达 showOsNotification 调用点
      // 并在日志文件留决策行(已发出=真调 Notification.show;跳过=系统不支持静默降级)。
      // 轮询重试容纳 electron-log 异步落盘;视觉弹窗渲染本身仍不做像素断言。
      const osLineDeadline = Date.now() + 15_000
      let osLine = ''
      while (Date.now() < osLineDeadline && !osLine) {
        osLine = readMainLogs(userDataDir)
          .split(/\r?\n/)
          .find(
            (line) => line.includes('[ScheduleNotifier] 系统通知') && line.includes(taskLoud.id),
          ) ?? ''
        if (!osLine) await window.waitForTimeout(500)
      }
      expect(osLine, '日志文件未见系统通知决策行(showOsNotification 未被到达?)').not.toBe('')
      expect(osLine).toMatch(/已发出|跳过/)
    } finally {
      mock.kill()
      if (app) await app.close().catch(() => {})
      fs.rmSync(userDataDir, { recursive: true, force: true })
    }
  })

  test('fail toast deep-links into the task-filtered run history', async () => {
    test.setTimeout(150_000)
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newworld-schedule-notify-drill-'))
    let app: ElectronApplication | null = null
    try {
      const launched = await launch(userDataDir)
      app = launched.app
      const window = launched.window

      // 两个 once 任务各带独有 instruction 标记,先后失败
      const taskA = await addTask(window, {
        name: 'e2e下钻A',
        instruction: 'instruction-e2e下钻A',
        scheduleType: 'once',
        scheduleValue: new Date(Date.now() + 1200).toISOString(),
        retryCount: 0,
        enabled: true,
      })
      const taskB = await addTask(window, {
        name: 'e2e下钻B',
        instruction: 'instruction-e2e下钻B',
        scheduleType: 'once',
        scheduleValue: new Date(Date.now() + 2500).toISOString(),
        retryCount: 0,
        enabled: true,
      })
      expect(taskA?.id).toBeTruthy()
      expect(taskB?.id).toBeTruthy()

      // 环形缓冲出现两个不同任务的 fail intent
      await window.waitForFunction(
        async () => {
          const result = await (window as any).electronAPI.schedule.notificationsList()
          const list = result?.data ?? []
          const ids = new Set(
            list.filter((intent: any) => intent.kind === 'fail').map((intent: any) => intent.taskId),
          )
          return ids.size === 2
        },
        undefined,
        { timeout: 60_000 },
      )
      // 两个任务都是 once,失败后不再有新 fail;等渲染端 ing 稳定后再读浮面标题
      await window.waitForTimeout(1000)

      // 浮面承载最近一条 fail;读标题判定被钻任务,其余断言随之适配
      const toast = window.locator('[data-testid="schedule-fail-toast"]')
      await expect(toast).toBeVisible({ timeout: 10_000 })
      const title = (await toast.locator('.sched-toast__title').textContent()) ?? ''
      const isA = title.includes('e2e下钻A')
      const drilled = isA
        ? { id: taskA.id, instruction: 'instruction-e2e下钻A' }
        : { id: taskB.id, instruction: 'instruction-e2e下钻B' }
      const otherInstruction = isA ? 'instruction-e2e下钻B' : 'instruction-e2e下钻A'

      // 查看详情:dismiss 浮面 + 跳 /schedule + 登记下钻标记
      await toast.getByRole('button', { name: '查看详情' }).click()
      await expect(toast).toBeHidden({ timeout: 10_000 })
      await window.waitForURL(/#\/schedule/, { timeout: 10_000 })

      // 任务过滤下拉呈现(schedule.list 有选项),且下钻过滤已生效:
      // 表格所有行都属于被钻任务(其日志 instruction 在行内),另一任务日志不串入
      await expect(window.locator('[data-testid="task-history-task-filter"]')).toBeVisible({ timeout: 15_000 })
      await window.waitForFunction(
        (marker: string) => {
          const rows = Array.from(
            document.querySelectorAll('.task-history .el-table__body tbody tr'),
          )
          if (rows.length === 0) return false
          return rows.every((row) => (row.textContent ?? '').includes(marker))
        },
        drilled.instruction,
        { timeout: 15_000 },
      )
      const tableText = (await window.locator('.task-history .el-table').first().textContent()) ?? ''
      expect(tableText).not.toContain(otherInstruction)
    } finally {
      if (app) await app.close().catch(() => {})
      fs.rmSync(userDataDir, { recursive: true, force: true })
    }
  })
})
