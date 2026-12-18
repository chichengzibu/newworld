/**
 * New World — inc-417 来源元数据透明信号
 * ═══════════════════════════════════════════════════════════════════════════
 * 【这一批在测什么】
 * ① computeSourceReputation 纯函数: 空条目全零、满许可证=1、部分占比、
 *    空 license/纯空格不计、latestDate 取最新、无日期为 null —— 缺失就是缺失, 不编造。
 * ② refresh(): 抓取成功的源附加 reputation; 失败的源不附加(没有条目就没有信号)。
 * ③ getCached() 老缓存补齐: 升级前写入的缓存没有 reputation → 用同一份条目在内存补齐,
 *    不落盘; 已带 reputation 的不重算不覆盖; sources 缺失的老格式不报错。
 *
 * 【为什么不联网/不 mock electron】fetchSource 用 spy 替身; 平台宿主由
 * tests/unit/electron-setup.ts 全局注入 TestHost(按 worker pid 隔离的临时目录),
 * 测试文件自带 vi.mock('electron') 因陈旧绑定不生效(test-host.ts 头注释), 不再重复。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'

import {
  SkillHub,
  computeSourceReputation,
  type SkillHubEntry,
} from '../../electron/skill/SkillHub'

const entry = (over: Partial<SkillHubEntry> = {}): SkillHubEntry => ({
  id: 'src:slug',
  sourceId: 'src',
  slug: 'slug',
  name: '名字',
  description: '描述',
  tags: [],
  installKind: 'file',
  sourcePath: 'skills/x.md',
  ...over,
})

describe('inc-417 computeSourceReputation 纯函数', () => {
  it('空条目: 全零 + null, 不编造', () => {
    expect(computeSourceReputation([])).toEqual({ entryCount: 0, licenseCoverage: 0, latestDate: null })
  })

  it('全部带许可证与日期: 覆盖率=1, latestDate 取最新一条', () => {
    const rep = computeSourceReputation([
      entry({ license: 'MIT', date: '2026-01-05' }),
      entry({ license: 'Apache-2.0', date: '2026-03-11' }),
      entry({ license: 'MIT', date: '2026-02-28' }),
    ])
    expect(rep).toEqual({ entryCount: 3, licenseCoverage: 1, latestDate: '2026-03-11' })
  })

  it('部分许可证: 覆盖率=占比(2/4 → 0.5), 空串/纯空格不计', () => {
    const rep = computeSourceReputation([
      entry({ license: 'MIT' }),
      entry({ license: 'Apache-2.0' }),
      entry({ license: '   ' }),
      entry({ license: '' }),
    ])
    expect(rep.licenseCoverage).toBe(0.5)
  })

  it('源不提供任何日期: latestDate=null(空串/纯空格不算)', () => {
    const rep = computeSourceReputation([entry({ license: 'MIT', date: '  ' }), entry()])
    expect(rep.latestDate).toBeNull()
  })

  it('entryCount 与条目数一致(与 sources[].count 同口径)', () => {
    expect(computeSourceReputation([entry(), entry(), entry()]).entryCount).toBe(3)
  })
})

describe('inc-417 refresh 附加 reputation', () => {
  beforeEach(() => {
    ;(SkillHub.getInstance() as any).cached = null
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('抓取成功的源带 reputation; 失败的源不带(没有条目就没有信号)', async () => {
    const hub = SkillHub.getInstance()
    vi.spyOn(hub as any, 'fetchSource').mockImplementation(async (src: any) => {
      if (src.id === 'anthropic-skills') {
        return [
          entry({ id: 'anthropic-skills:a', sourceId: 'anthropic-skills', license: 'MIT', date: '2026-01-01' }),
          entry({ id: 'anthropic-skills:b', sourceId: 'anthropic-skills', date: '2026-02-02' }),
        ]
      }
      throw new Error('网络不可达')
    })
    const index = await hub.refresh()
    const okSrc = index.sources.find(s => s.ok)
    const badSrc = index.sources.find(s => !s.ok)
    expect(okSrc).toBeTruthy()
    expect(okSrc?.reputation).toEqual({ entryCount: 2, licenseCoverage: 0.5, latestDate: '2026-02-02' })
    expect(badSrc).toBeTruthy()
    expect(badSrc?.reputation).toBeUndefined()
  })
})

describe('inc-417 getCached 老缓存补齐', () => {
  beforeEach(() => {
    const hub = SkillHub.getInstance()
    ;(hub as any).cached = null
    const p = (hub as any).cachePath() as string
    try { if (fs.existsSync(p)) fs.unlinkSync(p) } catch { /* 忽略 */ }
  })

  it('老缓存没有 reputation: 用同一份条目在内存补齐, 不落盘', () => {
    const hub = SkillHub.getInstance()
    const p = (hub as any).cachePath() as string
    fs.mkdirSync(path.dirname(p), { recursive: true })
    const oldIndex = {
      fetchedAt: Date.now() - 60_000,
      entries: [
        entry({ id: 'a:1', sourceId: 'a', license: 'MIT', date: '2026-05-01' }),
        entry({ id: 'a:2', sourceId: 'a' }),
        entry({ id: 'b:1', sourceId: 'b', license: 'MIT', date: '2026-04-01' }),
      ],
      sources: [
        { id: 'a', name: '源 A', ok: true, count: 2 },
        { id: 'b', name: '源 B', ok: true, count: 1 },
        { id: 'c', name: '源 C', ok: false, count: 0, error: 'timeout' },
      ],
    }
    fs.writeFileSync(p, JSON.stringify(oldIndex), 'utf-8')

    const cached = hub.getCached()
    expect(cached?.sources[0]?.reputation).toEqual({ entryCount: 2, licenseCoverage: 0.5, latestDate: '2026-05-01' })
    expect(cached?.sources[1]?.reputation).toEqual({ entryCount: 1, licenseCoverage: 1, latestDate: '2026-04-01' })
    // 失败的源没有条目 → 保持缺失, 不编造
    expect(cached?.sources[2]?.reputation).toBeUndefined()
    // 只在内存补, 磁盘上的老缓存原样(下次 refresh 才落新格式)
    const onDisk = JSON.parse(fs.readFileSync(p, 'utf-8'))
    expect(onDisk.sources[0].reputation).toBeUndefined()
  })

  it('新缓存已带 reputation: 原样保留, 不重算不覆盖', () => {
    const hub = SkillHub.getInstance()
    const p = (hub as any).cachePath() as string
    fs.mkdirSync(path.dirname(p), { recursive: true })
    const kept = { entryCount: 99, licenseCoverage: 0.1234, latestDate: '2020-01-01' }
    fs.writeFileSync(p, JSON.stringify({
      fetchedAt: Date.now(),
      entries: [entry({ id: 'a:1', sourceId: 'a', license: 'MIT', date: '2026-05-01' })],
      sources: [{ id: 'a', name: '源 A', ok: true, count: 1, reputation: kept }],
    }), 'utf-8')
    const cached = hub.getCached()
    expect(cached?.sources[0]?.reputation).toEqual(kept)
  })

  it('sources 缺失的老格式: 不报错, 条目照常返回', () => {
    const hub = SkillHub.getInstance()
    const p = (hub as any).cachePath() as string
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, JSON.stringify({ fetchedAt: Date.now(), entries: [entry()] }), 'utf-8')
    const cached = hub.getCached()
    expect(cached?.entries.length).toBe(1)
  })
})
