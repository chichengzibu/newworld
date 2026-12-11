/**
 * inc-95 截图问答协调器聚焦单测:ScreenshotQACoordinator(P1-10 截图问答簇拆分)。
 * 钉住 D1 截图问答回合口径:输入校验(会话存在/截图格式/24 MiB 上限/问题回退与
 * trim)、会话 provider/model 更新、用户消息放置委托(幂等契约参数与截图元数据)、
 * 视觉 provider 解析链(显式 > 会话 > 空串回落)、d1SkillDefinition 调用参数、
 * assistant 结果组装(ok/空描述/失败三口径与 captured/visionAvailable 归一)。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const d1Handler = vi.hoisted(() => vi.fn());

vi.mock('../../electron/skill/builtin/D1ScreenshotQA', () => ({
  d1SkillDefinition: { handler: d1Handler },
}));

import { ScreenshotQACoordinator, type ScreenshotQADeps } from '../../electron/chat/ScreenshotQACoordinator';

const VALID_IMAGE = 'data:image/png;base64,aGVsbG8=';

function makeHarness(
  overrides: Partial<ScreenshotQADeps> = {},
  conv: any = { id: 'c1', providerId: undefined, modelId: undefined, messages: [] },
) {
  const config = {
    getConversation: vi.fn(() => conv),
    updateConversation: vi.fn(() => undefined),
    addMessage: vi.fn((_cid: string, msg: any) => msg),
  };
  const getProvider = vi.fn(() => undefined as any);
  const getModelManager = vi.fn(() => ({ getProvider }) as any);
  const placeUserMessage = vi.fn((_cid: string, content: string) => ({
    id: `user_${_cid}`,
    role: 'user',
    content,
    timestamp: 0,
    status: 'sent',
  }));
  const broadcastMessage = vi.fn();
  const broadcastConversationUpdate = vi.fn();
  const deps = {
    getConfig: () => config as any,
    getModelManager,
    userMessages: { placeUserMessage } as any,
    broadcastMessage,
    broadcastConversationUpdate,
    ...overrides,
  } as unknown as ScreenshotQADeps;
  const coordinator = new ScreenshotQACoordinator(deps);
  return { coordinator, config, getProvider, placeUserMessage, broadcastMessage, broadcastConversationUpdate };
}

beforeEach(() => {
  vi.clearAllMocks();
  d1Handler.mockResolvedValue({
    ok: true,
    answer: '屏幕上有代码编辑器',
    captured: { format: 'png', sizeBytes: 123 },
    visionAvailable: true,
  });
});

describe('ScreenshotQACoordinator', () => {
  it('会话不存在 → 抛错,不调用 D1', async () => {
    const h = makeHarness({}, null);
    await expect(h.coordinator.sendScreenshotMessage('c1', '描述', VALID_IMAGE)).rejects.toThrow('会话不存在');
    expect(d1Handler).not.toHaveBeenCalled();
  });

  it('截图格式无效 → 抛错', async () => {
    const h = makeHarness();
    await expect(h.coordinator.sendScreenshotMessage('c1', '描述', 'not-a-data-url')).rejects.toThrow('截图数据格式无效');
    expect(d1Handler).not.toHaveBeenCalled();
  });

  it('截图超过 24 MiB → 抛错', async () => {
    const h = makeHarness();
    const oversized = VALID_IMAGE + 'x'.repeat(24 * 1024 * 1024);
    await expect(h.coordinator.sendScreenshotMessage('c1', '描述', oversized)).rejects.toThrow('截图数据超过 24 MiB 输入上限');
    expect(d1Handler).not.toHaveBeenCalled();
  });

  it('空问题回退默认文案,且与 trim 后的问题一并进入 D1 与用户消息', async () => {
    const h = makeHarness();
    await h.coordinator.sendScreenshotMessage('c1', '   ', VALID_IMAGE);
    expect(d1Handler).toHaveBeenCalledWith(
      expect.objectContaining({ question: '请描述当前屏幕内容' }),
      expect.anything(),
    );
    expect(h.placeUserMessage).toHaveBeenCalledWith(
      'c1',
      '[截图] 请描述当前屏幕内容',
      undefined,
      undefined,
      undefined,
      { screenshot: { capturedAt: expect.any(Number) } },
    );
  });

  it('问题 trim 后进入 D1 与用户消息', async () => {
    const h = makeHarness();
    await h.coordinator.sendScreenshotMessage('c1', '  描述屏幕  ', VALID_IMAGE);
    expect(d1Handler).toHaveBeenCalledWith(expect.objectContaining({ question: '描述屏幕' }), expect.anything());
    expect(h.placeUserMessage).toHaveBeenCalledWith('c1', '[截图] 描述屏幕', undefined, undefined, undefined, expect.anything());
  });

  it('显式 providerId/modelId → 更新会话;未提供则不更新', async () => {
    const h1 = makeHarness();
    await h1.coordinator.sendScreenshotMessage('c1', '描述', VALID_IMAGE, 'p1', 'm1');
    expect(h1.config.updateConversation).toHaveBeenCalledWith('c1', { providerId: 'p1', modelId: 'm1' });

    const h2 = makeHarness();
    await h2.coordinator.sendScreenshotMessage('c1', '描述', VALID_IMAGE);
    expect(h2.config.updateConversation).not.toHaveBeenCalled();
  });

  it('视觉 provider 解析:显式 providerId 优先', async () => {
    const h = makeHarness();
    h.getProvider.mockReturnValue({ type: 'openai', apiKey: 'k', baseUrl: 'https://b/v1', models: [] } as any);
    await h.coordinator.sendScreenshotMessage('c1', '描述', VALID_IMAGE, 'p-explicit', 'm1');
    expect(h.getProvider).toHaveBeenCalledWith('p-explicit');
    expect(d1Handler.mock.calls[0][0].visionConfig).toBeTruthy();
  });

  it('视觉 provider 解析:回落会话 providerId', async () => {
    const h = makeHarness({}, { id: 'c1', providerId: 'p-conv', modelId: 'm-conv', messages: [] });
    h.getProvider.mockReturnValue({ type: 'openai', apiKey: 'k', baseUrl: 'https://b/v1', models: [] } as any);
    await h.coordinator.sendScreenshotMessage('c1', '描述', VALID_IMAGE);
    expect(h.getProvider).toHaveBeenCalledWith('p-conv');
    expect(d1Handler.mock.calls[0][0].modelId).toBe('m-conv');
  });

  it('无任何 provider → getProvider 空串回落,visionConfig 不传', async () => {
    const h = makeHarness();
    await h.coordinator.sendScreenshotMessage('c1', '描述', VALID_IMAGE);
    expect(h.getProvider).toHaveBeenCalledWith('');
    expect(d1Handler.mock.calls[0][0].visionConfig).toBeUndefined();
  });

  it('D1 成功:answer 落 assistant,sent 状态,元数据如实,落盘广播收口', async () => {
    const h = makeHarness();
    const msg = await h.coordinator.sendScreenshotMessage('c1', '描述', VALID_IMAGE);
    expect(String(msg.id)).toMatch(/^assistant_screenshot_/);
    expect(msg.role).toBe('assistant');
    expect(msg.content).toBe('屏幕上有代码编辑器');
    expect(msg.status).toBe('sent');
    expect(msg.metadata).toEqual({ screenshot: { captured: { format: 'png', sizeBytes: 123 }, visionAvailable: true } });
    expect(h.config.addMessage).toHaveBeenCalledWith('c1', msg);
    expect(h.broadcastMessage).toHaveBeenCalledWith('c1', msg);
    expect(h.broadcastConversationUpdate).toHaveBeenCalledWith('c1');
  });

  it('D1 ok 但空描述 → 兜底文案', async () => {
    d1Handler.mockResolvedValue({ ok: true, answer: '   ', captured: null, visionAvailable: true });
    const h = makeHarness();
    const msg = await h.coordinator.sendScreenshotMessage('c1', '描述', VALID_IMAGE);
    expect(msg.content).toBe('视觉模型返回了空描述。');
    expect(msg.status).toBe('sent');
  });

  it('D1 失败无 answer → 兜底文案 + error 状态 + error 字段', async () => {
    d1Handler.mockResolvedValue({ ok: false, error: '视觉模型未配置', visionAvailable: false });
    const h = makeHarness();
    const msg = await h.coordinator.sendScreenshotMessage('c1', '描述', VALID_IMAGE);
    expect(msg.status).toBe('error');
    expect(msg.content).toBe('截图理解未完成，请检查视觉模型配置后重试。');
    expect(msg.error).toBe('视觉模型未配置');
    expect(msg.metadata).toEqual({ screenshot: { captured: null, visionAvailable: false } });
  });

  it('D1 失败但带 answer → answer 优先,status 仍为 error', async () => {
    d1Handler.mockResolvedValue({ ok: false, answer: '部分结果', error: 'x', visionAvailable: true });
    const h = makeHarness();
    const msg = await h.coordinator.sendScreenshotMessage('c1', '描述', VALID_IMAGE);
    expect(msg.content).toBe('部分结果');
    expect(msg.status).toBe('error');
  });

  it('captured/visionAvailable 缺失 → 归一为 null/false', async () => {
    d1Handler.mockResolvedValue({ ok: true, answer: 'ok' });
    const h = makeHarness();
    const msg = await h.coordinator.sendScreenshotMessage('c1', '描述', VALID_IMAGE);
    expect(msg.metadata).toEqual({ screenshot: { captured: null, visionAvailable: false } });
  });

  it('D1 调用参数:imageDataUrl 原样透传,modelId 回落会话值', async () => {
    const h = makeHarness({}, { id: 'c1', providerId: undefined, modelId: 'm-conv', messages: [] });
    await h.coordinator.sendScreenshotMessage('c1', '描述', VALID_IMAGE);
    const input = d1Handler.mock.calls[0][0];
    expect(input.imageDataUrl).toBe(VALID_IMAGE);
    expect(input.modelId).toBe('m-conv');
    // clientMessageId 透传给放置协调器(幂等契约)
    expect(h.placeUserMessage).toHaveBeenCalledWith('c1', expect.any(String), undefined, undefined, undefined, expect.anything());
  });
});