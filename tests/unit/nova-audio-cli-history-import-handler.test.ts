/**
 * [inc-370] nova:audio:cli:history:import handler 单测 —— registerNovaIpc 登记 + 信封合并导入。
 * TestHost 模式: 历史文件与信封文件落 TEST_USER_DATA(setup 每用例清目录);
 * 分离模式: 渲染端经 dialog.openFile 选文件, handler 只负责合并。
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

function invokeImportHandler(req: unknown): Promise<unknown> {
  registerNovaIpc({ log: LogManager.getInstance(), novaBoot: null })
  const call = handleMock.mock.calls.find((args) => args[0] === 'nova:audio:cli:history:import')
  if (!call) throw new Error('nova:audio:cli:history:import handler not registered')
  const handler = call[1] as (...args: unknown[]) => Promise<unknown>
  return handler({}, req)
}

function writeEnvelope(name: string, envelope: unknown): string {
  const target = path.join(TEST_USER_DATA, name)
  fs.writeFileSync(target, JSON.stringify(envelope), 'utf8')
  return target
}

describe('[inc-370] nova:audio:cli:history:import handler', () => {
  it('v1 信封导入成功: 计数返回 + 历史文件合并', async () => {
    const target = writeEnvelope('import-v1.json', {
      version: 1,
      exportedAt: 1700000000000,
      entryCount: 2,
      entries: [
        { recordedAt: 1600000000000, diagnostic: makeDiagnostic('imported-a') },
        { recordedAt: 1700000000000, diagnostic: makeDiagnostic('imported-b') },
      ],
    })
    const res = (await invokeImportHandler({ path: target })) as {
      success: boolean
      data?: { imported: number; skipped: number }
      error?: string
    }
    expect(res.success).toBe(true)
    expect(res.data?.imported).toBe(2)
    expect(res.data?.skipped).toBe(0)
    const list = new AudioCliDiagnosticHistory().list()
    expect(list.length).toBe(2)
    expect(list.map((e) => e.diagnostic.command)).toEqual(['imported-a', 'imported-b'])
  })

  it('旧信封无 version 字段: 按 v1 接受(当前导出形状前向兼容)', async () => {
    const target = writeEnvelope('import-legacy.json', {
      exportedAt: 1700000000000,
      entryCount: 1,
      entries: [{ recordedAt: 1600000000000, diagnostic: makeDiagnostic('legacy-import') }],
    })
    const res = (await invokeImportHandler({ path: target })) as {
      success: boolean
      data?: { imported: number }
    }
    expect(res.success).toBe(true)
    expect(res.data?.imported).toBe(1)
  })

  it('未知 version: 错误信封不猜语义(前向兼容诚实)', async () => {
    const target = writeEnvelope('import-v2.json', {
      version: 2,
      entries: [{ recordedAt: 1600000000000, diagnostic: makeDiagnostic('x') }],
    })
    const res = (await invokeImportHandler({ path: target })) as { success: boolean; error?: string }
    expect(res.success).toBe(false)
    expect(res.error).toContain('unsupported envelope version')
  })

  it('非法信封形状(entries 非数组): 错误信封', async () => {
    const target = writeEnvelope('import-bad.json', { version: 1, entries: 'nope' })
    const res = (await invokeImportHandler({ path: target })) as { success: boolean; error?: string }
    expect(res.success).toBe(false)
    expect(res.error).toContain('invalid envelope shape')
  })

  it('非法路径(空/空白/缺失): 返回错误信封, 不读盘', async () => {
    for (const req of [{}, { path: '   ' }, undefined]) {
      const res = (await invokeImportHandler(req)) as { success: boolean; error?: string }
      expect(res.success).toBe(false)
      expect(typeof res.error).toBe('string')
    }
  })

  it('文件缺失/损坏 JSON: 错误信封不抛出', async () => {
    const missing = path.join(TEST_USER_DATA, 'no-such-file.json')
    const res1 = (await invokeImportHandler({ path: missing })) as { success: boolean }
    expect(res1.success).toBe(false)
    const broken = path.join(TEST_USER_DATA, 'broken.json')
    fs.writeFileSync(broken, '{not json', 'utf8')
    const res2 = (await invokeImportHandler({ path: broken })) as { success: boolean }
    expect(res2.success).toBe(false)
  })
})