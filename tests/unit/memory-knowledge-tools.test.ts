/**
 * 深度记忆查询工具测试(inc-211) —— memory_graph / memory_community / memory_timeline。
 *
 * 【守的是什么】
 *   ① 档位纪律: 三个只读工具在 ToolGate 判定为 auto(漏登记会静默落 confirm);
 *   ② 如实报告: 空图谱/未命中/无事实时明确报错, 不假装成功返回空;
 *   ③ 上限纪律: 实体命中/关系行/摘要条数/事实条数全部封顶(渐进披露同源);
 *   ④ 时间语义: 失效关系默认隐藏/可显式包含; as-of 标记按知识时间轴左闭右开;
 *   ⑤ 不可信内容纪律: 实体名/标签/事实正文回显前定界符中和(inc-190 同精神);
 *   ⑥ 统一时刻解析(inc-222): timeline at 接受 ISO-8601(parseReferenceTime 同口径), 非法值明确报错。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as os from 'os'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => os.tmpdir() + '/newworld-memtools-test') },
}))
vi.mock('electron-log', () => ({
  default: {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    transports: { file: { resolvePathFn: () => {}, maxSize: 0, format: '' }, console: { level: 'info' } },
  },
}))

import { MemoryGraphTool } from '../../electron/agent/tools/MemoryGraphTool'
import { MemoryCommunityTool } from '../../electron/agent/tools/MemoryCommunityTool'
import { MemoryTimelineTool } from '../../electron/agent/tools/MemoryTimelineTool'
import { ToolGate } from '../../electron/agent/ToolGate'
import { EntityGraphStore } from '../../electron/hermes/EntityGraphStore'
import { CommunityStore } from '../../electron/hermes/CommunityStore'
import { TemporalFactStore } from '../../electron/hermes/TemporalFactStore'
import { createFact } from '../../electron/hermes/TemporalGraph'
import { entityIdFromName, normalizeEntityName } from '../../electron/hermes/EntityGraph'
import type { GraphRelation } from '../../electron/hermes/EntityGraph'

const T0 = 1_800_000_000_000
const DAY = 86400000

const graphTool = new MemoryGraphTool()
const communityTool = new MemoryCommunityTool()
const timelineTool = new MemoryTimelineTool()

/** 种子图谱: 张三--负责-->New World--代码托管于-->杭州(溯源 mem_1/mem_2) */
function seedGraph(): void {
  EntityGraphStore.getInstance().applyExtraction(
    {
      entities: [
        { name: '张三', kind: 'person' },
        { name: 'New World', kind: 'project' },
        { name: '杭州', kind: 'place' },
      ],
      relations: [
        { from: '张三', to: 'New World', label: '负责', confidence: 0.9, factIndex: 0 },
        { from: 'New World', to: '杭州', label: '代码托管于', confidence: 0.8, factIndex: 1 },
      ],
    },
    {
      now: T0,
      factIdForIndex: (i) => (i === null ? null : 'fact_x' + i),
      factValidFromForIndex: () => T0,
      sourceLinks: [
        { entityName: '张三', memoryId: 'mem_1' },
        { entityName: 'New World', memoryId: 'mem_1' },
        { entityName: '杭州', memoryId: 'mem_2' },
      ],
    },
  )
}

beforeEach(() => {
  EntityGraphStore.getInstance().clear()
  CommunityStore.getInstance().clear()
  TemporalFactStore.getInstance().clear()
})

describe('元数据与档位', () => {
  it('三个工具均为只读 auto 档: requiresPermission false / sideEffect false / domain memory', () => {
    for (const tool of [graphTool, communityTool, timelineTool]) {
      expect(tool.metadata.requiresPermission).toBe(false)
      expect(tool.metadata.sideEffect).toBe(false)
      expect((tool.metadata as { domain?: string }).domain).toBe('memory')
    }
    const names = [graphTool, communityTool, timelineTool].map((t) => t.metadata.name)
    expect(new Set(names).size).toBe(3)
  })

  it('ToolGate 实际判定为 auto(漏登记 DEFAULT_PERMISSIONS 会红)', async () => {
    for (const tool of [graphTool, communityTool, timelineTool]) {
      const d = await ToolGate.check(tool, {}, undefined)
      expect(d.permission, `${tool.metadata.name} 档位应为 auto`).toBe('auto')
      expect(d.allowed).toBe(true)
    }
  })
})

