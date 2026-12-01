import { test, expect, shouldRunElectronE2E } from './helpers/electron-app'
import { addProviderAndReload, createConversationViaUi } from './helpers/electron-app'
import { spawn } from 'node:child_process'
import path from 'node:path'

/**
 * 上下文用量仪表 · e2e（v4.9）
 * ═══════════════════════════════════════════════════════════════════════
 * 【为什么必须有这条 e2e】
 * ContextMeter 有 10 个单测，但那些是 mount 组件本身 —— 证明不了
 * 「输入框工具栏里真的有这个仪表」，也证明不了「悬停能看到 token 明细」。
 * 更要紧的是：**它有没有真的读到主进程的 usage**。
 *
 * 单测里 used/limit 是手传的；真实运行时这两个值要走
 * orb store → setExactUsage → 组件。这条链路断了，单测照样全绿。
 *
 * 【本用例钉住】
 *   ① 工具栏渲染出仪表（data-testid="context-meter"）
 *   ② 悬停 title 里有「上下文已用」与「数据来源」
 *   ③ 跑一轮真实对话后，仪表数值真的变了（证明 usage 链路通）
 */

const MOCK_PORT = 9976

async function startMock(): Promise<ReturnType<typeof spawn>> {
  const repoRoot = path.resolve(__dirname, '..', '..')
  const mock = spawn(
    process.execPath,
    [path.join(repoRoot, 'scripts', 'mock-llm-server.mjs'), String(MOCK_PORT)],
    { cwd: repoRoot, stdio: 'ignore' },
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

test.describe('上下文用量仪表', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1')

  test('工具栏渲染仪表，悬停显示 token 明细', async ({ window }) => {
    await window.click('nav.sidenav a.nav-icon[href$="#/chat"]').catch(() => {})
    await window.waitForTimeout(800)

    const meter = window.locator('[data-testid="context-meter"]')
    await meter.waitFor({ state: 'visible', timeout: 15_000 })
    expect(await meter.count()).toBe(1)

    // 悬停说明必须能说明"这是上下文用量"和"数据从哪来"
    const title = await meter.getAttribute('title')
    expect(title, '仪表必须有悬停说明').toBeTruthy()
    expect(title).toContain('上下文已用')
    expect(title).toContain('数据来源')
    // 数据来源只允许这两种说法，不能含糊（拿估算冒充精确是明确禁止的）
    expect(title).toMatch(/模型真实回传|字符估算/)
  })

  test('跑一轮对话后，仪表数值随 usage 变化', async ({ window }) => {
    const mock = await startMock()
    try {
      const providerId = await addProviderAndReload(window, {
        name: 'Mock (context meter e2e)',
        baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`,
        models: [{ id: 'mock-model', name: 'mock-model', capabilities: ['chat'] }],
      })

      await window.click('nav.sidenav a.nav-icon[href$="#/chat"]').catch(() => {})
      await window.waitForTimeout(800)
      await createConversationViaUi(window)

      const convId = await window.evaluate(async () => {
        const l = await (window as any).electronAPI.chat.conversations()
        return (l?.data || [])[0]?.id ?? null
      })
      expect(convId, '拿不到会话').toBeTruthy()

      const meter = window.locator('[data-testid="context-meter"]')

      // 发一条消息，等助手真的回了（复用 mock 的 MOCK_LLM_OK 标记）
      await window.evaluate(async ({ id, providerId }: { id: string; providerId: string }) => {
        await (window as any).electronAPI.chat.sendMessage(id, '你好，随便说点什么', providerId, 'mock-model')
      }, { id: convId!, providerId })

      await window.waitForFunction(() => {
        const bubbles = document.querySelectorAll('.message.assistant')
        for (const b of Array.from(bubbles)) {
          if ((b.textContent ?? '').includes('MOCK_LLM_OK')) return true
        }
        return false
      }, { timeout: 30_000 })

      // 回复到了之后，仪表说明里应出现累计 token（> 0）
      await window.waitForFunction(() => {
        const el = document.querySelector('[data-testid="context-meter"]')
        const t = el?.getAttribute('title') ?? ''
        // 形如「上下文已用：123 / 128k tokens（1%）」
        const m = /上下文已用：([\d.]+)(k?)\s*\/\s*/.exec(t)
        if (!m) return false
        const n = parseFloat(m[1]) * (m[2] === 'k' ? 1000 : 1)
        return n > 0
      }, { timeout: 15_000 })

      const finalTitle = await meter.getAttribute('title')
      expect(finalTitle).toMatch(/上下文已用：[\d.]/)
      // 真实 usage 到达后，来源应升级为 exact（mock 回传了 usage）
      expect(finalTitle).toContain('模型真实回传')
    } finally {
      mock.kill()
    }
  })
})
