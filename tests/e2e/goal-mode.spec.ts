import { test, expect, shouldRunElectronE2E } from './helpers/electron-app'
import { addProviderAndReload, createConversationViaUi } from './helpers/electron-app'
import { spawn } from 'node:child_process'
import path from 'node:path'

/**
 * /goal 目标持续推进 · e2e（v4.9）
 * ═══════════════════════════════════════════════════════════════════════
 * 【为什么必须有这条 e2e】
 * /goal 有 9 个单测，但那些只证明了 GoalRunner 这个类的逻辑对 ——
 * 证明不了「用户在输入框敲 /goal xxx，真的会走目标路径」。
 * 这中间还隔着：ChatManager 的前缀识别、safe 模式拦截、占位消息、
 * broadcast、execution mode 读取。任何一环断了，单测全绿但功能是死的。
 *
 * 【本用例钉住的链路】
 *   /goal 前缀 → ChatManager.runGoalMode → GoalRunner → 多批 brain.run
 *   → 判定 done:true → 停 → 最终消息里出现「目标已达成」
 *
 * 【与 mock-llm.spec 的区别】
 * 那个测的是"单次对话流式链路"；这个测的是"目标模式的多批编排"，
 * 需要 mock 额外支持判定请求（MOCK_GOAL_DONE_AFTER 控制第几批达成）。
 */

const MOCK_PORT = 9975

async function startMock(): Promise<ReturnType<typeof spawn>> {
  const repoRoot = path.resolve(__dirname, '..', '..')
  const mock = spawn(
    process.execPath,
    [path.join(repoRoot, 'scripts', 'mock-llm-server.mjs'), String(MOCK_PORT)],
    {
      cwd: repoRoot,
      stdio: 'ignore',
      env: { ...process.env, MOCK_GOAL_DONE_AFTER: '1' },
    },
  )
  for (let i = 0; i < 30; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${MOCK_PORT}/health`)
      if (r.ok) return mock
    } catch { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error('mock LLM 未能启动')
}

test.describe('/goal 目标模式', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1')

  test('/goal 前缀真的进入目标模式，并在达成后停下', async ({ window }) => {
    const mock = await startMock()
    try {
      const providerId = await addProviderAndReload(window, {
        name: 'Mock (/goal e2e)',
        baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`,
        models: [{ id: 'mock-model', name: 'mock-model', capabilities: ['chat'] }],
      })
      expect(providerId, '注入 provider 失败').toBeTruthy()

      // 目标模式在「纯对话」下会被拒 —— 必须先切到「执行」
      await window.evaluate(async () => {
        await (window as any).electronAPI.execution.setMode('craft')
      })

      await window.click('nav.sidenav a.nav-icon[href$="#/chat"]').catch(() => {})
      await window.waitForTimeout(800)
      await createConversationViaUi(window)

      const convId = await window.evaluate(async () => {
        const l = await (window as any).electronAPI.chat.conversations()
        return (l?.data || [])[0]?.id ?? null
      })
      expect(convId, '拿不到会话').toBeTruthy()

      // 走真实入口：sendMessage 带 /goal 前缀
      await window.evaluate(async ({ id, providerId }: { id: string; providerId: string }) => {
        await (window as any).electronAPI.chat.sendMessage(
          id,
          '/goal 完成一个可以立即达成的演示目标',
          providerId,
          'mock-model',
        )
      }, { id: convId!, providerId })

      // 等最终结果出现「目标已达成」
      await window.waitForFunction(() => {
        const bubbles = document.querySelectorAll('.message.assistant')
        for (const b of Array.from(bubbles)) {
          if ((b.textContent ?? '').includes('目标已达成')) return true
        }
        return false
      }, { timeout: 45_000 })

      const texts = await window.evaluate(() =>
        Array.from(document.querySelectorAll('.message.assistant')).map((e: any) => (e.textContent ?? '').trim()))

      const goalBubble = texts.find((t) => t.includes('目标已达成'))
      expect(goalBubble, `没有目标达成气泡:${JSON.stringify(texts)}`).toBeTruthy()
      // 必须标明批数（证明真的走了 GoalRunner 的批次编排，不是普通一次回复）
      expect(goalBubble).toMatch(/\d+\s*批/)
      // 不能是失败的
      expect(goalBubble).not.toContain('目标模式执行失败')
    } finally {
      mock.kill()
    }
  })

  test('纯对话模式下 /goal 被拒绝并说明原因', async ({ window }) => {
    const mock = await startMock()
    try {
      const providerId = await addProviderAndReload(window, {
        name: 'Mock (/goal safe e2e)',
        baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`,
        models: [{ id: 'mock-model', name: 'mock-model', capabilities: ['chat'] }],
      })
      await window.evaluate(async () => {
        await (window as any).electronAPI.execution.setMode('safe')
      })

      await window.click('nav.sidenav a.nav-icon[href$="#/chat"]').catch(() => {})
      await window.waitForTimeout(800)
      await createConversationViaUi(window)

      const convId = await window.evaluate(async () => {
        const l = await (window as any).electronAPI.chat.conversations()
        return (l?.data || [])[0]?.id ?? null
      })

      await window.evaluate(async ({ id, providerId }: { id: string; providerId: string }) => {
        await (window as any).electronAPI.chat.sendMessage(id, '/goal 随便什么目标', providerId, 'mock-model')
      }, { id: convId!, providerId })

      await window.waitForFunction(() => {
        const bubbles = document.querySelectorAll('.message.assistant')
        for (const b of Array.from(bubbles)) {
          if ((b.textContent ?? '').includes('纯对话')) return true
        }
        return false
      }, { timeout: 20_000 })

      const texts = await window.evaluate(() =>
        Array.from(document.querySelectorAll('.message.assistant')).map((e: any) => (e.textContent ?? '').trim()))
      expect(texts.some((t) => t.includes('纯对话')), `应提示纯对话模式拒绝:${JSON.stringify(texts)}`).toBe(true)

      // 恢复，避免污染后续 spec
      await window.evaluate(async () => {
        await (window as any).electronAPI.execution.setMode('craft')
      })
    } finally {
      mock.kill()
    }
  })
})
