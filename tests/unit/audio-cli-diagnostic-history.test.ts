/**
 * [inc-354] 启动诊断历史持久化面单测 —— AudioCliDiagnosticHistory。
 * 覆盖: append+list 往返 / 副本语义 / FIFO 封顶 20 / 缺失文件为空 /
 * 损坏文件为空且 append 可恢复 / 跨实例持久化(重启恢复语义)。
 * TestHost 模式: electron-setup 每用例前清空 TEST_USER_DATA。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { TestHost, TEST_USER_DATA } from './test-host'
import { setHost } from '../../electron/platform/runtime'
import { AudioCliDiagnosticHistory } from '../../electron/llm/AudioCliDiagnosticHistory'
import type { AudioCliDiagnostic } from '../../electron/llm/AudioCliDetection'

setHost(new TestHost())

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

function historyFile(): string {
  return path.join(TEST_USER_DATA, 'audio-cli-diagnostic-history.json')
}

describe('[inc-354] 启动诊断历史持久化面', () => {
  beforeEach(() => {
    setHost(new TestHost())
  })

  it('append + list 往返: recordedAt 时间戳与结构化诊断落盘, 新实例可重读', () => {
    const history = new AudioCliDiagnosticHistory()
    const d = makeDiagnostic('whisper-cli')
    history.append(d)
    const list = history.list()
    expect(list.length).toBe(1)
    expect(typeof list[0].recordedAt).toBe('number')
    expect(list[0].diagnostic.command).toBe('whisper-cli')
    // 落盘持久化: 新实例重读(重启恢复语义)
    const reopened = new AudioCliDiagnosticHistory()
    const again = reopened.list()
    expect(again.length).toBe(1)
    expect(again[0].diagnostic.command).toBe('whisper-cli')
  })

  it('list 返回最旧 → 最新且为副本: 外部修改不影响内部', () => {
    const history = new AudioCliDiagnosticHistory()
    history.append(makeDiagnostic('a'))
    history.append(makeDiagnostic('b'))
    const list = history.list()
    expect(list.map((e) => e.diagnostic.command)).toEqual(['a', 'b'])
    list.pop()
    expect(history.list().length).toBe(2)
  })

  it('FIFO 封顶: 仅保留最近 20 条, 裁最旧', () => {
    const history = new AudioCliDiagnosticHistory()
    for (let i = 0; i < 25; i++) history.append(makeDiagnostic('cmd-' + i))
    const list = history.list()
    expect(list.length).toBe(20)
    expect(list[0].diagnostic.command).toBe('cmd-5')
    expect(list[19].diagnostic.command).toBe('cmd-24')
  })

  it('缺失文件: list 为空不抛', () => {
    const history = new AudioCliDiagnosticHistory()
    expect(history.list()).toEqual([])
  })

  it('损坏文件: list 为空不抛(从空开始)', () => {
    fs.writeFileSync(historyFile(), '{ not valid json', 'utf8')
    const history = new AudioCliDiagnosticHistory()
    expect(history.list()).toEqual([])
  })

  it('损坏文件: append 可恢复正常写入', () => {
    fs.writeFileSync(historyFile(), 'garbage', 'utf8')
    const history = new AudioCliDiagnosticHistory()
    history.append(makeDiagnostic('fresh'))
    expect(new AudioCliDiagnosticHistory().list().length).toBe(1)
  })
})

describe('[inc-356] 来源标签(provenance 维度)', () => {
  beforeEach(() => {
    setHost(new TestHost())
  })

  it('append 带 source: 条目携带来源并落盘, 新实例可重读', () => {
    const history = new AudioCliDiagnosticHistory()
    history.append(makeDiagnostic('whisper-cli'), 'startup')
    const list = history.list()
    expect(list.length).toBe(1)
    expect(list[0].source).toBe('startup')
    // 落盘持久化: 重开实例 source 仍在(重启恢复语义)
    const again = new AudioCliDiagnosticHistory().list()
    expect(again.length).toBe(1)
    expect(again[0].source).toBe('startup')
  })

  it('append 不带 source: 条目无 source 字段(旧形状向后兼容)', () => {
    const history = new AudioCliDiagnosticHistory()
    history.append(makeDiagnostic('whisper-cli'))
    const answer = history.list()
    expect(answer.length).toBe(1)
    expect(answer[0].source).toBeUndefined()
  })

  it('旧格式文件(entries 无 source 字段): 向后兼容读取不崩, 混排共存', () => {
    const legacy = {
      entries: [
        {
          recordedAt: 1700000000000,
          diagnostic: {
            configured: true,
            command: 'legacy-cli',
            commandFound: false,
            commandPath: null,
            wavRequired: false,
            ffmpegFound: false,
            findings: [],
          },
        },
      ],
    }
    fs.writeFileSync(historyFile(), JSON.stringify(legacy), 'utf8')
    const history = new AudioCliDiagnosticHistory()
    const list = history.list()
    expect(list.length).toBe(1)
    expect(list[0].diagnostic.command).toBe('legacy-cli')
    expect(list[0].source).toBeUndefined()
    // 追加新条目后混排: 旧条目无 source, 新条目带 recheck
    history.append(makeDiagnostic('new-cli'), 'recheck')
    const mixed = new AudioCliDiagnosticHistory().list()
    expect(mixed.length).toBe(2)
    expect(mixed[0].source).toBeUndefined()
    expect(mixed[1].source).toBe('recheck')
  })
})


describe('[inc-370] 诊断历史导入面 importEntries', () => {
  beforeEach(() => {
    setHost(new TestHost())
  })

  it('有效条目合并: 保留原 recordedAt 时间线排序 + 跨实例持久化', () => {
    const history = new AudioCliDiagnosticHistory()
    history.append(makeDiagnostic('local-cli'))
    const res = history.importEntries([
      { recordedAt: 1700000000000, diagnostic: makeDiagnostic('imported-a') },
      { recordedAt: 1600000000000, diagnostic: makeDiagnostic('imported-b') },
    ])
    expect(res.imported).toBe(2)
    expect(res.skipped).toBe(0)
    const list = history.list()
    expect(list.length).toBe(3)
    // 时间线排序: 导入条目保留原 recordedAt, 最旧在前(本地条目为当前时刻最晚)
    expect(list[0].recordedAt).toBe(1600000000000)
    expect(list[0].diagnostic.command).toBe('imported-b')
    expect(list[1].recordedAt).toBe(1700000000000)
    expect(list[1].diagnostic.command).toBe('imported-a')
    expect(list[2].diagnostic.command).toBe('local-cli')
    // 跨实例持久化: 新实例重读
    const reopened = new AudioCliDiagnosticHistory()
    expect(reopened.list().length).toBe(3)
  })

  it('recordedAt 身份键去重: 重复导入幂等', () => {
    const history = new AudioCliDiagnosticHistory()
    const entry = { recordedAt: 1600000000000, diagnostic: makeDiagnostic('dup') }
    const first = history.importEntries([entry])
    expect(first.imported).toBe(1)
    const second = history.importEntries([
      entry,
      { recordedAt: 1700000000000, diagnostic: makeDiagnostic('new') },
    ])
    expect(second.imported).toBe(1)
    expect(second.skipped).toBe(1)
    expect(history.list().length).toBe(2)
  })

  it('非法条目逐条跳过: 非对象/recordedAt 非数/diagnostic 非法/findings 非数组', () => {
    const history = new AudioCliDiagnosticHistory()
    const res = history.importEntries([
      null,
      42,
      'text',
      { recordedAt: 'nope', diagnostic: makeDiagnostic('a') },
      { recordedAt: 1600000000000, diagnostic: null },
      { recordedAt: 1600000001000, diagnostic: { findings: 'nope' } },
      { recordedAt: 1600000000000, diagnostic: makeDiagnostic('valid') },
    ])
    expect(res.imported).toBe(1)
    expect(res.skipped).toBe(6)
    expect(history.list().length).toBe(1)
    expect(history.list()[0].diagnostic.command).toBe('valid')
  })

  it('source 非法值剥离: 条目仍有效; 合法值保留', () => {
    const history = new AudioCliDiagnosticHistory()
    const res = history.importEntries([
      { recordedAt: 1600000000000, diagnostic: makeDiagnostic('a'), source: 'bogus' },
      { recordedAt: 1600000001000, diagnostic: makeDiagnostic('b'), source: 'recheck' },
    ])
    expect(res.imported).toBe(2)
    const list = history.list()
    expect(list[0].source).toBeUndefined()
    expect(list[1].source).toBe('recheck')
  })

  it('FIFO 封顶 + 诚实计数: 被裁切候选不计入 imported', () => {
    const history = new AudioCliDiagnosticHistory()
    for (let i = 0; i < 18; i++) history.append(makeDiagnostic('local-' + i))
    const oldBase = Date.now() - 1000000000
    const res = history.importEntries([
      { recordedAt: oldBase, diagnostic: makeDiagnostic('old-0') },
      { recordedAt: oldBase + 100, diagnostic: makeDiagnostic('old-1') },
      { recordedAt: oldBase + 200, diagnostic: makeDiagnostic('old-2') },
      { recordedAt: oldBase + 300, diagnostic: makeDiagnostic('old-3') },
      { recordedAt: oldBase + 400, diagnostic: makeDiagnostic('old-4') },
    ])
    // 23 条合并后封顶保留最新 20: 最旧 3 条(old-0/1/2)被裁切, imported 只计保留的 2 条
    expect(res.imported).toBe(2)
    expect(res.skipped).toBe(0)
    expect(history.list().length).toBe(20)
    expect(history.list()[0].diagnostic.command).toBe('old-3')
  })

  it('空/非数组输入: 幂等无操作', () => {
    const history = new AudioCliDiagnosticHistory()
    history.append(makeDiagnostic('keep'))
    const r1 = history.importEntries([])
    expect(r1).toEqual({ imported: 0, skipped: 0 })
    const r2 = history.importEntries(null as unknown as unknown[])
    expect(r2).toEqual({ imported: 0, skipped: 0 })
    expect(history.list().length).toBe(1)
  })
})
