/**
 * [inc-358] nova:audio:cli:history:export handler 单测 —— registerNovaIpc 登记 + 信封落盘。
 * TestHost 模式: 历史文件与导出目标落 TEST_USER_DATA(setup 每用例清目录);
 * 分离模式: 渲染端经 dialog.saveFile 选路径, handler 只负责写盘。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { ipcMain } from 'electron'
import { registerNovaIpc } from '../../electron/ipc/nova'
import { LogManager } from '../../electron/core/LogManager'
import { AudioCliDiagnosticHistory } from '../../electron/llm/AudioCliDiagnosticHistory'
import type { AudioCliDiagnostic } from '../../electron/llm/AudioCliDetection'
import { TEST_USER_DATA } from './test-host'

function makeDiagnostic(command: string | null): AudioCliDiagnostic {
  return {
    configured: command !== null,
    command,
    commandFound: false,
    commandPath: null,
    wavRequired: false,
    ffmpegFound: false,
    findings: [],
  }
}

const handleMock = ipcMain.handle as unknown as ReturnType<typeof vi.fn>

beforeEach(() => {
  handleMock.mockClear()
})

function invokeExportHandler(req: unknown): Promise<unknown> {
  registerNovaIpc({ log: LogManager.getInstance(), novaBoot: null })
  const call = handleMock.mock.calls.find((args) => args[0] === 'nova:audio:cli:history:export')
  if (!call) throw new Error('nova:audio:cli:history:export handler not registered')
  const handler = call[1] as (...args: unknown[]) => Promise<unknown>
  return handler({}, req)
}
describe('[inc-358] nova:audio:cli:history:export handler', () => {
  it('导出成功: 落盘自描述信封(exportedAt/entryCount/entries 含 source)', async () => {
    const history = new AudioCliDiagnosticHistory()
    history.append(makeDiagnostic('whisper-cli'), 'startup')
    const target = path.join(TEST_USER_DATA, 'export-evidence.json')
    const res = (await invokeExportHandler({ path: target })) as {
      success: boolean
      data?: { path: string; entryCount: number }
    }
    expect(res.success).toBe(true)
    expect(res.data?.path).toBe(target)
    expect(res.data?.entryCount).toBe(1)
    const written = JSON.parse(fs.readFileSync(target, 'utf8')) as {
      version?: number
      exportedAt: number
      entryCount: number
      entries: { source?: string; diagnostic: AudioCliDiagnostic }[]
    }
    expect(typeof written.exportedAt).toBe('number')
    expect(written.version).toBe(1)
    expect(written.entryCount).toBe(1)
    expect(written.entries[0].diagnostic.command).toBe('whisper-cli')
    expect(written.entries[0].source).toBe('startup')
  })

  it('无历史(文件缺失): 仍导出空信封(entryCount 0, 诚实不特判)', async () => {
    const target = path.join(TEST_USER_DATA, 'export-empty.json')
    const res = (await invokeExportHandler({ path: target })) as {
      success: boolean
      data?: { path: string; entryCount: number }
    }
    expect(res.success).toBe(true)
    expect(res.data?.entryCount).toBe(0)
    const written = JSON.parse(fs.readFileSync(target, 'utf8')) as {
      entryCount: number
      entries: unknown[]
    }
    expect(written.entryCount).toBe(0)
    expect(written.entries).toEqual([])
  })

  it('非法路径(空/空白/缺失): 返回错误信封, 不落盘', async () => {
    for (const req of [{}, { path: '   ' }, undefined]) {
      const res = (await invokeExportHandler(req)) as { success: boolean; error?: string }
      expect(res.success).toBe(false)
      expect(typeof res.error).toBe('string')
    }
  })

  it('写失败(目录目标): 错误信封不抛出', async () => {
    const dirTarget = path.join(TEST_USER_DATA, 'is-a-dir')
    fs.mkdirSync(dirTarget, { recursive: true })
    const res = (await invokeExportHandler({ path: dirTarget })) as {
      success: boolean
      error?: string
    }
    expect(res.success).toBe(false)
    expect(typeof res.error).toBe('string')
  })
})