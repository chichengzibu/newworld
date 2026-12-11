/**
 * AuditTimeline 聚焦单测（P1-4 视觉轨迹学习 v1）
 *
 * 覆盖：planId 分组聚合（requested/approved/executed 全阶段归一动作）、
 * 终态优先与同权重后到覆盖、窗口过滤（边界含）、损坏行计数跳过、
 * 上限截断保留最近、确定性排序、读取器缺文件 missing 口径、真实文件往返、
 * 未注入宿主时默认路径 fail-fast、阶段标签穷尽。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseActionTimeline,
  readAuditTimeline,
  AUDIT_PHASE_LABEL,
} from '../../electron/computeruse/AuditTimeline';
import { TEST_USER_DATA } from './test-host';

const W = { sinceTs: 1000, untilTs: 5000 };

function rec(partial: Record<string, any>): string {
  return JSON.stringify({ ts: 2000, phase: 'requested', planId: 'p1', kind: 'click', ...partial });
}

describe('AuditTimeline', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'newworld-audit-timeline-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('同一 planId 的全阶段记录聚合为一条动作,取最早 ts 与终态', () => {
    const lines = [
      rec({ ts: 2000, phase: 'requested' }),
      rec({ ts: 2100, phase: 'approved', actionId: 'a1', targetProcess: 'notepad.exe' }),
      rec({ ts: 2200, phase: 'executed', actionId: 'a1', durationMs: 12 }),
    ];
    const r = parseActionTimeline(lines, W);
    expect(r.actions).toHaveLength(1);
    expect(r.actions[0]).toMatchObject({
      ts: 2000, planId: 'p1', actionId: 'a1', kind: 'click',
      phase: 'executed', targetProcess: 'notepad.exe', durationMs: 12,
    });
    expect(r.totalRecords).toBe(3);
    expect(r.corruptLines).toBe(0);
    expect(r.missing).toBe(false);
    expect(r.truncated).toBe(false);
  });

  it('终态优先:failed 压过 approved,且终态字段以最后一条为准', () => {
    const lines = [
      rec({ ts: 2000, phase: 'approved', actionId: 'a1' }),
      rec({ ts: 2300, phase: 'failed', actionId: 'a1', code: 'TARGET_TITLE_CHANGED', error: '窗口已变化' }),
      rec({ ts: 2400, phase: 'executed', actionId: 'a1' }),
    ];
    const r = parseActionTimeline(lines, W);
    // executed(rank 4) > failed(rank 3):终态权重最高者胜,且后到的 executed 覆盖字段
    expect(r.actions[0].phase).toBe('executed');
    expect(r.actions[0].code).toBe('TARGET_TITLE_CHANGED');
    expect(r.actions[0].error).toBe('窗口已变化');
  });

  it('同权重终态后到覆盖:cancelled 在 failed 之后 → cancelled', () => {
    const lines = [
      rec({ ts: 2000, phase: 'failed', actionId: 'a1', error: 'first' }),
      rec({ ts: 2300, phase: 'cancelled', actionId: 'a1' }),
    ];
    const r = parseActionTimeline(lines, W);
    expect(r.actions[0].phase).toBe('cancelled');
  });

  it('无终态时如实上报:仅 approved → approved;仅 requested → requested', () => {
    const lines = [
      rec({ ts: 2000, phase: 'approved', planId: 'p-approved' }),
      rec({ ts: 2100, phase: 'requested', planId: 'p-requested' }),
    ];
    const r = parseActionTimeline(lines, W);
    expect(r.actions).toHaveLength(2);
    expect(r.actions[0]).toMatchObject({ planId: 'p-approved', phase: 'approved' });
    expect(r.actions[1]).toMatchObject({ planId: 'p-requested', phase: 'requested' });
  });

  it('窗口过滤:边界含,窗外记录不计入记录数也不成动作', () => {
    const lines = [
      rec({ ts: 999, phase: 'executed', planId: 'before' }),
      rec({ ts: 1000, phase: 'executed', planId: 'edge-start' }),
      rec({ ts: 5000, phase: 'executed', planId: 'edge-end' }),
      rec({ ts: 5001, phase: 'executed', planId: 'after' }),
    ];
    const r = parseActionTimeline(lines, W);
    expect(r.totalRecords).toBe(2);
    expect(r.actions.map(a => a.planId)).toEqual(['edge-start', 'edge-end']);
  });

  it('损坏行:JSON 失败与必备字段缺失计数跳过,有效记录照常解析', () => {
    const lines = [
      '{not json',
      rec({ ts: 'bad', planId: 'p-bad-ts' }),
      rec({ ts: 2000, phase: 'unknown-phase', planId: 'p-bad-phase' }),
      JSON.stringify({ ts: 2000, phase: 'requested' }),
      rec({ ts: 2500, phase: 'executed', planId: 'p-good', actionId: 'a9' }),
      '',
      '   ',
    ];
    const r = parseActionTimeline(lines, W);
    expect(r.corruptLines).toBe(4);
    expect(r.totalRecords).toBe(1);
    expect(r.actions).toHaveLength(1);
    expect(r.actions[0]).toMatchObject({ planId: 'p-good', actionId: 'a9', phase: 'executed' });
  });

  it('上限截断:超过 maxActions 保留最近的并置 truncated', () => {
    const lines = [
      rec({ ts: 1500, phase: 'executed', planId: 'p1' }),
      rec({ ts: 2000, phase: 'executed', planId: 'p2' }),
      rec({ ts: 2500, phase: 'executed', planId: 'p3' }),
    ];
    const r = parseActionTimeline(lines, { ...W, maxActions: 2 });
    expect(r.truncated).toBe(true);
    expect(r.actions.map(a => a.planId)).toEqual(['p2', 'p3']);
    expect(r.totalRecords).toBe(3);
  });

  it('确定性排序:输出按 ts 升序,同 ts 按 planId 字典序', () => {
    const lines = [
      rec({ ts: 3000, phase: 'executed', planId: 'c' }),
      rec({ ts: 1500, phase: 'executed', planId: 'b' }),
      rec({ ts: 1500, phase: 'executed', planId: 'a' }),
    ];
    const r = parseActionTimeline(lines, W);
    expect(r.actions.map(a => a.planId)).toEqual(['a', 'b', 'c']);
  });

  it('读取器:审计文件不存在 → missing=true 空结果,不抛错', () => {
    const r = readAuditTimeline({ ...W, auditPath: join(dir, 'nope', 'computeruse.audit.jsonl') });
    expect(r.missing).toBe(true);
    expect(r.actions).toEqual([]);
    expect(r.corruptLines).toBe(0);
    expect(r.totalRecords).toBe(0);
    expect(r.truncated).toBe(false);
  });

  it('读取器:真实文件往返(含空行与损坏行)', () => {
    const file = join(dir, 'computeruse.audit.jsonl');
    writeFileSync(file, [
      rec({ ts: 2000, phase: 'requested', planId: 'p1' }),
      '',
      '{broken',
      rec({ ts: 2200, phase: 'executed', planId: 'p1', actionId: 'a1', targetProcess: 'chrome.exe', durationMs: 30 }),
      rec({ ts: 9000, phase: 'executed', planId: 'outside' }),
    ].join('\n'), 'utf8');
    const r = readAuditTimeline({ ...W, auditPath: file });
    expect(r.missing).toBe(false);
    expect(r.corruptLines).toBe(1);
    expect(r.totalRecords).toBe(2);
    expect(r.actions).toHaveLength(1);
    expect(r.actions[0]).toMatchObject({ planId: 'p1', phase: 'executed', targetProcess: 'chrome.exe', durationMs: 30 });
  });

  it('默认路径走注入宿主:userData/audit 下无审计文件 → missing', () => {
    const r = readAuditTimeline(W);
    expect(r.missing).toBe(true);
    expect(r.actions).toEqual([]);
  });

  it('默认路径往返:审计写入 userData/audit/computeruse.audit.jsonl 后可直接解析', () => {
    const auditDir = join(TEST_USER_DATA, 'audit');
    mkdirSync(auditDir, { recursive: true });
    writeFileSync(
      join(auditDir, 'computeruse.audit.jsonl'),
      rec({ ts: 2000, phase: 'executed', planId: 'p-host', kind: 'scroll', durationMs: 5 }),
      'utf8',
    );
    const r = readAuditTimeline(W);
    expect(r.missing).toBe(false);
    expect(r.totalRecords).toBe(1);
    expect(r.actions).toHaveLength(1);
    expect(r.actions[0]).toMatchObject({ planId: 'p-host', kind: 'scroll', phase: 'executed', durationMs: 5 });
  });

  it('阶段标签穷尽五个阶段', () => {
    expect(AUDIT_PHASE_LABEL.executed).toBe('执行成功');
    expect(AUDIT_PHASE_LABEL.failed).toBe('执行失败');
    expect(AUDIT_PHASE_LABEL.cancelled).toBe('已取消');
    expect(AUDIT_PHASE_LABEL.approved).toBe('已批准未执行');
    expect(AUDIT_PHASE_LABEL.requested).toBe('仅请求');
  });
});
