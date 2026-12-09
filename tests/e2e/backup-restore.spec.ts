import { test, expect, shouldRunElectronE2E } from './helpers/electron-app'
import * as fs from 'node:fs'
import * as path from 'node:path'
import JSZip from 'jszip'

/**
 * 本地备份闭环（无服务器）
 *
 * BE1: 真实 Electron 下 create → list → restore 走 IPC 全链路，
 *      验证 zip 真落盘、清单可读、恢复产出保护性备份。
 * 用 IPC 注入而非表单填写，避免 UI flaky；UI tab 由 i18n/组件层覆盖。
 */
test.describe('本地备份导出导入', () => {
  test.skip(!shouldRunElectronE2E, 'requires E2E_ELECTRON=1')

  test('BE1: create → list → restore 全链路', async ({ window }) => {
    await window.waitForSelector('#app', { timeout: 10_000 })
    await window.waitForTimeout(600)

    const created = await window.evaluate(async () => {
      const api = (window as any).electronAPI
      const r = await api.backup.create({ includeApiKeys: false })
      return {
        success: r?.success,
        error: r?.error,
        filePath: r?.data?.filePath,
        size: r?.data?.size,
        apiKeysIncluded: r?.data?.manifest?.apiKeysIncluded,
      }
    })
    expect(created.success, created.error || '').toBe(true)
    expect(created.filePath).toMatch(/nw-backup-.*\.zip$/)
    expect(created.size).toBeGreaterThan(0)
    expect(created.apiKeysIncluded).toBe(false)

    const listed = await window.evaluate(async () => {
      const r = await (window as any).electronAPI.backup.list()
      return { success: r?.success, data: r?.data }
    })
    expect(listed.success).toBe(true)
    expect(Array.isArray(listed.data)).toBe(true)
    expect((listed.data as unknown[]).length).toBeGreaterThan(0)

    const restored = await window.evaluate(async (filePath: string) => {
      const r = await (window as any).electronAPI.backup.restore(filePath)
      return {
        success: r?.success,
        error: r?.error,
        restored: r?.data?.restored,
        safety: r?.data?.safetyBackupPath,
      }
    }, created.filePath as string)
    expect(restored.success, restored.error || '').toBe(true)
    expect(restored.restored).toContain('config')
    expect(restored.safety).toBeTruthy()

    const after = await window.evaluate(async () => {
      const r = await (window as any).electronAPI.backup.list()
      return r?.data?.length ?? 0
    })
    expect(after).toBeGreaterThanOrEqual(2)
  })

  test('BE2: v1 旧备份通过真实 IPC 恢复并迁移到当前 schema', async ({ window, freshUserData }) => {
    await window.waitForSelector('#app', { timeout: 10_000 })
    await window.waitForTimeout(600)

    const zip = new JSZip()
    zip.file('manifest.json', JSON.stringify({
      format: 'nw-local-backup',
      version: 1,
      createdAt: Date.now(),
      appVersion: '4.4.0',
      includes: ['config'],
      apiKeysIncluded: false,
      skillCount: 0,
    }))
    zip.file('config.json', JSON.stringify({
      app: { theme: 'light' },
      legacyContract: { marker: 'restored-from-v1' },
    }))
    const backupPath = path.join(freshUserData, 'legacy-v1-e2e.zip')
    fs.writeFileSync(backupPath, await zip.generateAsync({ type: 'nodebuffer' }))

    const result = await window.evaluate(async (filePath: string) => {
      const api = (window as any).electronAPI
      const restore = await api.backup.restore(filePath)
      const marker = await api.config.get('legacyContract.marker')
      return {
        success: restore?.success,
        error: restore?.error,
        version: restore?.data?.manifest?.version,
        marker: marker?.data,
      }
    }, backupPath)

    expect(result.success, result.error || '').toBe(true)
    expect(result.version).toBe(1)
    expect(result.marker).toBe('restored-from-v1')

    const persisted = JSON.parse(fs.readFileSync(path.join(freshUserData, 'config.json'), 'utf-8'))
    expect(persisted.schemaVersion).toBe(2)
  })
})
