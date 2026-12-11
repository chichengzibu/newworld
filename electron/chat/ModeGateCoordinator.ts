/**
 * New World - 执行模式门控协调器
 *
 * 自 ChatManager 拆出(P1-10 代码结构拆分):承载「是否走 agent tool loop」与
 * 「执行模式读取」两个纯决策。判定链(任一为否即回落旧管道):
 *   1. 已注册 agent
 *   2. 存在任一已启用且带 apiKey 的 LLM provider(否则 LlmClient 无从调用)
 *   3. 执行模式 ≠ 'safe'(safe = 纯对话,拦截所有执行类指令)
 * 【v4.6】safe 现在不仅在 agent loop 处跳过,旧管道入口(sendMessage 的
 * 第 3 步)也直接 return —— 两处都堵,safe 才名副其实。
 * 执行模式单一真源是 ConfigStore 'execution.mode'(与 IpcServer 同一键),
 * 取值收敛为 safe / craft:历史 'plan' 归一到 'craft'(行为不变),非法值
 * 也回落 'craft'。依赖面 = agent 注册状态 getter + ModelManager getter +
 * 日志;公共 API 形态不变,ChatManager 的 shouldUseAgentLoop/getExecutionMode
 * 保留薄委托(sendMessage / continueGeneration 与 TaskPipeline / GoalMode
 * 协调器消费)。
 */
import type { AgentBrain } from '../contracts/types';
import type { LogManager } from '../core/LogManager';
import type { ModelManager } from '../models/ModelManager';
import { toLlmProviderType } from '../models/ModelProvider';
import { isProviderReadyForRequest } from '../llm/providerCredentials';
import { ConfigStore } from '../core/ConfigStore';

export interface ModeGateDeps {
  /** ChatManager 的 agent 注册状态(未注册 = 无 brain,直接回落旧管道)。 */
  getRegisteredAgent: () => AgentBrain | null;
  /** ChatManager 的 ModelManager(provider 就绪判定输入)。 */
  getModelManager: () => ModelManager;
  log: LogManager;
}

export class ModeGateCoordinator {
  private readonly deps: ModeGateDeps;

  constructor(deps: ModeGateDeps) {
    this.deps = deps;
  }

  /**
   * 【M1-E】是否走 agent tool loop。
   * 判定链(任一为否即回落旧管道):
   *   1. 已注册 agent
   *   2. 存在任一已启用且带 apiKey 的 LLM provider(否则 LlmClient 无从调用)
   *   3. 执行模式 ≠ 'safe'(safe = 纯对话,拦截所有执行类指令)
   *
   * 【v4.6】safe 现在不仅在 agent loop 处跳过，旧管道入口（sendMessage 的
   * 第 3 步）也直接 return —— 两处都堵，safe 才名副其实。
   */
  public shouldUseAgentLoop(): boolean {
    if (!this.deps.getRegisteredAgent()) return false;
    try {
      const mode = this.getExecutionMode();
      if (mode === 'safe') return false;
    } catch (e) {
      this.deps.log.warn('[ChatManager] shouldUseAgentLoop: 执行模式读取失败,按 craft 处理');
    }
    try {
      const providers = this.deps.getModelManager().getAllProviders?.() ?? [];
      const hasReady = providers.some(provider => isProviderReadyForRequest({
        provider: toLlmProviderType(provider.type),
        enabled: provider.enabled,
        apiKey: provider.apiKey,
        apiBaseUrl: provider.baseUrl,
      }));
      if (!hasReady) {
        this.deps.log.debug('[ChatManager] shouldUseAgentLoop: 无可用 LLM provider,回落旧管道');
        return false;
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * 【v4.6 两档收敛】读取执行模式。
   * 单一真源仍是 ConfigStore 'execution.mode'（与 IpcServer 同一键），
   * 但取值收敛为 safe / craft：历史 'plan' 归一到 'craft'（行为不变），
   * 非法值也回落 'craft'。
   */
  public getExecutionMode(): 'safe' | 'craft' {
    try {
      const store = ConfigStore.getInstance();
      const raw = store.get('execution.mode') as string | undefined;
      if (raw === 'safe') return 'safe';
    } catch { /* 配置不可用则用默认值 */ }
    return 'craft';
  }
}
