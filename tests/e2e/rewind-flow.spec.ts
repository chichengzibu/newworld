import { test, expect, shouldRunElectronE2E, gotoRoute, createConversationViaUi, addProviderAndReload } from './helpers/electron-app'
import { spawnMockLlm } from './helpers/mock-llm-spawn'
import { mkdirSync } from 'node:fs'

/**
 * inc-430 会话回退/分叉 · 用户走查 —— 收口 a0392b0 入账的「回退 e2e 未做」残余。
 *
 * 走真实链路而非造状态:mock LLM 的 __TOOL_CALL__ 模式让 agent 真的执行一轮
 * Glob 工具调用(检查点事件流由真实 run 产生,锚点由 ChatManager 从会话真源
 * 回填),第二轮纯文本 run 制造锚点之后的消息(折叠素材)。随后按用户路径逐项
 * 走:链条带 → 确认回退 → 分隔线幽灵折叠 → 展开查看 → 撤销 → 命令面板
 * → 检查点历史 → 历史行回退 → toast 从此分叉 → 侧栏血缘 → 设置分区。
 *
 * 每一步都是真实断言(选择器 + 文案 + 状态),截图只是走查的副产物:
 * e2e-screenshots/inc430-rewind/*.png(gitignored,供人工目视评估)。
 *
 * 运行:E2E_ELECTRON=1 npx playwright test tests/e2e/rewind-flow.spec.ts
 * 前置:npm run build(dist-electron 产物)
 */

const DIR = 'e2e-screenshots/inc430-rewind'
const MOCK_PORT = 9987

