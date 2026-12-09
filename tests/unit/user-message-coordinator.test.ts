/**
 * inc-94 用户消息放置协调器聚焦单测:UserMessageCoordinator(P1-10 消息放置簇拆分)。
 * 钉住故障转移幂等重试契约:clientMessageId 首次出现直接作为消息 id;重试原地
 * 更新、绝不重复追加;尾部清理只移除用户消息之后 error 态 assistant,正常历史不动;
 * 空白 clientMessageId 视同新放置;被非用户消息占用时不触发重试路径(现行为);
 * updateMessage 空回落。模块零运行时依赖(仅类型导入),纯 fake deps 驱动。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { UserMessageCoordinator, type UserMessageDeps } from '../../electron/chat/UserMessageCoordinator';

function makeHarness(configOverrides: Record<string, any> = {}) {
  const config = {
    getMessage: vi.fn(() => undefined),
    updateMessage: vi.fn(() => undefined),
    addMessage: vi.fn((_cid: string, msg: any) => msg),
    removeMessage: vi.fn(),
    getConversation: vi.fn(() => undefined),
    ...configOverrides,
  };
  const broadcastMessage = vi.fn();
  const deps = {
    getConfig: () => config,
    broadcastMessage,
  } as unknown as UserMessageDeps;
  const coordinator = new UserMessageCoordinator(deps);
  return { coordinator, config, broadcastMessage };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('UserMessageCoordinator', () => {
  it('新放置(无 clientMessageId):生成 id、字段如实、落盘并广播', () => {
    const h = makeHarness();
    const msg = h.coordinator.placeUserMessage('c1', 'hello', 'p1', 'm1');
    expect(String(msg.id)).toMatch(/^user_/);
    expect(msg.role).toBe('user');
    expect(msg.content).toBe('hello');
    expect(msg.status).toBe('sent');
    expect(msg.providerId).toBe('p1');
    expect(msg.modelId).toBe('m1');
    // 无 clientMessageId 时不查已有消息
    expect(h.config.getMessage).not.toHaveBeenCalled();
    expect(h.config.addMessage).toHaveBeenCalledWith('c1', msg);
    expect(h.broadcastMessage).toHaveBeenCalledWith('c1', msg);
  });

  it('clientMessageId 首次出现直接作为消息 id(渲染层临时 id 原地命中)', () => {
    const h = makeHarness();
    const msg = h.coordinator.placeUserMessage('c1', 'hello', undefined, undefined, 'tmp-render-id');
    expect(msg.id).toBe('tmp-render-id');
    expect(h.config.getMessage).toHaveBeenCalledWith('c1', 'tmp-render-id');
    expect(h.config.addMessage).toHaveBeenCalledWith('c1', expect.objectContaining({ id: 'tmp-render-id' }));
  });

  it('重试路径:clientMessageId 已存在且为用户消息 → 原地更新,不重复追加', () => {
    const existing = { id: 'tmp-render-id', role: 'user', content: 'hello', status: 'sent' };
    const updated = { ...existing, providerId: 'p2', modelId: 'm2' };
    const h = makeHarness({
      getMessage: vi.fn(() => existing),
      updateMessage: vi.fn(() => updated),
    });
    const msg = h.coordinator.placeUserMessage('c1', 'hello', 'p2', 'm2', 'tmp-render-id');
    expect(msg).toBe(updated);
    expect(h.config.updateMessage).toHaveBeenCalledWith('c1', 'tmp-render-id', { providerId: 'p2', modelId: 'm2' });
    // 关键契约:绝不向持久化会话再追加一条用户消息
    expect(h.config.addMessage).not.toHaveBeenCalled();
    expect(h.broadcastMessage).toHaveBeenCalledWith('c1', updated);
  });

  it('重试路径:只更新提供的字段,省略字段不覆盖', () => {
    const existing = { id: 'x', role: 'user', content: 'hi', providerId: 'p-old', modelId: 'm-old', status: 'sent' };
    const h = makeHarness({
      getMessage: vi.fn(() => existing),
      updateMessage: vi.fn(() => ({ ...existing, providerId: 'p-new' })),
    });
    h.coordinator.placeUserMessage('c1', 'hi', 'p-new', undefined, 'x');
    expect(h.config.updateMessage).toHaveBeenCalledWith('c1', 'x', { providerId: 'p-new' });
  });

  it('重试路径:尾部清理只移除用户消息之后 error 态 assistant,正常历史不动', () => {
    const existing = { id: 'u1', role: 'user', content: 'hi', status: 'sent' };
    const messages = [
      { id: 'u0', role: 'user', content: 'before', status: 'sent' },
      { id: 'u1', role: 'user', content: 'hi', status: 'sent' },
      { id: 'a1', role: 'assistant', content: 'err1', status: 'error' },
      { id: 'a2', role: 'assistant', content: 'ok', status: 'sent' },
      { id: 'a3', role: 'assistant', content: 'err2', status: 'error' },
    ];
    const h = makeHarness({
      getMessage: vi.fn(() => existing),
      updateMessage: vi.fn(() => existing),
      getConversation: vi.fn(() => ({ id: 'c1', messages })),
    });
    h.coordinator.placeUserMessage('c1', 'hi', undefined, undefined, 'u1');
    const removedIds = h.config.removeMessage.mock.calls.map((c: any[]) => c[1]);
    // u1 之后的两个 error assistant 都清理(含 a2 之后的 a3);a2 正常历史与 u0 不动
    expect(removedIds).toEqual(['a1', 'a3']);
  });

  it('尾部清理:无 error assistant → 不调 removeMessage', () => {
    const existing = { id: 'u1', role: 'user', content: 'hi', status: 'sent' };
    const h = makeHarness({
      getMessage: vi.fn(() => existing),
      updateMessage: vi.fn(() => existing),
      getConversation: vi.fn(() => ({
        id: 'c1',
        messages: [
          { id: 'u1', role: 'user', content: 'hi', status: 'sent' },
          { id: 'a1', role: 'assistant', content: 'ok', status: 'sent' },
        ],
      })),
    });
    h.coordinator.placeUserMessage('c1', 'hi', undefined, undefined, 'u1');
    expect(h.config.removeMessage).not.toHaveBeenCalled();
  });

  it('尾部清理:用户消息 id 找不到 → 直接返回', () => {
    const existing = { id: 'ghost', role: 'user', content: 'hi', status: 'sent' };
    const h = makeHarness({
      getMessage: vi.fn(() => existing),
      updateMessage: vi.fn(() => existing),
      getConversation: vi.fn(() => ({
        id: 'c1',
        messages: [{ id: 'other', role: 'user', content: 'x', status: 'sent' }],
      })),
    });
    h.coordinator.placeUserMessage('c1', 'hi', undefined, undefined, 'ghost');
    expect(h.config.removeMessage).not.toHaveBeenCalled();
  });

  it('尾部清理:会话不存在 → 安全跳过', () => {
    const existing = { id: 'u1', role: 'user', content: 'hi', status: 'sent' };
    const h = makeHarness({
      getMessage: vi.fn(() => existing),
      updateMessage: vi.fn(() => existing),
      getConversation: vi.fn(() => undefined),
    });
    expect(() => h.coordinator.placeUserMessage('c1', 'hi', undefined, undefined, 'u1')).not.toThrow();
    expect(h.config.removeMessage).not.toHaveBeenCalled();
  });

  it('空白 clientMessageId 视同新放置(不查已有,生成 id)', () => {
    const h = makeHarness();
    const msg = h.coordinator.placeUserMessage('c1', 'hi', undefined, undefined, '   ');
    expect(String(msg.id)).toMatch(/^user_/);
    expect(h.config.getMessage).not.toHaveBeenCalled();
    expect(h.config.addMessage).toHaveBeenCalledTimes(1);
  });

  it('clientMessageId 被非用户消息占用 → 不触发重试路径(现行为:仍走新放置)', () => {
    const assistantExisting = { id: 'occupied', role: 'assistant', content: 'x', status: 'sent' };
    const h = makeHarness({
      getMessage: vi.fn(() => assistantExisting),
    });
    const msg = h.coordinator.placeUserMessage('c1', 'hi', undefined, undefined, 'occupied');
    // 现行为:只有用户消息才触发重试路径;其余走新放置(id 仍取 clientMessageId)
    expect(msg.id).toBe('occupied');
    expect(h.config.addMessage).toHaveBeenCalledTimes(1);
    expect(h.config.updateMessage).not.toHaveBeenCalled();
  });

  it('metadata 如实传递:截图问答 capturedAt 落字段,缺省不落', () => {
    const h = makeHarness();
    const capturedAt = 1733700000000;
    const msg = h.coordinator.placeUserMessage('c1', '[截图] 描述', 'p1', 'm1', undefined, { screenshot: { capturedAt } });
    expect(msg.metadata).toEqual({ screenshot: { capturedAt } });
    const plain = h.coordinator.placeUserMessage('c1', 'plain');
    expect('metadata' in plain).toBe(false);
  });

  it('updateMessage 返回 undefined → 回落原消息', () => {
    const existing = { id: 'u1', role: 'user', content: 'hi', status: 'sent' };
    const h = makeHarness({
      getMessage: vi.fn(() => existing),
      updateMessage: vi.fn(() => undefined),
    });
    const msg = h.coordinator.placeUserMessage('c1', 'hi', 'p2', undefined, 'u1');
    expect(msg).toBe(existing);
    expect(h.broadcastMessage).toHaveBeenCalledWith('c1', existing);
  });
});