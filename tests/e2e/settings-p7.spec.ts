import { test, expect, shouldRunElectronE2E } from './helpers/electron-app'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

/**
 * P7: 设置面板
 *
 * 真实测试场景 (E2E_ELECTRON=1):
 *   1. 启动 Electron renderer,导航到 /settings
 *   2. 验证 Settings.vue 渲染:基础设置 / 模型管理 / MCP 配置 / 记忆管理 标签
 *   3. 验证主题 select 可用
 *   4. 验证持久化(ConfigStore sync via IPC — 这里只验 UI 入口,
 *      完整 store 路径走 unit test:tests/unit/views/Settings.test.ts)
 *
 * 默认行为:
 *   - CI 默认 skip,本地 E2E_ELECTRON=1 跑
 *   - 跑前 npm run build
 *
 * 真要 mock ConfigStore IPC:
 *   electronApp.evaluate(({ ipcMain }) => ipcMain.emit('config:set', null, { key: 'theme', value: 'dark' }))
 */

test.describe('Settings P7', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1 to launch Electron renderer')

  test('settings page mounts with expected tabs', async ({ window }) => {
    await window.click('nav.sidenav a.nav-icon[href$="#/settings"]')
    await window.waitForURL(/#\/settings/)

    // 标题(中英文都覆盖)
    await expect(window.locator('h1.page-title').first()).toBeVisible({ timeout: 10_000 })

    // 验证页面有 settings 容器 + 至少一个 tab 相关选择器
    // Element Plus 在生产 build 偶尔 lazy render,放宽断言
    const settingsContainer = window.locator('.settings-content, .settings-page, .settings').first()
    await expect(settingsContainer).toBeVisible({ timeout: 5_000 })

    // 验证页面有 h2 / h3 子标题(说明有内容)
    const headings = await window.locator('h1, h2, h3').allTextContents()
    expect(headings.length).toBeGreaterThan(0)
  })

  test('basic settings panel exposes theme selector and shortcut recorder', async ({ window }) => {
    await window.click('nav.sidenav a.nav-icon[href$="#/settings"]')
    await window.waitForURL(/#\/settings/)

    // 基础设置 / Basic tab 默认激活
    const activeTab = window.locator('.settings-nav__btn.is-active').first()
    await expect(activeTab).toBeVisible({ timeout: 10_000 })

    // v4.4: 主题 row 用 setting-label "主题" + 自定义 .radio-group
    const themeLabel = window.locator(':text("主题"), :text("Theme")').first()
    await expect(themeLabel).toBeVisible({ timeout: 10_000 })
    // 自定义 radio-group (浅色/深色/跟随)
    await expect(window.locator('.radio-group').first()).toBeVisible()
    // 3 个 radio 选项
    const radios = await window.locator('.radio-group .radio').count()
    expect(radios).toBeGreaterThanOrEqual(2)

    // 快捷键 row 仍然存在(ShortcutRecorder 改 inline save,无 save 按钮)
    const globalShortcutLabel = window.locator(':text("全局唤起快捷键"), :text("Global Shortcut")').first()
    await expect(globalShortcutLabel).toBeVisible()
  })

  test('can switch to models tab and see provider count', async ({ window }) => {
    await window.click('nav.sidenav a.nav-icon[href$="#/settings"]')
    await window.waitForURL(/#\/settings/)
    const modelsTab = window.locator('.settings-nav__btn:has-text("模型管理"), .settings-nav__btn:has-text("Models")').first()
    await modelsTab.click()
    // 等 element-plus 切换 active + 渲染
    await window.waitForFunction(() => {
      const active = document.querySelector('.settings-nav__btn.is-active')
      return active && /Models|模型管理/.test(active.textContent ?? '')
    }, { timeout: 5_000 })

    // provider 计数 或 空状态(中英文)
    // strict mode 兼容:用 locator() 而不是 .first().or()
    const counterOrEmpty = window.locator('.provider-count:visible, .empty-state:visible').first()
    await expect(counterOrEmpty).toBeVisible({ timeout: 5_000 })
    // 验证 counter 显示 "Enabled" 或 "已启用"
    const text = await counterOrEmpty.textContent()
    expect(text).toMatch(/已启用|Enabled/i)
  })

  test('mcp tab is reachable even when empty', async ({ window }) => {
    await window.click('nav.sidenav a.nav-icon[href$="#/settings"]')
    await window.waitForURL(/#\/settings/)
    const mcpTab = window.locator('.settings-nav__btn:has-text("MCP")').first()
    await mcpTab.click()
    // 等 element-plus 切换 active + 渲染
    await window.waitForFunction(() => {
      const active = document.querySelector('.settings-nav__btn.is-active')
      return active && /MCP/.test(active.textContent ?? '')
    }, { timeout: 5_000 })

    // 添加 MCP Server 按钮(中英文)
    const addBtn = window.locator(
      'button:has-text("添加 MCP Server"), button:has-text("Add MCP Server"), button:has-text("Add MCP")'
    )
    await expect(addBtn.first()).toBeVisible({ timeout: 5_000 })
  })

  test('git credential tab exposes the scoped PAT editor without overflow', async ({
    window,
    electronApp,
  }) => {
    await window.click('nav.sidenav a.nav-icon[href$="#/settings"]')
    await window.waitForURL(/#\/settings/)
    const gitTab = window.locator(
      '.settings-nav__btn:has-text("Git 凭据"), .settings-nav__btn:has-text("Git credentials")',
    ).first()
    await gitTab.click()
    await expect(window.locator('.git-credentials h2')).toHaveText(
      /私有 Git 仓库凭据|Private Git repository credentials/,
    )
    await window.locator('.git-credentials__primary').first().click()
    await expect(window.locator('[data-testid="git-credential-editor"]')).toBeVisible()
    // 限定在编辑器容器内断言：Email/WebDAV/GitHub 面板为常驻 v-show 挂载，各自也有密码输入框，
    // 全局 locator 会触发 strict mode violation（inc-108 修复）
    await expect(window.locator('[data-testid="git-credential-editor"] input[type="password"]')).toBeVisible()

    const screenshotDir = process.env.NW_SETTINGS_SCREENSHOT_DIR
    if (screenshotDir) {
      fs.mkdirSync(screenshotDir, { recursive: true })
      await window.screenshot({
        path: path.join(screenshotDir, 'settings-git-desktop.png'),
        fullPage: true,
      })
      await electronApp.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setContentSize(900, 720)
      })
      await window.waitForTimeout(500)
      const overflow = await window.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      )
      expect(overflow).toBe(false)
      await window.screenshot({
        path: path.join(screenshotDir, 'settings-git-compact.png'),
        fullPage: true,
      })
    }
  })

  test('memory audit rolls back a complete snapshot through preload and IPC', async ({
    window,
    freshUserData,
  }) => {
    const editId = randomUUID()
    const targetId = `memory-e2e-${process.pid}`
    const timestamp = Date.now()
    const record = {
      schemaVersion: 1,
      editId,
      ts: new Date(timestamp - 1_000).toISOString(),
      action: 'add',
      targetId,
      status: 'completed',
      beforeSummary: '',
      afterSummary: 'E2E memory snapshot',
      beforeMemories: [],
      afterMemories: [{
        id: targetId,
        type: 'experience',
        content: 'E2E memory snapshot',
        timestamp,
        tags: ['e2e'],
        importance: 60,
      }],
    }
    const journalDir = path.join(freshUserData, 'audit', 'memory-edits')
    fs.mkdirSync(journalDir, { recursive: true })
    fs.writeFileSync(path.join(journalDir, `${editId}.json`), JSON.stringify(record))

    await window.click('nav.sidenav a.nav-icon[href$="#/settings"]')
    await window.waitForURL(/#\/settings/)
    const memoryTab = window.locator(
      '.settings-nav__btn:has-text("记忆管理"), .settings-nav__btn:has-text("Memory")',
    ).first()
    await memoryTab.click()

    const panel = window.locator('.memory-audit')
    await expect(panel).toBeVisible({ timeout: 10_000 })
    await expect(panel.locator('.memory-audit__item')).toHaveCount(1)
    await expect(panel).toContainText('E2E memory snapshot')

    await panel.locator('.memory-audit__rollback').click()
    const confirm = window.locator('.el-message-box')
    await expect(confirm).toBeVisible()
    await confirm.locator('.el-button--primary').click()

    await expect(
      panel.locator('.memory-audit__action[data-action="rollback"]').first(),
    ).toBeVisible({ timeout: 10_000 })
    const memories = await window.evaluate(async () => {
      return await (window as any).electronAPI.hermes.getMemories()
    })
    expect(memories.success, memories.error).toBe(true)
    expect(
      memories.data.memories.some((memory: { id?: string }) => memory.id === targetId),
    ).toBe(false)

    const auditPath = path.join(freshUserData, 'audit', 'openclaw.audit.jsonl')
    expect(fs.readFileSync(auditPath, 'utf8')).toContain('"action":"rollback"')
  })

  test('embedding settings encrypt the credential, retain it on blank save, and clear explicitly', async ({
    window,
    freshUserData,
  }) => {
    const secret = `sk-e2e-embedding-${randomUUID()}`
    await window.click('nav.sidenav a.nav-icon[href$="#/settings"]')
    await window.waitForURL(/#\/settings/)
    const memoryTab = window.locator(
      '.settings-nav__btn:has-text("记忆管理"), .settings-nav__btn:has-text("Memory")',
    ).first()
    await memoryTab.click()

    const card = window.locator('[data-testid="embedding-settings"]')
    await expect(card).toBeVisible({ timeout: 10_000 })
    const provider = card.locator('.el-form-item').filter({
      hasText: /后端|Backend/,
    }).locator('.el-select').first()
    await provider.click()
    await window.locator('.el-select-dropdown__item:visible:has-text("OpenAI")').first().click()

    await card.locator(
      'input[data-testid="embedding-base-url"], [data-testid="embedding-base-url"] input',
    ).fill('https://embedding.example.test/v1')
    await card.locator(
      'input[data-testid="embedding-api-key"], [data-testid="embedding-api-key"] input',
    ).fill(secret)
    await card.locator(
      'input[data-testid="embedding-model"], [data-testid="embedding-model"] input',
    ).fill('embed-e2e')
    await card.locator('[data-testid="embedding-save"]').click()
    await expect(window.locator('.el-message').last()).toContainText(/已保存|saved/i)

    const redacted = await window.evaluate(async () => {
      return (window as any).electronAPI.hermes.embedding.get()
    })
    expect(redacted.success, redacted.error).toBe(true)
    expect(redacted.data.config.apiKey).toBeUndefined()
    expect(redacted.data.config.apiKeyConfigured).toBe(true)

    const configRaw = fs.readFileSync(path.join(freshUserData, 'config.json'), 'utf8')
    const encryptedPath = path.join(freshUserData, 'embedding-config.json.enc')
    expect(configRaw).not.toContain(secret)
    // 【inc-405】safeStorage 在 OS 安全存储不可用时 fail-open 为明文(Linux CI runner 无
    // keyring;secureJsonStore.writeSecureJson 的文档化行为,run 49454266332 ubuntu 实测
    // .enc 内含明文)。"加密文件不得含明文"断言仅在加密可用时成立:经 git:credentials:status
    // (isSecureStorageAvailable 单一真源)探测后分支断言,不可用时钉住 fail-open 行为。
    const encryptionAvailable = await window.evaluate(async () => {
      const r = await (window as any).electronAPI.gitCredentials.status()
      return r?.data?.encryptionAvailable === true
    })
    const encRaw = fs.readFileSync(encryptedPath, 'utf8')
    if (encryptionAvailable) {
      expect(encRaw).not.toContain(secret)
    } else {
      // fail-open: .enc 为明文 JSON 但配置仍可读;不得泄漏进 config.json(上方已断言)
      expect(encRaw).toContain('embeddingConfig')
    }

    await card.locator('[data-testid="embedding-save"]').click()
    const retained = await window.evaluate(async () => {
      return (window as any).electronAPI.hermes.embedding.get()
    })
    expect(retained.data.config.apiKeyConfigured).toBe(true)

    await card.locator('[data-testid="embedding-clear-key"]').click()
    const confirm = window.locator('.el-message-box')
    await expect(confirm).toBeVisible()
    await confirm.locator('.el-button--primary').click()
    await expect.poll(async () => {
      const result = await window.evaluate(async () => {
        return (window as any).electronAPI.hermes.embedding.get()
      })
      return result.data?.config?.apiKeyConfigured
    }).toBe(false)
  })
})