test.describe('inc-430 会话回退/分叉走查', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1')

  test('检查点链条带 → 确认回退 → 幽灵折叠 → 撤销 → 历史 → 分叉血缘 → 设置节', async ({ window }) => {
    test.setTimeout(240_000)
    mkdirSync(DIR, { recursive: true })
    const mock = await spawnMockLlm(MOCK_PORT)

    try {
      const providerId = await addProviderAndReload(window, {
        name: 'Mock (inc-430 回退走查)',
        baseUrl: `http://127.0.0.1:${MOCK_PORT}/v1`,
        models: [{ id: 'mock-model', name: 'mock-model', capabilities: ['chat'] }],
      })
      expect(providerId, '注入 provider 失败').toBeTruthy()

      await gotoRoute(window, '/chat')
      await createConversationViaUi(window)
      const convId = await window.evaluate(async () => {
        const api = (window as any).electronAPI
        const l = await api.chat.conversations()
        return (l?.data || [])[0]?.id ?? null
      })
      expect(convId, '拿不到会话').toBeTruthy()

      // ── 轮 1:带工具调用的真实 run —— 检查点事件流由它产生 ──
      await window.evaluate(async ({ id, providerId }: { id: string; providerId: string }) => {
        const api = (window as any).electronAPI
        await api.chat.sendMessage(id, '找出仓库里的所有 markdown 文件 __TOOL_CALL__', providerId, 'mock-model')
      }, { id: convId!, providerId })
      await window.waitForFunction(() => {
        for (const b of Array.from(document.querySelectorAll('.message.assistant'))) {
          if ((b.textContent ?? '').includes('MOCK_LLM_OK')) return true
        }
        return false
      }, { timeout: 45_000 })

      // 链条带:store 在 assistant 终态落盘时 fetchCheckpoints,锚点回填后挂到助手消息
      await window.waitForSelector('.ckpt-strip .ckpt-node', { timeout: 15_000 })

      // ── 轮 2:纯文本 run —— 制造锚点之后的消息(回退折叠的素材)──
      await window.evaluate(async ({ id, providerId }: { id: string; providerId: string }) => {
        const api = (window as any).electronAPI
        await api.chat.sendMessage(id, '你刚刚帮我做了什么？', providerId, 'mock-model')
      }, { id: convId!, providerId })
      await window.waitForFunction(() => {
        const bubbles = Array.from(document.querySelectorAll('.message.assistant'))
        return bubbles.length >= 2 && bubbles.every((b) => (b.textContent ?? '').includes('MOCK_LLM_OK'))
      }, { timeout: 45_000 })

      // 截图 01:助手消息上的检查点链条带(轮 1 多个安全点 + 轮 2 收口)
      await window.screenshot({ path: `${DIR}/01-chain-strip.png` })

      // ── 回退:首条链条带最后一个安全点 → hover → 「回退到此步」──
      const firstStrip = window.locator('.ckpt-strip').first()
      const lastNode = firstStrip.locator('.ckpt-node').last()
      await lastNode.hover()
      await lastNode.locator('.ckpt-act').first().click()

      // 确认对话框(缺省 rewindConfirm=true):折叠预览 + 保留计数 + 副作用不回滚的如实声明
      await window.waitForSelector('.rw-confirm', { timeout: 10_000 })
      await expect(window.locator('.rw-confirm-body')).toContainText('将被折叠')
      await expect(window.locator('.rw-confirm-body')).toContainText('不会自动撤销')
      await window.screenshot({ path: `${DIR}/02-rewind-confirm.png` })

      // 确认 → 分隔线 + 轮 2 消息折叠收拢 + 撤销 toast(10s 窗)
      await window.locator('.el-dialog:has(.rw-confirm) .el-dialog__footer button', { hasText: '确认' }).click()
      await window.waitForSelector('.rewind-divider', { timeout: 10_000 })
      await expect(window.locator('.rewind-divider-text')).toContainText('已回退到')
      await expect(window.locator('.rewind-divider-text')).toContainText('折叠 2 条消息')
      await expect(window.locator('.rw-toast')).toBeVisible()
      await window.screenshot({ path: `${DIR}/03-rewound-collapsed.png` })

      // 展开查看 → 幽灵内联(半透明 + 「已回退」标记)
      await window.locator('.rewind-divider-toggle').click()
      await window.waitForSelector('.message.ghost .ghost-tag', { timeout: 5_000 })
      await expect(window.locator('.ghost-tag').first()).toHaveText('已回退')
      await window.screenshot({ path: `${DIR}/04-ghost-expanded.png` })

      // 撤销(撤销窗内)→ 消息恢复、分隔线与 toast 消失
      await window.locator('.rw-toast-acts button', { hasText: '撤销' }).click()
      await window.waitForSelector('.rewind-divider', { state: 'detached', timeout: 5_000 })
      await window.waitForFunction(() => {
        for (const b of Array.from(document.querySelectorAll('.message.user'))) {
          if ((b.textContent ?? '').includes('你刚刚帮我做了什么')) return true
        }
        return false
      }, { timeout: 5_000 })
      await window.screenshot({ path: `${DIR}/05-after-undo.png` })

      // ── 命令面板:回退命令组(仅搜索命中时出现)──
      await window.evaluate(() => window.dispatchEvent(new CustomEvent('cmd:open-palette')))
      await window.waitForSelector('.palette-input', { timeout: 5_000 })
      await window.locator('.palette-input').fill('回退')
      await window.waitForSelector('.palette-item', { timeout: 5_000 })
      await expect(window.locator('.palette-item', { hasText: '回退到上一个检查点' })).toBeVisible()
      await expect(window.locator('.palette-item', { hasText: '检查点历史' })).toBeVisible()
      await window.screenshot({ path: `${DIR}/06-palette-rewind.png` })

      // ── 检查点历史对话框(经面板条目进入,顺带验证 goChat 路由守卫路径)──
      await window.locator('.palette-item', { hasText: '检查点历史' }).click()
      await window.waitForSelector('.rw-history-list .rw-history-row', { timeout: 10_000 })
      await window.screenshot({ path: `${DIR}/07-history-dialog.png` })

      // ── 历史行回退(首行 = 轮 1 最早安全点,锚点为轮 1 助手消息)→ 确认 → toast ──
      await window.locator('.rw-history-row').first().locator('button', { hasText: '回退到此' }).click()
      await window.waitForSelector('.rw-confirm', { timeout: 10_000 })
      await window.locator('.el-dialog:has(.rw-confirm) .el-dialog__footer button', { hasText: '确认' }).click()
      await window.waitForSelector('.rewind-divider', { timeout: 10_000 })
      await expect(window.locator('.rw-toast')).toBeVisible()

      // ── toast「从此分叉」→ 新会话(复制锚点含之前的消息)自动选中 ──
      await window.locator('.rw-toast-acts button', { hasText: '从此分叉' }).click()
      await expect(window.locator('.conversation-fork-hint')).toBeVisible({ timeout: 15_000 })
      await expect(window.locator('.conversation-fork-hint').first()).toContainText('来自')
      // 分叉出的会话:标题带「· 分叉」,消息只到锚点(轮 2 不在),且无检查点链条带
      await expect(window.locator('.conversation-item', { hasText: '分叉' }).first()).toBeVisible()
      await window.waitForFunction(() => {
        return document.querySelectorAll('.message.user').length === 1
      }, { timeout: 10_000 })
      await window.screenshot({ path: `${DIR}/08-forked-lineage.png` })

      // ── 设置:基础设置「回退与分叉」分区(默认 tab 即 basic)──
      await gotoRoute(window, '/settings')
      await window.locator('#settings-sec-rewind').scrollIntoViewIfNeeded()
      await expect(window.locator('#settings-sec-rewind')).toBeVisible()
      await expect(window.locator('#settings-row-rewind-undo-seconds')).toBeVisible()
      await expect(window.locator('#settings-row-rewind-confirm .toggle')).toHaveAttribute('aria-pressed', 'true')
      await window.screenshot({ path: `${DIR}/09-settings-rewind.png` })
    } finally {
      mock.kill()
    }
  })
})