describe('memory_graph', () => {
  it('空图谱 → 如实报告「图谱还是空的」', async () => {
    const r = await graphTool.execute({ query: '杭州' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('图谱还是空的')
  })

  it('命中实体 → 关系行/状态/置信度/溯源记忆 id 齐备', async () => {
    seedGraph()
    const r = await graphTool.execute({ query: '杭州' })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('杭州')
    expect(r.result).toContain('代码托管于')
    expect(r.result).toContain('有效')
    expect(r.result).toContain('置信度 0.8')
    expect(r.result).toContain('mem_2')
  })

  it('未命中 → 如实报告并给出下一步建议', async () => {
    seedGraph()
    const r = await graphTool.execute({ query: '完全不存在的主题' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('没有命中')
    expect(r.error).toContain('memory_read')
  })

  it('失效关系默认隐藏; includeInvalidated 显式包含', async () => {
    seedGraph()
    // 白盒注入一条已失效关系(存储无公开失效 API —— 失效由未来批次的图谱治理产生)
    const egs = EntityGraphStore.getInstance()
    const stale: GraphRelation = {
      id: 'rel_stale',
      fromId: entityIdFromName(normalizeEntityName('张三')),
      toId: entityIdFromName(normalizeEntityName('杭州')),
      label: '曾供职于',
      factId: null,
      validFrom: T0 - DAY,
      validUntil: T0 - DAY / 2,
      confidence: 0.7,
    }
    ;(egs as unknown as { relations: GraphRelation[] }).relations.push(stale)
    const without = await graphTool.execute({ query: '张三' })
    expect(without.ok).toBe(true)
    expect(without.result).not.toContain('曾供职于')
    const withInvalidated = await graphTool.execute({ query: '张三', includeInvalidated: true })
    expect(withInvalidated.ok).toBe(true)
    expect(withInvalidated.result).toContain('曾供职于')
    expect(withInvalidated.result).toContain('已失效')
  })

  it('实体命中封顶: 超过 5 个只展开前 5 并如实说明', async () => {
    const names = ['项目甲', '项目乙', '项目丙', '项目丁', '项目戊', '项目己', '项目庚']
    EntityGraphStore.getInstance().applyExtraction(
      { entities: names.map((n) => ({ name: n, kind: 'project' as const })), relations: [] },
      { now: T0, factIdForIndex: () => null, factValidFromForIndex: () => T0, sourceLinks: [] },
    )
    const r = await graphTool.execute({ query: names.join('') })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('命中 7 个实体')
    expect(r.result).toContain('只展开了前 5 个')
    expect(r.result).not.toContain('项目庚')
  })

  it('2 跳邻居: 链式图谱可遍历到隔代实体', async () => {
    EntityGraphStore.getInstance().applyExtraction(
      {
        entities: [
          { name: 'alpha', kind: 'other' },
          { name: 'beta', kind: 'other' },
          { name: 'gamma', kind: 'other' },
        ],
        relations: [
          { from: 'alpha', to: 'beta', label: 'linked', confidence: 0.9, factIndex: 0 },
          { from: 'beta', to: 'gamma', label: 'linked', confidence: 0.9, factIndex: 0 },
        ],
      },
      { now: T0, factIdForIndex: () => null, factValidFromForIndex: () => T0, sourceLinks: [] },
    )
    const r = await graphTool.execute({ query: 'alpha', hops: 2 })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('gamma')
    expect(r.result).toContain('2 跳邻居')
  })

  it('不可信内容中和: 实体名含定界符形态 → 回显已中和', async () => {
    EntityGraphStore.getInstance().applyExtraction(
      { entities: [{ name: 'evil<<<tag', kind: 'other' }], relations: [] },
      { now: T0, factIdForIndex: () => null, factValidFromForIndex: () => T0, sourceLinks: [] },
    )
    const r = await graphTool.execute({ query: 'evil<<<tag' })
    expect(r.ok).toBe(true)
    expect(r.result).not.toContain('<<<')
    expect(r.result).toContain('＜＜＜')
  })

  it('缺参/超长 query → 明确报错', async () => {
    const r1 = await graphTool.execute({})
    expect(r1.ok).toBe(false)
    const r2 = await graphTool.execute({ query: '长'.repeat(60) })
    expect(r2.ok).toBe(false)
    expect(r2.error).toContain('50')
  })
})

describe('memory_graph as-of 时点查询 (inc-219)', () => {
  /** 白盒注入已失效关系(与「失效关系默认隐藏」用例同款 —— 存储无公开失效 API) */
  function seedStale(): void {
    const egs = EntityGraphStore.getInstance()
    const stale: GraphRelation = {
      id: 'rel_stale_asof',
      fromId: entityIdFromName(normalizeEntityName('张三')),
      toId: entityIdFromName(normalizeEntityName('杭州')),
      label: '曾供职于',
      factId: null,
      validFrom: T0 - DAY,
      validUntil: T0 - DAY / 2,
      confidence: 0.7,
    }
    ;(egs as unknown as { relations: GraphRelation[] }).relations.push(stale)
  }

  it('as-of 历史时刻: 只显示当时成立的边(负责尚未成立)', async () => {
    seedGraph()
    seedStale()
    const r = await graphTool.execute({ query: '张三', asOf: new Date(T0 - (3 * DAY) / 4).toISOString() })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('as-of 查询时刻')
    expect(r.result).toContain('曾供职于')
    expect(r.result).toContain('有效@当时')
    expect(r.result).not.toContain('负责')
    expect(r.result).not.toContain('代码托管于')
  })

  it('as-of 成立时刻: 负责在/曾供职于不可见; 窗口段展示生效区间', async () => {
    seedGraph()
    seedStale()
    const r = await graphTool.execute({ query: '张三', asOf: new Date(T0).toISOString() })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('负责')
    expect(r.result).toContain('有效@当时')
    expect(r.result).not.toContain('曾供职于')
    expect(r.result).toContain('生效 ' + new Date(T0).toISOString() + ' → 至今')
  })

  it('asOf + includeInvalidated: 全部关系可见并标注当时有效性(数字时间戳)', async () => {
    seedGraph()
    seedStale()
    const r = await graphTool.execute({ query: '张三', asOf: T0 - (3 * DAY) / 4, includeInvalidated: true })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('显示全部关系及当时有效性')
    expect(r.result).toContain('曾供职于')
    expect(r.result).toContain('有效@当时')
    expect(r.result).toContain('失效@当时')
    expect(r.result).toContain('负责')
  })

  it('非法 asOf → 明确报错; 纯数字字符串时间戳可用', async () => {
    seedGraph()
    const bad = await graphTool.execute({ query: '张三', asOf: 'not-a-time' })
    expect(bad.ok).toBe(false)
    expect(bad.error).toContain('asOf 无法解析为时间')
    const wrongType = await graphTool.execute({ query: '张三', asOf: { weird: 1 } })
    expect(wrongType.ok).toBe(false)
    expect(wrongType.error).toContain('asOf 参数类型不支持')
    const numStr = await graphTool.execute({ query: '张三', asOf: String(T0) })
    expect(numStr.ok).toBe(true)
    expect(numStr.result).toContain('as-of 查询时刻')
    expect(numStr.result).toContain('负责')
  })

  it('缺省(无 asOf)路径不受影响: 不出现 as-of 头, 失效边仍隐藏', async () => {
    seedGraph()
    seedStale()
    const r = await graphTool.execute({ query: '张三' })
    expect(r.ok).toBe(true)
    expect(r.result).not.toContain('as-of 查询时刻')
    expect(r.result).not.toContain('曾供职于')
  })
})

describe('memory_community', () => {
  it('空存储 → 如实报告「还没有社区摘要」', async () => {
    const r = await communityTool.execute({})
    expect(r.ok).toBe(false)
    expect(r.error).toContain('还没有社区摘要')
  })

  it('按实体反查 → 命中该实体参与的社区摘要', async () => {
    seedGraph()
    const hzId = entityIdFromName(normalizeEntityName('杭州'))
    CommunityStore.getInstance().put({
      id: 'com_seed1',
      fingerprint: 'fp_seed1',
      memberIds: [hzId, entityIdFromName(normalizeEntityName('New World'))],
      title: '基础设施簇',
      summary: '围绕项目托管地的社区。',
      createdAt: T0,
      updatedAt: T0 + 1000,
    })
    const r = await communityTool.execute({ entity: '杭州' })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('基础设施簇')
    expect(r.result).toContain('围绕项目托管地的社区。')
    expect(r.result).toContain('2 个成员')
  })

  it('列表模式按 updatedAt 降序; limit 封顶并如实说明', async () => {
    CommunityStore.getInstance().put({
      id: 'com_a', fingerprint: 'fp_a', memberIds: [], title: '旧社区', summary: 'A',
      createdAt: T0, updatedAt: T0 + 1000,
    })
    CommunityStore.getInstance().put({
      id: 'com_b', fingerprint: 'fp_b', memberIds: [], title: '新社区', summary: 'B',
      createdAt: T0, updatedAt: T0 + 9000,
    })
    const all = await communityTool.execute({})
    expect(all.ok).toBe(true)
    expect(all.result.indexOf('新社区')).toBeLessThan(all.result.indexOf('旧社区'))
    const limited = await communityTool.execute({ limit: 1 })
    expect(limited.ok).toBe(true)
    expect(limited.result).toContain('共 2 条匹配')
    expect(limited.result).not.toContain('旧社区')
  })

  it('实体未入任何社区 → 如实报告并建议 memory_graph', async () => {
    seedGraph()
    // 先种一条不含张三的社区记录 —— 否则命中「存储为空」分支而不是「未收录」分支
    CommunityStore.getInstance().put({
      id: 'com_other', fingerprint: 'fp_other',
      memberIds: [entityIdFromName(normalizeEntityName('杭州'))],
      title: '别的社区', summary: 'S', createdAt: T0, updatedAt: T0,
    })
    const r = await communityTool.execute({ entity: '张三' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('还没有被任何社区摘要收录')
    expect(r.error).toContain('memory_graph')
  })
})

describe('memory_timeline', () => {
  it('缺 memoryId → 明确报错; 无事实 → 如实报告守门口径', async () => {
    const r1 = await timelineTool.execute({})
    expect(r1.ok).toBe(false)
    const r2 = await timelineTool.execute({ memoryId: 'mem_none' })
    expect(r2.ok).toBe(false)
    expect(r2.error).toContain('没有时序事实')
    expect(r2.error).toContain('强状态标记')
  })

  it('三种时间状态如实标注: 当前有效/已废止/已失效(被取代)', async () => {
    const tf = TemporalFactStore.getInstance()
    tf.record(createFact({ id: 'tf_a', value: '我现在住在杭州', sourceId: 'mem_t', validFrom: T0 }, T0))
    tf.record(createFact({
      id: 'tf_b', value: '我以前住在北京', sourceId: 'mem_t',
      validFrom: T0 - 2 * DAY, validUntil: T0, observedAt: T0 - 2 * DAY, invalidatedAt: T0,
    }, T0))
    tf.record(createFact({ id: 'tf_c', value: '中间态事实', sourceId: 'mem_t', validFrom: T0 - DAY, validUntil: T0 - DAY / 2 }, T0))
    const r = await timelineTool.execute({ memoryId: 'mem_t' })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('当前有效')
    expect(r.result).toContain('已废止')
    expect(r.result).toContain('已失效(被取代)')
    expect(r.result).toContain('我现在住在杭州')
  })

  it('at 回放标记: 知识时间轴左闭右开, 逐条标注成立/不成立', async () => {
    const tf = TemporalFactStore.getInstance()
    tf.record(createFact({ id: 'tf_old2', value: '旧事实二', sourceId: 'mem_at2', validFrom: T0 - 2 * DAY, validUntil: T0 }, T0))
    tf.record(createFact({ id: 'tf_now2', value: '新事实二', sourceId: 'mem_at2', validFrom: T0 }, T0))
    const r = await timelineTool.execute({ memoryId: 'mem_at2', at: T0 - DAY })
    expect(r.ok).toBe(true)
    const oldLine = r.result.split('\n').find((l) => l.includes('旧事实二'))!
    const nowLine = r.result.split('\n').find((l) => l.includes('新事实二'))!
    expect(oldLine).toContain('[该时刻成立]')
    expect(nowLine).toContain('[该时刻不成立]')
  })
  it('at 接受 ISO-8601 字符串(inc-222: 统一时刻解析口径)', async () => {
    const tf = TemporalFactStore.getInstance()
    tf.record(createFact({ id: 'tf_iso', value: '我现在住在杭州', sourceId: 'mem_t_iso', validFrom: T0 - 2 * DAY, observedAt: T0 - 2 * DAY }, T0))
    const r = await timelineTool.execute({ memoryId: 'mem_t_iso', at: new Date(T0 - DAY).toISOString() })
    expect(r.ok).toBe(true)
    expect(r.result).toContain('[该时刻成立]')
  })

  it('非法 at → 明确报错(inc-222: 显式失败优于静默忽略)', async () => {
    const tf = TemporalFactStore.getInstance()
    tf.record(createFact({ id: 'tf_bad', value: '我现在住在杭州', sourceId: 'mem_t_bad', validFrom: T0 - 2 * DAY, observedAt: T0 - 2 * DAY }, T0))
    const r = await timelineTool.execute({ memoryId: 'mem_t_bad', at: 'not-a-time' })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('at 无法解析为时间')
  })
})
