/**
 * [inc-355] nova:audio:cli:history handler 单测 —— registerNovaIpc 登记 + 读盘信封。
 * TestHost 模式: 历史文件落 TEST_USER_DATA(setup 每用例清目录);
 * handler 每请求新建实例, 磁盘即单一真源(写侧 append 同步 flush)。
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

function invokeHistoryHandler(): Promise<unknown> {
  registerNovaIpc({ log: LogManager.getInstance(), novaBoot: null })
  const call = handleMock.mock.calls.find((args) => args[0] === 'nova:audio:cli:history')
  if (!call) throw new Error('nova:audio:cli:history handler not registered')
  const handler = call[1] as (...args: unknown[]) => Promise<unknown>
  return handler()
}

describe('[inc-355] nova:audio:cli:history handler', () => {
  it('有历史: 信封返回历史条目(读盘, 最旧到最新)', async () => {
    const history = new AudioCliDiagnosticHistory()
    history.append(makeDiagnostic('whisper-cli'))
    history.append(makeDiagnostic(null))
    const res = (await invokeHistoryHandler()) as {
      success: boolean
      data?: { recordedAt: number; diagnostic: AudioCliDiagnostic }[]
    }
    expect(res.success).toBe(true)
    expect(res.data?.length).toBe(2)
    expect(res.data?.[0].diagnostic.command).toBe('whisper-cli')
    expect(res.data?.[1].diagnostic.command).toBeNull()
    expect(typeof res.data?.[0].recordedAt).toBe('number')
  })

  it('无历史(文件缺失): 返回空数组', async () => {
    const res = (await invokeHistoryHandler()) as { success: boolean; data?: unknown[] }
    expect(res.success).toBe(true)
    expect(res.data).toEqual([])
  })

  it('损坏历史文件不阻塞读取侧: 空数组', async () => {
    fs.writeFileSync(
      path.join(TEST_USER_DATA, 'audio-cli-diagnostic-history.json'),
      '{ broken',
      'utf8',
    )
    const res = (await invokeHistoryHandler()) as { success: boolean; data?: unknown[] }
    expect(res.success).toBe(true)
    expect(res.data).toEqual([])
  })
})