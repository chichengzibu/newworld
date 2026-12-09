import {
  test,
  expect,
  shouldRunElectronE2E,
  addProviderAndReload,
  gotoRoute,
  selectProviderAndModel,
} from './helpers/electron-app'

/**
 * T+90: 真链路 send/receive 全链路验证
 *
 * 真实场景:用户配好 Ollama → 进 Chat → 发消息 → 收到真实模型回复
 *
 * 测试步骤:
 * R1: 通过 IPC 注入 Ollama provider + qwen3.5:9b 模型
 * R2: 启用 provider + 设为默认
 * R3: 进 Chat → 选模型 → 发"1+1=?"消息
 * R4: 等待 assistant message bubble 出现 + 包含数字 "2"
 * R5: 流式增量更新(发第二条消息,验证能继续发)
 *
 * 失败语义:
 * - R1 失败:IPC 序列化 / ConfigStore bug
 * - R2 失败:default model 设置 / 持久化 bug
 * - R3 失败:模型选择器 bug / UI 路由 bug
 * - R4 失败(超时):streaming bug / 模型太慢 / LlmClient bug
 * - R4 失败(空内容):thinking mode 没 fallback / content 解析 bug
 * - R5 失败:状态恢复 bug(发完一条后无法继续)
 */

test.describe('T+90 Chat 真链路 send/receive', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1')
  // Ollama 必须在 localhost:11434 跑(用 qwen3.5:9b — 速度冠军)
  test.skip(!process.env.OLLAMA_URL, 'set OLLAMA_URL=http://localhost:11434 to run')

  async function seedOllama(window: any): Promise<void> {
    await addProviderAndReload(window, {
      name: 'Ollama Local (T+90)',
      type: 'ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
      timeout: 60_000,
      models: [{ id: 'qwen3.5:9b', name: 'qwen3.5:9b', capabilities: ['chat'] }],
    })
  }

  async function openNewChat(window: any): Promise<void> {
    await gotoRoute(window, '/chat')
    const newChat = window.locator('button.new-chat-btn, .empty-new-chat').first()
    if (await newChat.count() > 0) {
      await newChat.click()
      await window.waitForTimeout(800)
    }
    await expect(window.locator('.input-area textarea').first()).toBeVisible({ timeout: 15_000 })
  }

  async function sendAndWaitForFinalAssistant(
    window: any,
    prompt: string,
    expectedFinalCount = 1,
  ): Promise<void> {
    const textarea = window.locator('.input-area textarea').first()
    await textarea.fill(prompt)
    await textarea.press('Enter')
    await window.waitForFunction((expected: number) => {
      const messages = document.querySelectorAll('.message.assistant:not(.streaming)')
      const complete = Array.from(messages).filter((message) => {
        const body = message.querySelector('.message-text:not(.loading)')
        return (body?.textContent ?? '').trim().length > 0
      })
      return complete.length >= expected
    }, expectedFinalCount, { timeout: 180_000 })
    await expect(window.locator('.message.assistant.streaming')).toHaveCount(0, { timeout: 180_000 })
  }

  test('R1: 通过 IPC 注入 Ollama provider (清旧 + 注入新)', async ({ electronApp, window }) => {
    // 调用 preload 暴露的 IPC API(在 renderer 进程)
    // 1) 清理同名旧 provider,避免测试运行间重复
    // 2) 注入新 provider
    const result = await window.evaluate(async () => {
      const api = (window as any).electronAPI || (window as any).newworld
      if (!api?.models?.add) return { ok: false, error: 'no models.add API', full: null }

      // 清旧:列出所有 provider,删掉 "Ollama Local (T+90)" 同名
      const listRes = await api.models.list()
      if (listRes?.success && listRes.data) {
        for (const p of listRes.data) {
          if (p.name === 'Ollama Local (T+90)') {
            await api.models.delete(p.id)
          }
        }
      }

      const r = await api.models.add({
        name: 'Ollama Local (T+90)',
        type: 'openai',
        baseUrl: 'http://127.0.0.1:11434/v1',
        apiKey: 'no-key',
        enabled: true,
        timeout: 60_000,
        models: [
          { id: 'qwen3.5:9b', name: 'qwen3.5:9b', capabilities: ['chat'] }
        ]
      })
      return { ok: r?.success, error: r?.error, full: JSON.stringify(r) }
    })
    if (!result.ok) {
      console.log('R1 IPC failed:', result.error, '|', result.full)
    }
    expect(result.ok).toBe(true)
    expect(result.error).toBeFalsy()
  })

  test('R2: 进 Chat → 选模型 → 发消息 → 收到回复', async ({ window }) => {
    await seedOllama(window)
    await openNewChat(window)
    await selectProviderAndModel(window, 'Ollama Local (T+90)', 'qwen3.5:9b')
    await sendAndWaitForFinalAssistant(window, '1+1=? 只需回答数字')

    const body = await window.locator('.message.assistant:not(.streaming) .message-text:not(.loading)').last().innerText()
    expect(body).toContain('2')
    await expect(window.locator('.el-message--error')).toHaveCount(0)
  }, 240_000)

  test('R3: 发送第二条消息 → 仍能继续对话', async ({ window }) => {
    await seedOllama(window)
    await openNewChat(window)
    await selectProviderAndModel(window, 'Ollama Local (T+90)', 'qwen3.5:9b')

    await sendAndWaitForFinalAssistant(window, '你好,你是谁?')
    await sendAndWaitForFinalAssistant(window, '2+2=?', 2)

    await expect(window.locator('.message.assistant:not(.streaming)')).toHaveCount(2, {
      timeout: 180_000,
    })
  }, 300_000)
})
