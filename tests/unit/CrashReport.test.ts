import { describe, it, expect, beforeEach, vi } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newworld-crash-test'), getVersion: vi.fn(() => '3.1.0') },
}))

vi.mock('electron-log', () => ({
  default: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } } },
}))

/**
 * P5-T5.4: CrashReport 收集器
 *
 * 验证 crash 报告的 record / list / get / clear / count 全链路。
 */

import { CrashReportCollector } from '../../electron/insight/CrashReport'
import { getHost } from '../../electron/platform/runtime'

// 实现走 getHost():路径与版本均取 TestHost 真实值(文件内 electron mock
// 因陈旧绑定不生效,见 tests/unit/electron-setup.ts 注释)。
const TEST_USER_DATA = getHost().getPath('userData')
const REPORTS_DIR = path.join(TEST_USER_DATA, 'crash-reports')

describe('P5-T5.4: CrashReportCollector', () => {
  beforeEach(() => {
    ;(CrashReportCollector as unknown as { instance: CrashReportCollector | null }).instance = null
    if (fs.existsSync(TEST_USER_DATA)) {
      fs.rmSync(TEST_USER_DATA, { recursive: true, force: true })
    }
  })

  it('singleton returns same instance', () => {
    const a = CrashReportCollector.getInstance()
    const b = CrashReportCollector.getInstance()
    expect(a).toBe(b)
  })

  it('record 写一个 crash 报告到 userData/crash-reports/', () => {
    const collector = CrashReportCollector.getInstance()
    const id = collector.record('uncaughtException', new Error('boom'))
    expect(id).toMatch(/^crash-/)
    expect(fs.existsSync(REPORTS_DIR)).toBe(true)
    const files = fs.readdirSync(REPORTS_DIR)
    expect(files.length).toBe(1)
    expect(files[0]).toMatch(/\.json$/)
  })

  it('记录包含完整信息(时间 / 类型 / 错误 / 版本 / 平台)', () => {
    const collector = CrashReportCollector.getInstance()
    const id = collector.record('unhandledRejection', new Error('rejected promise'))
    const data = collector.get(id)
    expect(data).not.toBeNull()
    expect(data!.type).toBe('unhandledRejection')
    expect(data!.error.message).toBe('rejected promise')
    expect(data!.error.name).toBe('Error')
    expect(data!.appVersion).toBe(getHost().getVersion())
    expect(data!.platform).toBeTruthy()
    expect(data!.arch).toBeTruthy()
    expect(data!.nodeVersion).toBeTruthy()
    expect(data!.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(data!.uptimeMs).toBeGreaterThanOrEqual(0)
  })

  it('list 按时间倒序返回所有报告', () => {
    const collector = CrashReportCollector.getInstance()
    const id1 = collector.record('uncaughtException', new Error('first'))
    // sleep 10ms 保证 timestamp 不同
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
    return sleep(20).then(() => {
      const id2 = collector.record('unhandledRejection', new Error('second'))
      const reports = collector.list()
      expect(reports.length).toBe(2)
      // 最新的在前面
      expect(reports[0].id).toBe(id2)
      expect(reports[1].id).toBe(id1)
    })
  })

  it('get 不存在的 id 返回 null', () => {
    const collector = CrashReportCollector.getInstance()
    expect(collector.get('nonexistent-12345')).toBeNull()
  })

  it('clear 清空所有报告,返回清掉的个数', () => {
    const collector = CrashReportCollector.getInstance()
    collector.record('uncaughtException', new Error('a'))
    collector.record('unhandledRejection', new Error('b'))
    collector.record('render-process-gone', new Error('c'))
    expect(collector.count()).toBe(3)

    const cleared = collector.clear()
    expect(cleared).toBe(3)
    expect(collector.count()).toBe(0)
  })

  it('count 空目录返回 0', () => {
    const collector = CrashReportCollector.getInstance()
    expect(collector.count()).toBe(0)
  })

  it('install 注册 process 级监听器', () => {
    const collector = CrashReportCollector.getInstance()
    const before = process.listenerCount('uncaughtException')
    collector.install()
    const after = process.listenerCount('uncaughtException')
    expect(after).toBeGreaterThan(before)
  })

  it('install 幂等(只装一次)', () => {
    const collector = CrashReportCollector.getInstance()
    const before = process.listenerCount('uncaughtException')
    collector.install()
    const after1 = process.listenerCount('uncaughtException')
    collector.install()
    const after2 = process.listenerCount('uncaughtException')
    expect(after1).toBeGreaterThan(before)
    expect(after2).toBe(after1) // 没新增
  })

  it('context 字段透传(可选)', () => {
    const collector = CrashReportCollector.getInstance()
    const id = collector.record('uncaughtException', new Error('with context'), {
      taskId: 'task-123',
      phase: 'execute',
    })
    const data = collector.get(id)
    expect(data!.context).toEqual({ taskId: 'task-123', phase: 'execute' })
  })

  it('stack 字段被记录(供开发者调试)', () => {
    const collector = CrashReportCollector.getInstance()
    const err = new Error('with stack')
    const id = collector.record('uncaughtException', err)
    const data = collector.get(id)
    expect(data!.error.stack).toBeDefined()
    expect(data!.error.stack).toContain('with stack')
  })

  describe('轮转(inc-171:仅保留最近 50 条,防无界累积)', () => {
    it('record 超过上限时删除最旧报告,保留最近 50 条', async () => {
      const collector = CrashReportCollector.getInstance()
      const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
      const ids: string[] = []
      for (let i = 0; i < 55; i++) {
        ids.push(collector.record('uncaughtException', new Error(`boom-${i}`)))
        // 文件名时间戳为毫秒级,间隔 2ms 保证字典序=写入序(轮转删除顺序确定)
        await sleep(2)
      }
      expect(collector.count()).toBe(50)
      // 最旧 5 条已删除,第 50 与第 54 条保留
      for (let i = 0; i < 5; i++) {
        expect(collector.get(ids[i])).toBeNull()
      }
      expect(collector.get(ids[50])).not.toBeNull()
      expect(collector.get(ids[54])).not.toBeNull()
    })

    it('record 未达上限时不删除任何报告', () => {
      const collector = CrashReportCollector.getInstance()
      for (let i = 0; i < 10; i++) {
        collector.record('uncaughtException', new Error(`boom-${i}`))
      }
      expect(collector.count()).toBe(10)
    })

    it('install 启动时轮转历史遗留的超额报告', () => {
      const collector = CrashReportCollector.getInstance()
      fs.mkdirSync(REPORTS_DIR, { recursive: true })
      // 预置 60 个固定宽度 13 位毫秒时间戳的假报告(字典序=时间序)
      for (let i = 0; i < 60; i++) {
        const name = `crash-${String(1700000000000 + i).padStart(13, '0')}-${i}.json`
        fs.writeFileSync(path.join(REPORTS_DIR, name), '{}', 'utf-8')
      }
      expect(collector.count()).toBe(60)
      // 与既有 install 用例同口径:不 mock process.on,真实注册(套件内无未捕获异常,无污染)
      collector.install()
      expect(collector.count()).toBe(50)
      // 最旧 10 个已删除,最新保留
      expect(fs.existsSync(path.join(REPORTS_DIR, 'crash-1700000000000-0.json'))).toBe(false)
      expect(fs.existsSync(path.join(REPORTS_DIR, 'crash-1700000000059-59.json'))).toBe(true)
    })
  })
})
