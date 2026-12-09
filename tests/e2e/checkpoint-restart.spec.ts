import { test, expect, shouldRunElectronE2E } from './helpers/electron-app'
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const repoRoot = path.resolve(__dirname, '..', '..')
const mainEntry = path.join(repoRoot, 'dist-electron', 'main.js')
const mockPort = 9986
const mockBaseUrl = `http://127.0.0.1:${mockPort}/v1`

async function launch(userDataDir: string): Promise<{ app: ElectronApplication; window: Page }> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key, value]) => key !== 'ELECTRON_RUN_AS_NODE' && value !== undefined),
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

async function waitForMock(): Promise<void> {
  for (let i = 0; i < 40; i++) {
    try {
      const response = await fetch(`http://127.0.0.1:${mockPort}/health`)
      if (response.ok) return
    } catch {
      // server is still starting
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error('mock LLM server did not start')
}

test.describe('run checkpoint across a real process restart', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1')

  test('an interrupted run survives a forced restart and can be resumed', async () => {
    test.setTimeout(120_000)
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newworld-checkpoint-restart-'))
    const mock = spawn(
      process.execPath,
      [path.join(repoRoot, 'scripts', 'mock-llm-server.mjs'), String(mockPort)],
      { cwd: repoRoot, stdio: 'ignore' },
    )

    let app: ElectronApplication | null = null
    let restarted: ElectronApplication | null = null
    try {
      await waitForMock()
      const first = await launch(userDataDir)
      app = first.app

      const created = await first.window.evaluate(async ({ baseUrl }) => {
        const api = (window as any).electronAPI
        const provider = await api.models.add({
          name: 'Checkpoint Restart Mock',
          type: 'openai',
          baseUrl,
          apiKey: 'no-key',
          enabled: true,
          timeout: 15_000,
          models: [{ id: 'mock-model', name: 'mock-model', capabilities: ['chat'] }],
        })
        const conversation = await api.chat.createConversation({
          title: 'checkpoint-restart',
          providerId: provider?.data?.id,
          modelId: 'mock-model',
          messages: [
            { id: 'u1', role: 'user', content: 'inspect workspace', timestamp: Date.now(), status: 'sent' },
            { id: 'a1', role: 'assistant', content: '', timestamp: Date.now(), status: 'error', error: 'simulated crash' },
          ],
        })
        return {
          providerId: provider?.data?.id as string,
          conversationId: conversation?.data?.id as string,
        }
      }, { baseUrl: mockBaseUrl })

      expect(created.providerId).toBeTruthy()
      expect(created.conversationId).toBeTruthy()

      const checkpointDir = path.join(userDataDir, 'run-checkpoints')
      fs.mkdirSync(checkpointDir, { recursive: true })
      fs.writeFileSync(
        path.join(checkpointDir, 'events.jsonl'),
        [
          {
            type: 'run.snapshot',
            runId: 'run-restart-proof',
            conversationId: created.conversationId,
            status: 'interrupted',
            iteration: 1,
            messages: [
              { role: 'system', content: 'restart test' },
              { role: 'user', content: 'inspect workspace' },
              {
                role: 'assistant',
                content: '',
                toolCalls: [{
                  id: 'call-restart',
                  function: { name: 'Read', arguments: '{"file_path":"README.md"}' },
                }],
              },
              { role: 'tool', content: 'README content', toolCallId: 'call-restart' },
            ],
            toolState: [{ name: 'Read', ok: true, durationMs: 5 }],
            ts: Date.now(),
          },
          {
            type: 'run.status',
            runId: 'run-restart-proof',
            conversationId: created.conversationId,
            status: 'interrupted',
            reason: 'forced-process-kill',
            ts: Date.now(),
          },
        ].map((event) => JSON.stringify(event)).join('\n') + '\n',
        'utf8',
      )

      first.app.process()?.kill()
      await new Promise((resolve) => setTimeout(resolve, 1000))
      await first.app.close().catch(() => {})
      app = null

      const second = await launch(userDataDir)
      restarted = second.app
      await second.window.evaluate(() => { window.location.hash = '/chat' })
      await second.window.waitForURL(/#\/chat/, { timeout: 10_000 })
      await second.window.locator(`.conversation-item:has-text("checkpoint-restart")`).first().click()
      await expect(second.window.locator('.checkpoint-recovery-banner')).toBeVisible({ timeout: 15_000 })
      await expect(second.window.locator('.floating-cmd-btn.floating-cmd-btn--recovery')).toHaveCount(1)

      const resumed = await second.window.evaluate(async (conversationId: string) => {
        const api = (window as any).electronAPI
        return api.chat.continueGeneration(conversationId)
      }, created.conversationId)
      expect(resumed?.success).toBe(true)
      await second.window.waitForFunction(() => {
        return Array.from(document.querySelectorAll('.message.assistant'))
          .some((node) => (node.textContent ?? '').includes('MOCK_LLM_OK'))
      }, { timeout: 30_000 })

      const runs = await second.window.evaluate(async (conversationId: string) => {
        const api = (window as any).electronAPI
        const result = await api.chat.listRecoverableRuns(conversationId)
        return result?.data ?? []
      }, created.conversationId)
      expect(runs).toEqual([])
    } finally {
      if (app) await app.close().catch(() => {})
      if (restarted) await restarted.close().catch(() => {})
      mock.kill()
      fs.rmSync(userDataDir, { recursive: true, force: true })
    }
  })

  test('an uncertain side effect requires acknowledgement and cannot be replayed', async () => {
    test.setTimeout(120_000)
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'newworld-checkpoint-uncertain-'))
    let app: ElectronApplication | null = null
    let restarted: ElectronApplication | null = null

    try {
      const first = await launch(userDataDir)
      app = first.app
      const conversationId = await first.window.evaluate(async () => {
        const api = (window as any).electronAPI
        const conversation = await api.chat.createConversation({
          title: 'checkpoint-uncertain',
          messages: [
            { id: 'u1', role: 'user', content: 'write the file', timestamp: Date.now(), status: 'sent' },
            { id: 'a1', role: 'assistant', content: '', timestamp: Date.now(), status: 'error', error: 'simulated crash' },
          ],
        })
        return conversation?.data?.id as string
      })
      expect(conversationId).toBeTruthy()

      const checkpointDir = path.join(userDataDir, 'run-checkpoints')
      fs.mkdirSync(checkpointDir, { recursive: true })
      fs.writeFileSync(
        path.join(checkpointDir, 'events.jsonl'),
        [{
          type: 'run.snapshot',
          runId: 'run-uncertain-side-effect',
          conversationId,
          status: 'interrupted',
          iteration: 1,
          messages: [
            { role: 'system', content: 'restart test' },
            { role: 'user', content: 'write the file' },
          ],
          toolState: [],
          pendingToolGroup: {
            iteration: 1,
            assistant: {
              role: 'assistant',
              content: 'writing',
              toolCalls: [{
                id: 'call-uncertain',
                function: { name: 'Edit', arguments: '{"file_path":"a.txt"}' },
              }],
            },
            calls: [{
              id: 'call-uncertain',
              name: 'Edit',
              arguments: '{"file_path":"a.txt"}',
              sideEffect: true,
              phase: 'started',
            }],
          },
          ts: Date.now(),
        }, {
          type: 'run.status',
          runId: 'run-uncertain-side-effect',
          conversationId,
          status: 'interrupted',
          reason: 'forced-process-kill',
          ts: Date.now(),
        }].map((event) => JSON.stringify(event)).join('\n') + '\n',
        'utf8',
      )

      first.app.process()?.kill()
      await new Promise((resolve) => setTimeout(resolve, 1000))
      await first.app.close().catch(() => {})
      app = null

      const second = await launch(userDataDir)
      restarted = second.app
      await second.window.evaluate(() => { window.location.hash = '/chat' })
      await second.window.waitForURL(/#\/chat/, { timeout: 10_000 })
      await second.window.locator('.conversation-item:has-text("checkpoint-uncertain")').first().click()

      const banner = second.window.locator('.checkpoint-recovery-banner')
      await expect(banner).toBeVisible({ timeout: 15_000 })
      await expect(second.window.locator('.floating-cmd-btn.floating-cmd-btn--recovery')).toHaveCount(1)
      await expect(banner).toContainText('工具执行结果待核对')
      await expect(banner).toContainText('系统不会自动重放')
      await expect(banner.getByRole('button', { name: '恢复执行' })).toHaveCount(0)
      await banner.getByRole('button', { name: '我已核对，放弃恢复' }).click()

      const messageBox = second.window.locator('.el-message-box')
      await expect(messageBox).toBeVisible()
      await messageBox.getByRole('button', { name: '我已核对，放弃恢复' }).click()
      await expect(banner).toHaveCount(0, { timeout: 10_000 })

      const runs = await second.window.evaluate(async (id: string) => {
        const api = (window as any).electronAPI
        const result = await api.chat.listRecoverableRuns(id)
        return result?.data ?? []
      }, conversationId)
      expect(runs).toEqual([])
    } finally {
      if (app) await app.close().catch(() => {})
      if (restarted) await restarted.close().catch(() => {})
      fs.rmSync(userDataDir, { recursive: true, force: true })
    }
  })
})
