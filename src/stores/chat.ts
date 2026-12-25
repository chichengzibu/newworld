/**
 * New World - 聊天状态管理 (Pinia Store)
 *
 * 核心功能：
 * 1. 会话管理（创建、删除、归档、置顶）
 * 2. 消息发送（乐观更新 + 实时同步）
 * 3. 流式响应（实时更新UI）
 */

import { defineStore } from 'pinia';
import { ref, computed, watch } from 'vue';
import { ElMessage } from "element-plus/es/components/message/index";
import i18n from '@/locales';
import { classifyAcceptance } from '@/utils/acceptanceSignal';
import { useBrowserStore } from '@/stores/browser';
import { useModelRouterStore, isModelRoutingFailure } from '@/stores/modelRouter';
import type { RoutingAttachment, RoutingExclusion } from '@/utils/modelRouting';
import type { ProducedArtifact, RecoverableRun, ConversationSearchHit, CheckpointSummary, RewindMarker, ForkMarker } from '@/types/electron-api';

/** 故障转移最大重试次数（不含首次尝试）：端点失败后最多换 2 次模型重试。 */
const MAX_FAILOVER_RETRIES = 2;

// ========== 类型定义 ==========

export type MessageRole = 'user' | 'assistant' | 'system';
export type MessageStatus = 'sending' | 'streaming' | 'sent' | 'error' | 'stopped';
export type ConversationStatus = 'active' | 'archived';

export interface ChatMessage {
  id: string;
  role: MessageRole;
  content: string;
  thinking?: string;
  /** 【P2】provider 真实回传的思考 token 数；缺失时 ThinkingBlock 不显示计数 */
  thinkingTokens?: number;
  /** agent 真实落盘的成品（stat 过的路径/大小），刷新后仍可打开 */
  artifacts?: ProducedArtifact[];
  timestamp: number;
  status: MessageStatus;
  modelId?: string;
  providerId?: string;
  error?: string;
  metadata?: Record<string, any>;
  taskResult?: TaskExecutionResult;
}

export interface TaskExecutionResult {
  success: boolean;
  status: 'parsing' | 'executing' | 'completed' | 'failed';
  steps?: TaskStepResult[];
  summary?: string;
  error?: string;
  duration?: number;
}

export interface TaskExecutionPlan {
  planId: string;
  instruction: string;
  steps: TaskStepResult[];
  estimatedDuration?: number;
  riskLevel: 'low' | 'medium' | 'high';
}

export interface PendingToolConfirmation {
  requestId: string
  conversationId: string
  runId: string
  toolName: string
  prompt: string
  createdAt: number
  timeoutMs: number
}

/**
 * 【M1-C】agent 工具调用轨迹条目 —— 渲染层据此展示"agent 在干什么"。
 * 这是把 agent 从黑盒变成可观测对象的关键数据结构。
 */
export interface AgentTraceEntry {
  type: 'tool_call' | 'tool_progress' | 'tool_result'
  runId: string
  name: string
  toolCallId?: string
  args?: Record<string, unknown>
  ok?: boolean
  durationMs?: number
  error?: string
  progress?: number
  total?: number
  message?: string
}

/**
 * 【P3】并行子任务轨迹 —— 与工具调用轨迹分开：
 * 子任务有自己的生命周期（started/done/failed）和子 runId，按 subtaskId 归并。
 */
export interface SubtaskTraceEntry {
  id: string
  parentRunId: string
  childRunId: string
  index: number
  instruction: string
  status: 'running' | 'done' | 'failed'
  durationMs?: number
  tokens?: number
  error?: string
}

export interface TaskStepResult {
  order: number;
  description: string;
  status: 'pending' | 'running' | 'success' | 'failed' | 'skipped';
  result?: string;
  error?: string;
  duration?: number;
  params?: Record<string, any>;
}

export interface Task {
  id: string;
  conversationId: string;
  messageId: string;
  instruction: string;
  steps: Array<{
    id: string;
    order: number;
    type: string;
    description: string;
    params: Record<string, any>;
    requiredPermission?: string;
    requiredAction?: string;
    requiredResource?: string;
    status: string;
    result?: any;
    error?: string;
  }>;
  status: string;
  createdAt: number;
}

export interface Conversation {
  id: string;
  title: string;
  messages: ChatMessage[];
  modelId?: string;
  providerId?: string;
  permissionSetId?: string;
  createdAt: number;
  updatedAt: number;
  status: ConversationStatus;
  pinned: boolean;
  /** 【inc-430】回退标记:写入后 anchor 之后 ts <= at 的消息折叠出历史上下文 */
  rewindTo?: RewindMarker;
  /** 【inc-430】分叉标记:本会话由父会话哪个分叉点派生 */
  forkInfo?: ForkMarker;
}

export interface ChatSettings {
  temperature: number;
  maxTokens: number;
  topP: number;
  frequencyPenalty: number;
  presencePenalty: number;
  /** 【inc-430】回退后撤销窗秒数;缺省视为 10 */
  rewindUndoSeconds?: number;
  /** 【inc-430】回退前是否弹确认框;缺省视为 true */
  rewindConfirm?: boolean;
}

// ========== 类型断言 ==========

const electronAPI = window.electronAPI as any;

// ========== 适配函数 ==========

// ========== Store 定义 ==========

export const useChatStore = defineStore('chat', () => {
  // ========== 状态 ==========
  const conversations = ref<Conversation[]>([]);
  const currentConversationId = ref<string | null>(null);
  const recoverableRuns = ref<RecoverableRun[]>([]);
  // 【inc-430】当前会话的检查点摘要(回退/分叉 UX 数据源;刷新时机 = 会话切换 + run 收口)
  const checkpoints = ref<CheckpointSummary[]>([]);

  // 全局模型选择：记录最后使用的模型，用于新建会话时继承
  const lastProviderId = ref<string | null>(null);
  const lastModelId = ref<string | null>(null);

  // 从 localStorage 加载
  function loadLastModelFromStorage(): void {
    try {
      const savedProviderId = localStorage.getItem('lastProviderId');
      const savedModelId = localStorage.getItem('lastModelId');
      if (savedProviderId) lastProviderId.value = savedProviderId;
      if (savedModelId) lastModelId.value = savedModelId;
    } catch {
      // 忽略 localStorage 错误
    }
  }

  // 监听 lastProviderId 变化并持久化
  watch(lastProviderId, (newVal) => {
    try {
      if (newVal) {
        localStorage.setItem('lastProviderId', newVal);
      } else {
        localStorage.removeItem('lastProviderId');
      }
    } catch {
      // 忽略 localStorage 错误
    }
  });

  // 监听 lastModelId 变化并持久化
  watch(lastModelId, (newVal) => {
    try {
      if (newVal) {
        localStorage.setItem('lastModelId', newVal);
      } else {
        localStorage.removeItem('lastModelId');
      }
    } catch {
      // 忽略 localStorage 错误
    }
  });

  const settings = ref<ChatSettings>({
    temperature: 0.7,
    maxTokens: 4096,
    topP: 1.0,
    frequencyPenalty: 0.0,
    presencePenalty: 0.0
  });
  const loading = ref(false);
  const sending = ref(false);

  /**
   * 【inc-473】用户停止语义标记 —— 主进程对被中止流的终态收口是 error(旧流式管道
   * handleStreamError 对 AbortError 同样按 error 落盘广播)或 sent(agent 管道
   * think() 在 abort 后以部分内容正常 resolve),终态广播会覆写本地 stopped。
   * 这里登记「用户点了停止、目标是哪条消息」,窗口内把该消息的终态广播改写回
   * stopped —— 停止与错误两种语义不混(原型契约: stopped 消息保留正文 +
   * 「已由用户停止」标签 + 动作行)。新一轮发送立即清除标记,避免误改写后续真实失败。
   */
  const USER_STOP_SETTLE_WINDOW_MS = 15_000;
  let userStopMark: { conversationId: string; messageId: string; at: number } | null = null;

  /** 是否处于用户停止的收口窗口内(被中止流的终态落在这里;用于抑制错误语义) */
  function isUserStopSettling(conversationId: string): boolean {
    return !!userStopMark
      && userStopMark.conversationId === conversationId
      && Date.now() - userStopMark.at <= USER_STOP_SETTLE_WINDOW_MS;
  }

  const quotedMessage = ref<ChatMessage | null>(null);
  const searchKeyword = ref('');
  const selectedConversations = ref<string[]>([]);

  // ========== 任务执行相关状态 ==========
  const executingTask = ref(false);
  const currentTaskResult = ref<TaskExecutionResult | null>(null);
  const showTaskConfirmDialog = ref(false);
  const pendingTaskPlan = ref<TaskExecutionPlan | null>(null);
  const showToolConfirmDialog = ref(false);
  const pendingToolConfirmation = ref<PendingToolConfirmation | null>(null);

  /**
   * 【M1-C】agent 工具调用轨迹 —— 让用户看到 agent 在干什么。
   * 此前 10 种 agent 事件零订阅者,用户在 Chat 里完全看不到工具调用过程。
   * 按 conversationId 隔离:切换会话不能串数据。
   */
  const agentTrace = ref<AgentTraceEntry[]>([])
  const agentTraceConvId = ref<string | null>(null)
  /** 【P3】并行子任务轨迹，同样按会话隔离 */
  const subtaskTrace = ref<SubtaskTraceEntry[]>([])

  /** 切换会话时清空轨迹 —— 避免 A 会话的工具调用/子任务显示在 B 会话 */
  function resetAgentTrace(conversationId: string | null): void {
    agentTrace.value = []
    subtaskTrace.value = []
    agentTraceConvId.value = conversationId
  }

  // ========== 计算属性 ==========

  /**
   * 当前会话
   */
  const currentConversation = computed(() =>
    conversations.value.find(c => c.id === currentConversationId.value)
  );

  const currentRecoverableRun = computed(() =>
    recoverableRuns.value
      .filter(run => run.conversationId === currentConversationId.value)
      .slice(-1)[0] ?? null
  );

  /**
   * 【inc-430】检查点按锚点消息分组(UI 在锚点 assistant 消息上挂检查点链条带)。
   * anchorMessageId 为空的摘要(锚点不可定位)不进分组 —— UI 对其不提供回退入口。
   */
  const checkpointsByAnchor = computed(() => {
    const map = new Map<string, CheckpointSummary[]>();
    for (const ck of checkpoints.value) {
      if (!ck.anchorMessageId) continue;
      const list = map.get(ck.anchorMessageId);
      if (list) list.push(ck);
      else map.set(ck.anchorMessageId, [ck]);
    }
    return map;
  });

  watch(currentConversationId, (id) => {
    if (id) {
      void fetchRecoverableRuns(id);
      void fetchCheckpoints(id);
    } else {
      recoverableRuns.value = [];
      checkpoints.value = [];
    }
  });

  /**
   * 当前会话的 Provider ID（便捷访问）
   */
  const currentProviderId = computed(() =>
    currentConversation.value?.providerId || lastProviderId.value
  );

  /**
   * 当前会话的 Model ID（便捷访问）
   */
  const currentModelId = computed(() =>
    currentConversation.value?.modelId || lastModelId.value
  );

  const activeConversations = computed(() =>
    conversations.value.filter(c => c.status === 'active')
  );

  const pinnedConversations = computed(() =>
    conversations.value.filter(c => c.pinned && c.status === 'active')
  );

  const recentConversations = computed(() =>
    conversations.value
      .filter(c => c.status === 'active' && !c.pinned)
      .slice(0, 50)
  );

  const archivedConversations = computed(() =>
    conversations.value.filter(c => c.status === 'archived')
  );

  // 会话搜索：关键词防抖后走 main 侧全文检索。排序、摘要与限量在
  // ConversationSearch 收敛，渲染层不再自己扫描全量消息（两套口径只留一套）。
  const searchHits = ref<ConversationSearchHit[]>([]);
  const searching = ref(false);
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let searchSeq = 0;

  // ========== 会话管理 ==========

  /**
   * 获取所有会话
   */
  async function fetchConversations(): Promise<void> {
    loading.value = true;
    try {
      const result = await electronAPI?.chat?.conversations();
      if (result?.success && result.data) {
        conversations.value = result.data;
      } else if (result?.error) {
        console.error('获取会话列表失败:', result.error);
        ElMessage.error(i18n.global.t('chat.fetchListFailedDetail', { error: result.error }));
      } else if (!result) {
        console.warn('electronAPI.chat.conversations 返回为空，可能初始化失败');
        conversations.value = []; // 即使失败也显示空列表，不让用户卡死
      }
    } catch (err) {
      console.error('获取会话列表失败:', err);
      conversations.value = []; // 即使异常也显示空列表
      ElMessage.error(i18n.global.t('chat.fetchListFailed'));
    } finally {
      loading.value = false;
    }
  }

  async function fetchRecoverableRuns(conversationId = currentConversationId.value): Promise<void> {
    if (!conversationId) {
      recoverableRuns.value = [];
      return;
    }
    try {
      const result = await electronAPI?.chat?.listRecoverableRuns?.(conversationId);
      recoverableRuns.value = result?.success && Array.isArray(result.data) ? result.data : [];
    } catch (err) {
      console.warn('[ChatStore] 获取可恢复任务失败:', err);
      recoverableRuns.value = [];
    }
  }

  async function abandonRecoverableRun(runId = currentRecoverableRun.value?.runId): Promise<boolean> {
    const conversationId = currentConversationId.value;
    if (!conversationId || !runId) return false;

    try {
      const result = await electronAPI?.chat?.abandonRecoverableRun?.(conversationId, runId);
      if (!result?.success || !result.data) {
        ElMessage.error(result?.error || i18n.global.t('chat.abandonRecoveryFailed'));
        return false;
      }
      await fetchRecoverableRuns(conversationId);
      return true;
    } catch (err: any) {
      console.error('[ChatStore] 放弃恢复失败:', err);
      ElMessage.error(err?.message || i18n.global.t('chat.abandonRecoveryFailed'));
      return false;
    }
  }

  /**
   * 【inc-430】拉取当前会话的检查点摘要(回退/分叉 UX 数据源)。
   * 刷新时机 = 会话切换 + run 收口(assistant 终态落盘);run 进行中不逐工具刷新(避免事件文件读放大)。
   */
  async function fetchCheckpoints(conversationId = currentConversationId.value): Promise<void> {
    if (!conversationId) {
      checkpoints.value = [];
      return;
    }
    try {
      const result = await electronAPI?.chat?.checkpointsList?.(conversationId);
      checkpoints.value = result?.success && Array.isArray(result.data) ? result.data : [];
    } catch (err) {
      console.warn('[ChatStore] 获取会话检查点失败:', err);
      checkpoints.value = [];
    }
  }

  /**
   * 【inc-430】回退到检查点:写入 rewindTo 标记(main 侧持久化)。
   * 折叠的消息不删除 —— 只是不进 LLM 历史并在 UI 幽灵显示;撤销窗内可 undoRewind() 恢复。
   * 已写盘的文件不会被自动回滚(确认框如实告知,见 UI 层)。
   */
  async function rewindToCheckpoint(checkpoint: CheckpointSummary): Promise<boolean> {
    const conv = currentConversation.value;
    const conversationId = currentConversationId.value;
    if (!conv || !conversationId) return false;
    if (!checkpoint.anchorMessageId) {
      ElMessage.warning(i18n.global.t('chat.rewindNoAnchor'));
      return false;
    }
    if (!conv.messages.some((m) => m.id === checkpoint.anchorMessageId)) {
      ElMessage.warning(i18n.global.t('chat.rewindAnchorMissing'));
      return false;
    }
    const ok = await updateConversation(conversationId, {
      rewindTo: {
        checkpointId: checkpoint.id,
        runId: checkpoint.runId,
        anchorMessageId: checkpoint.anchorMessageId,
        at: Date.now(),
      },
    });
    if (ok) {
      // 折叠计数 = 回退时刻锚点之后的消息数(undo toast 消费;不含回退后新追加的消息)
      const anchorIdx = conv.messages.findIndex((m) => m.id === checkpoint.anchorMessageId);
      lastRewindInfo.value = {
        checkpointId: checkpoint.id,
        foldedCount: Math.max(0, conv.messages.length - anchorIdx - 1),
        at: Date.now(),
        undoSeconds: settings.value.rewindUndoSeconds ?? 10,
      };
      ElMessage.success(i18n.global.t('chat.rewindDone'));
    }
    return ok;
  }

  // ===== 【inc-430】回退中介面:确认门 / 历史对话框 / 撤销信息 =====
  // 链条带、命令面板、恢复横幅的回退统一走 requestRewind ——
  // 需要确认时先置 pendingRewind(确认框由 Chat.vue 层渲染),否则直接执行;
  // 面板条目先路由到 /chat 再调用,保证确认框/toast 有挂载面。
  const pendingRewind = ref<CheckpointSummary | null>(null);
  const showCheckpointHistory = ref(false);
  const lastRewindInfo = ref<{ checkpointId: string; foldedCount: number; at: number; undoSeconds: number } | null>(null);

  function requestRewind(checkpoint: CheckpointSummary): void {
    if (settings.value.rewindConfirm === false) {
      void rewindToCheckpoint(checkpoint);
    } else {
      pendingRewind.value = checkpoint;
    }
  }

  async function confirmPendingRewind(): Promise<void> {
    const cp = pendingRewind.value;
    pendingRewind.value = null;
    if (cp) await rewindToCheckpoint(cp);
  }

  function cancelPendingRewind(): void {
    pendingRewind.value = null;
  }

  function openCheckpointHistory(): void {
    showCheckpointHistory.value = true;
  }

  function closeCheckpointHistory(): void {
    showCheckpointHistory.value = false;
  }

  function clearLastRewindInfo(): void {
    lastRewindInfo.value = null;
  }

  /** 【inc-430】撤销回退:清标记,折叠的消息恢复进历史与 UI */
  async function undoRewind(): Promise<boolean> {
    const conversationId = currentConversationId.value;
    if (!conversationId) return false;
    const ok = await updateConversation(conversationId, { rewindTo: undefined });
    if (ok) ElMessage.info(i18n.global.t('chat.rewindUndone'));
    return ok;
  }

  /**
   * 【inc-430】从检查点分叉:新建会话并复制锚点(含)之前的消息,写入 forkInfo;原会话不动。
   * 分叉出的新会话不带 rewindTo —— 从分叉点干净出发。
   */
  async function forkFromCheckpoint(checkpoint: CheckpointSummary): Promise<Conversation | null> {
    const conv = currentConversation.value;
    if (!conv) return null;
    if (!checkpoint.anchorMessageId) {
      ElMessage.warning(i18n.global.t('chat.rewindNoAnchor'));
      return null;
    }
    const anchorIdx = conv.messages.findIndex((m) => m.id === checkpoint.anchorMessageId);
    if (anchorIdx < 0) {
      ElMessage.warning(i18n.global.t('chat.rewindAnchorMissing'));
      return null;
    }
    // 【inc-430 e2e 取证】IPC 前必须深拷贝为纯对象:conv.messages 是 reactive 代理,
    // Electron IPC 的结构化克隆对代理直接抛 "An object could not be cloned"
    // (回退走查 e2e 实证,store catch 静默致分叉会话空壳)。JSON 往返经 reactive
    // trap 读出纯数据;分叉语义本就是快照复制,与镜像解耦是应有之义。
    const copied: Conversation['messages'] = JSON.parse(
      JSON.stringify(conv.messages.slice(0, anchorIdx + 1)),
    );
    const created = await createConversation({
      title: i18n.global.t('chat.forkTitle', { title: conv.title }),
      providerId: conv.providerId,
      modelId: conv.modelId,
    });
    if (!created) return null;
    const ok = await updateConversation(created.id, {
      messages: copied,
      forkInfo: {
        parentId: conv.id,
        checkpointId: checkpoint.id,
        at: Date.now(),
        iteration: checkpoint.iteration,
      },
    });
    if (ok) ElMessage.success(i18n.global.t('chat.forkDone'));
    // 返回更新后的本地会话镜像(带 messages + forkInfo),而非 createConversation 时的旧对象
    return ok ? (conversations.value.find((c) => c.id === created.id) ?? created) : null;
  }

  /**
   * 获取单个会话
   */
  async function getConversation(id: string): Promise<Conversation | null> {
    try {
      const result = await electronAPI?.chat?.getConversation(id);
      if (result?.success && result.data) {
        // 更新本地缓存
        const index = conversations.value.findIndex(c => c.id === id);
        if (index !== -1) {
          conversations.value[index] = result.data;
        } else {
          conversations.value.push(result.data);
        }
        return result.data;
      }
    } catch (err) {
      console.error('获取会话失败:', err);
    }
    return null;
  }

  /**
   * 创建新会话
   *
   * 核心逻辑：
   * - 如果没有指定模型，自动继承上一个会话的模型配置
   * - 这样用户不需要每次都重新选择模型
   */
  async function createConversation(data?: {
    title?: string;
    providerId?: string;
    modelId?: string;
  }): Promise<Conversation | null> {
    loading.value = true;
    try {
      // 合并数据：如果没有指定模型，使用全局最后使用的模型
      const finalData = {
        title: data?.title,
        providerId: data?.providerId || lastProviderId.value || undefined,
        modelId: data?.modelId || lastModelId.value || undefined
      };

      const result = await electronAPI?.chat?.createConversation(finalData);
      if (result?.success && result.data) {
        const conv = result.data;

        // 添加到本地列表
        conversations.value.unshift(conv);

        // 选中新会话
        currentConversationId.value = conv.id;

        // 更新全局模型选择（如果会话没有指定模型但全局有，则同步过去）
        if (!conv.providerId && lastProviderId.value) {
          await updateConversation(conv.id, { providerId: lastProviderId.value });
        }
        if (!conv.modelId && lastModelId.value) {
          await updateConversation(conv.id, { modelId: lastModelId.value });
        }

        return conv;
      } else if (result?.error) {
        console.error('创建会话失败:', result.error);
        ElMessage.error(i18n.global.t('chat.createConvFailedDetail', { error: result.error }));
      }
    } catch (err) {
      console.error('创建会话失败:', err);
      ElMessage.error(i18n.global.t('chat.createConvFailed'));
    } finally {
      loading.value = false;
    }
    return null;
  }

  /**
   * 更新会话
   */
  async function updateConversation(id: string, updates: Partial<Conversation>): Promise<boolean> {
    try {
      const result = await electronAPI?.chat?.updateConversation(id, updates);
      if (result?.success && result.data) {
        const index = conversations.value.findIndex(c => c.id === id);
        if (index !== -1) {
          conversations.value[index] = result.data;
        }
        return true;
      }
    } catch (err) {
      console.error('更新会话失败:', err);
    }
    return false;
  }

  /**
   * 删除会话
   */
  async function deleteConversation(id: string): Promise<boolean> {
    try {
      const result = await electronAPI?.chat?.deleteConversation(id);
      if (result?.success) {
        // 从本地列表移除
        const index = conversations.value.findIndex(c => c.id === id);
        if (index !== -1) {
          conversations.value.splice(index, 1);
        }
        // 如果删除的是当前会话，选择其他会话
        if (currentConversationId.value === id) {
          currentConversationId.value = conversations.value.length > 0 ? conversations.value[0].id : null;
        }
        return true;
      }
    } catch (err) {
      console.error('删除会话失败:', err);
    }
    return false;
  }

  /**
   * 归档会话
   */
  async function archiveConversation(id: string): Promise<boolean> {
    try {
      const result = await electronAPI?.chat?.archiveConversation(id);
      if (result?.success && result.data) {
        const index = conversations.value.findIndex(c => c.id === id);
        if (index !== -1) {
          conversations.value[index] = result.data;
        }
        return true;
      }
    } catch (err) {
      console.error('归档会话失败:', err);
    }
    return false;
  }

  /**
   * 置顶/取消置顶会话
   */
  async function pinConversation(id: string, pinned: boolean): Promise<boolean> {
    try {
      const result = await electronAPI?.chat?.pinConversation(id, pinned);
      if (result?.success && result.data) {
        const index = conversations.value.findIndex(c => c.id === id);
        if (index !== -1) {
          conversations.value[index] = result.data;
        }
        return true;
      }
    } catch (err) {
      console.error('置顶会话失败:', err);
    }
    return false;
  }

  /**
   * 取消归档会话
   */
  async function unarchiveConversation(id: string): Promise<boolean> {
    try {
      const result = await electronAPI?.chat?.updateConversation(id, { status: 'active' });
      if (result?.success && result.data) {
        const index = conversations.value.findIndex(c => c.id === id);
        if (index !== -1) {
          conversations.value[index] = result.data;
        }
        return true;
      }
    } catch (err) {
      console.error('取消归档失败:', err);
    }
    return false;
  }

  /**
   * 批量删除会话
   */
  async function batchDeleteConversations(ids: string[]): Promise<boolean> {
    try {
      let allSuccess = true;
      for (const id of ids) {
        const result = await electronAPI?.chat?.deleteConversation(id);
        if (!result?.success) {
          allSuccess = false;
          continue;
        }
        const index = conversations.value.findIndex(c => c.id === id);
        if (index !== -1) {
          conversations.value.splice(index, 1);
        }
      }
      selectedConversations.value = [];
      return allSuccess;
    } catch (err) {
      console.error('批量删除会话失败:', err);
      return false;
    }
  }

  // ========== 消息引用 ==========

  /**
   * 设置引用消息
   */
  function quoteMessage(message: ChatMessage): void {
    quotedMessage.value = message;
  }

  /**
   * 清空引用消息
   */
  function clearQuotedMessage(): void {
    quotedMessage.value = null;
  }

  // ========== 消息编辑重发 ==========

  /**
   * 编辑用户消息并重新发送
   */
  async function editAndResendMessage(messageId: string, newContent: string): Promise<boolean> {
    const conv = currentConversation.value;
    if (!conv) return false;

    // 【inc-473】新一轮开始: 上一轮的用户停止标记随之失效(与 sendMessage 同口径)
    userStopMark = null;

    const msgIndex = conv.messages.findIndex(m => m.id === messageId);
    if (msgIndex === -1 || conv.messages[msgIndex].role !== 'user') {
      return false;
    }

    const userMsg = conv.messages[msgIndex];
    userMsg.content = newContent;
    userMsg.timestamp = Date.now();
    userMsg.status = 'sending';

    if (msgIndex + 1 < conv.messages.length) {
      const aiMsgIndex = msgIndex + 1;
      if (conv.messages[aiMsgIndex].role === 'assistant') {
        conv.messages.splice(aiMsgIndex);
      }
    }

    sending.value = true;
    const effectiveProviderId = userMsg.providerId || lastProviderId.value;
    const effectiveModelId = userMsg.modelId || lastModelId.value;
    const attemptStartedAt = Date.now();

    const assistantMsgId = `msg_${Date.now()}_assistant`;
    const assistantMessage: ChatMessage = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      status: 'streaming',
      providerId: userMsg.providerId,
      modelId: userMsg.modelId
    };
    addMessageLocally(conv.id, assistantMessage);

    try {
      const result = await electronAPI?.chat?.sendMessage(
        conv.id,
        newContent,
        effectiveProviderId,
        effectiveModelId
      );
      recordRoutingOutcome(
        attemptStartedAt,
        effectiveProviderId,
        effectiveModelId,
        result?.success === true && result.data?.status !== 'error',
        result?.data?.error || result?.error,
      );

      if (!result?.success || result.data?.status === 'error') {
        const errorMsg = result?.data?.error || result?.error || i18n.global.t('chat.sendFailed');
        updateMessageLocally(conv.id, assistantMsgId, {
          status: 'error',
          error: errorMsg
        });
        ElMessage.error(errorMsg);
        sending.value = false;
        return false;
      }

      return true;
    } catch (err) {
      recordRoutingOutcome(
        attemptStartedAt,
        effectiveProviderId,
        effectiveModelId,
        false,
        err,
      );
      console.error('编辑重发失败:', err);
      updateMessageLocally(conv.id, assistantMsgId, {
        status: 'error',
        error: i18n.global.t('chat.sendFailed')
      });
      sending.value = false;
      return false;
    }
  }

  /**
   * 【inc-473】重试失败的回复 —— 原型 err-card 的「重试」入口。
   * 语义: 摘除错误消息, 以原用户消息就地重发本轮(复用 editAndResendMessage:
   * 用户气泡不重复、错误消息被新占位取代), 与原型 retry(conv.msgs 摘除后
   * runAssistant)同构。失败消息留在会话状态里, 切换会话再切回仍可见,
   * 重试入口随之可用。
   * 仅支持会话最后一条消息: 用户若在失败后又继续了对话, 错误消息成为历史记录,
   * 就地重发会误删后续轮次 —— 该情形入口不显示(store 层兜底拒绝)。
   */
  async function retryFailedMessage(messageId: string): Promise<boolean> {
    const conv = currentConversation.value;
    if (!conv) return false;

    const idx = conv.messages.findIndex(m => m.id === messageId);
    if (idx === -1) return false;
    const failed = conv.messages[idx];
    if (failed.role !== 'assistant' || failed.status !== 'error') return false;
    if (idx !== conv.messages.length - 1) return false;

    // 找到触发本次失败轮的用户消息
    let userIdx = -1;
    for (let i = idx - 1; i >= 0; i -= 1) {
      if (conv.messages[i].role === 'user') {
        userIdx = i;
        break;
      }
    }
    if (userIdx === -1) return false;

    const userMsg = conv.messages[userIdx];
    return editAndResendMessage(userMsg.id, userMsg.content);
  }

  // ========== 会话搜索 ==========

  /**
   * 设置搜索关键词
   */
  function setSearchKeyword(keyword: string): void {
    searchKeyword.value = keyword;
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    // 新关键词立即清空旧命中，避免显示上一个查询的结果
    searchHits.value = [];
    const trimmed = keyword.trim();
    if (!trimmed) {
      searching.value = false;
      return;
    }
    const seq = ++searchSeq;
    searching.value = true;
    searchTimer = setTimeout(async () => {
      try {
        const result = await electronAPI?.chat?.searchConversations?.(trimmed);
        if (seq !== searchSeq) return;
        searchHits.value = result?.success && Array.isArray(result.data) ? result.data : [];
      } catch {
        if (seq === searchSeq) searchHits.value = [];
      } finally {
        if (seq === searchSeq) searching.value = false;
      }
    }, 200);
  }

  /**
   * 取消任务执行
   */
  async function cancelExecuteTask(): Promise<void> {
    const plan = pendingTaskPlan.value;
    executingTask.value = false;
    isGenerating.value = false;
    if (plan) {
      try {
        await electronAPI?.task?.cancelExecution?.(plan.planId);
      } catch (err) {
        console.error('[ChatStore] 取消任务失败:', err);
      }
    }
    pendingTaskPlan.value = null;
    showTaskConfirmDialog.value = false;
  }

  /**
   * 确认执行任务计划
   * 真正调用 TaskExecutor 执行任务
   */
  /**
   * 确认执行任务计划。
   *
   * 【M1-D 行为变更 —— 修复双重执行陷阱】
   * 修复前: 渲染层收到计划后【自己再调 task.execute】执行一遍。
   *         但主进程 sendMessage 链路里 TaskExecutor 也在跑,
   *         同一个任务会被执行两次。
   * 现在: 执行权归主进程(它在等这个确认)。渲染层只回传"用户点了确认",
   *       主进程 promise 兑现后才真正执行,单次执行、顺序确定。
   */
  async function confirmExecuteTask(): Promise<void> {
    const plan = pendingTaskPlan.value;
    if (!plan) return;
    showTaskConfirmDialog.value = false;

    try {
      executingTask.value = true;
      const resp = await electronAPI?.chat?.confirmTaskPlan?.(plan.planId, true);
      if (resp && resp.success === false) {
        // 主进程已不在等待(超时/已取消)—— 回退说明,避免 UI 假装在执行
        currentTaskResult.value = {
          success: false,
          status: 'failed',
          error: resp.error ?? i18n.global.t('chat.confirmExpired'),
        };
      }
    } catch (err) {
      console.error('[ChatStore] 任务确认失败:', err);
      currentTaskResult.value = {
        success: false,
        status: 'failed',
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      executingTask.value = false;
      pendingTaskPlan.value = null;
    }
  }

  /**
   * 拒绝执行计划(用户主动取消)
   * 主进程同样在等这个结果 —— 必须回传,否则主进程会等到 60s 超时。
   */
  async function rejectExecuteTask(): Promise<void> {
    const plan = pendingTaskPlan.value;
    if (!plan) return;
    showTaskConfirmDialog.value = false;
    try {
      await electronAPI?.chat?.confirmTaskPlan?.(plan.planId, false);
    } catch (err) {
      console.error('[ChatStore] 任务拒绝回传失败:', err);
    } finally {
      pendingTaskPlan.value = null;
    }
  }

  async function confirmToolRequest(): Promise<void> {
    const pending = pendingToolConfirmation.value;
    if (!pending) return;
    pendingToolConfirmation.value = null;
    showToolConfirmDialog.value = false;
    try {
      await electronAPI?.chat?.confirmToolRequest?.(pending.requestId, true);
    } catch (err) {
      console.error('[ChatStore] 工具确认失败:', err);
    }
  }

  async function rejectToolRequest(): Promise<void> {
    const pending = pendingToolConfirmation.value;
    if (!pending) return;
    pendingToolConfirmation.value = null;
    showToolConfirmDialog.value = false;
    try {
      await electronAPI?.chat?.confirmToolRequest?.(pending.requestId, false);
    } catch (err) {
      console.error('[ChatStore] 工具拒绝回传失败:', err);
    }
  }

  /**
   * 切换会话选中状态
   */
  function toggleConversationSelection(id: string): void {
    const index = selectedConversations.value.indexOf(id);
    if (index === -1) {  selectedConversations.value.push(id);
    } else {
      selectedConversations.value.splice(index, 1);
    }
  }

  /**
   * 清空会话选中
   */
  function clearConversationSelection(): void {
    selectedConversations.value = [];
  }

  /**
   * 全选当前显示的会话
   */
  function selectAllConversations(conversationIds: string[]): void {
    selectedConversations.value = [...conversationIds];
  }

  // ========== 消息发送（核心功能）============

  /**
   * 是否正在生成回复
   */
  const isGenerating = ref(false);

  function recordRoutingOutcome(
    startedAt: number,
    providerId: string | null | undefined,
    modelId: string | null | undefined,
    success: boolean,
    error?: unknown,
  ): void {
    if (!providerId || !modelId) return;
    const router = useModelRouterStore();
    if (!router.isAutoMode) return;
    router.recordOutcome(
      providerId,
      modelId,
      success,
      Date.now() - startedAt,
      error,
    );
  }

  /**
   * 跨 provider 自动故障转移：只在自动路由开启且发送路径分类器判定为端点
   * 失败时换模型；工具/权限/取消类失败与手动选择模型不参与自动切换。失败
   * 端点连同已试过的端点一起排除，绝不重试同一死端点。
   */
  function resolveFailoverTarget(
    content: string,
    attachments: RoutingAttachment[],
    excluded: RoutingExclusion[],
    failedProviderId: string | undefined,
    failedModelId: string | undefined,
    failure: unknown,
  ): { providerId: string; modelId: string; providerName: string; modelName: string } | null {
    const router = useModelRouterStore();
    if (!router.isAutoMode) return null;
    if (!failedProviderId || !failedModelId) return null;
    if (!isModelRoutingFailure(failure)) return null;
    const decision = router.routeMessage(content, attachments, {
      exclude: [...excluded, { providerId: failedProviderId, modelId: failedModelId }],
    });
    const selected = decision.selected;
    if (!selected) return null;
    if (selected.providerId === failedProviderId && selected.modelId === failedModelId) return null;
    return selected;
  }

  /** 故障转移清理：移除本地本次发送产生的 assistant 错误消息；主进程同时删除持久化残留，两边一致。 */
  function removeFailedAssistantMessagesLocally(conversationId: string, sinceTs: number): void {
    const conv = conversations.value.find(c => c.id === conversationId);
    if (!conv) return;
    conv.messages = conv.messages.filter(
      m => !(m.role === 'assistant' && m.status === 'error' && m.timestamp >= sinceTs),
    );
  }

  /**
   * 发送消息 - 使用新架构，带即时反馈
   * 直接调用后端 ChatManager，它会自动处理任务执行
   */
  async function sendMessage(
    content: string,
    providerId?: string,
    modelId?: string,
    options?: { attachments?: RoutingAttachment[] },
  ): Promise<boolean> {
    // 防止重复发送
    if (sending.value || isGenerating.value) {
      ElMessage.warning(i18n.global.t('chat.waitingForReply'));
      return false;
    }

    // 【inc-473】新一轮开始: 上一轮的用户停止标记随之失效,
    // 避免本轮终态被误改写/误抑制
    userStopMark = null;

    // 【M1-C】新一轮开始:清空上轮工具调用轨迹(否则新旧混在一起分不清)
    resetAgentTrace(currentConversationId.value);

    if (!currentConversationId.value) {
      await createConversation({ providerId, modelId });
    }

    const conv = currentConversation.value!;
    const effectiveProviderId = providerId || lastProviderId.value || conv.providerId;
    const effectiveModelId = modelId || lastModelId.value || conv.modelId;

    // 【M4-F】采集用户对**上一条**答复的态度。
    //   用户的新消息是唯一自然信号:以纠正词开头 = 不满意,以认可词开头 = 满意。
    //   都没命中就不报 —— 「用户没再说话」不等于满意,不猜。
    try {
      const prev = [...conv.messages].reverse().find(m => m.role === 'assistant' && m.content);
      if (prev) {
        const signal = classifyAcceptance(content);
        if (signal.verdict !== 'unknown') {
          void (window as any).electronAPI?.learning?.recordAcceptance?.({
            conversationId: conv.id,
            messageId: prev.id,
            verdict: signal.verdict,
            reason: signal.reason,
          });
        }
      }
    } catch (e) {
      console.warn('[ChatStore] 上报接受度信号失败', e);
    }

    // Step 1: 立即添加用户消息到本地
    const userMsgId = `msg_${Date.now()}_user`;
    const userMessage: ChatMessage = {
      id: userMsgId,
      role: 'user',
      content,
      timestamp: Date.now(),
      status: 'sent',
      providerId: effectiveProviderId,
      modelId: effectiveModelId
    };
    addMessageLocally(conv.id, userMessage);

    // Step 2: 立即添加助手占位消息
    const assistantMsgId = `msg_${Date.now()}_assistant`;
    const assistantMessage: ChatMessage = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      timestamp: Date.now(),
      status: 'streaming',
      providerId: effectiveProviderId,
      modelId: effectiveModelId
    };
    addMessageLocally(conv.id, assistantMessage);

    sending.value = true;
    isGenerating.value = true;
    const attemptStartedAt = Date.now();
    // 幂等重试契约：同一逻辑消息的故障转移重试都用同一 clientMessageId，
    // 主进程原地更新用户消息而不是再追加一条。
    const clientMessageId = userMsgId;

    try {
      let attemptProviderId = effectiveProviderId;
      let attemptModelId = effectiveModelId;
      const excluded: RoutingExclusion[] = [];

      for (let attempt = 0; ; attempt += 1) {
        let succeeded = false;
        let failure: unknown = null;
        let errorDisplay: any = null;
        try {
          const result = await electronAPI?.chat?.sendMessage(
            conv.id,
            content,
            attemptProviderId,
            attemptModelId,
            clientMessageId,
          );
          succeeded = result?.success === true && result.data?.status !== 'error';
          if (succeeded) {
            recordRoutingOutcome(attemptStartedAt, attemptProviderId, attemptModelId, true, undefined);
          } else {
            failure = result?.data?.error || result?.error || i18n.global.t('chat.sendFailed');
            errorDisplay = failure;
            recordRoutingOutcome(attemptStartedAt, attemptProviderId, attemptModelId, false, failure);
          }
        } catch (err: any) {
          failure = err;
          errorDisplay = err?.message || i18n.global.t('chat.sendFailed');
          recordRoutingOutcome(attemptStartedAt, attemptProviderId, attemptModelId, false, err);
          console.error('[ChatStore] 发送消息失败:', err);
        }

        if (succeeded) {
          return true;
        }

        const next = attempt < MAX_FAILOVER_RETRIES
          ? resolveFailoverTarget(
              content,
              options?.attachments ?? [],
              excluded,
              attemptProviderId,
              attemptModelId,
              failure,
            )
          : null;
        if (!next) {
          // 【inc-473】用户停止导致的收口失败: 停止语义独立 —— 消息已由
          // stopGeneration 收口为 stopped, 不再覆写为 error、不弹错误提示。
          if (isUserStopSettling(conv.id)) {
            return false;
          }
          // 更新助手消息为错误状态
          updateMessageLocally(conv.id, assistantMsgId, {
            status: 'error',
            error: errorDisplay,
          });
          ElMessage.error(errorDisplay);
          return false;
        }

        // 自动故障转移：排除失败端点，换下一个健康候选，用同一 clientMessageId 重试
        if (attemptProviderId && attemptModelId) {
          excluded.push({ providerId: attemptProviderId, modelId: attemptModelId });
        }
        attemptProviderId = next.providerId;
        attemptModelId = next.modelId;
        removeFailedAssistantMessagesLocally(conv.id, attemptStartedAt);
        updateMessageLocally(conv.id, assistantMsgId, {
          status: 'streaming',
          providerId: attemptProviderId,
          modelId: attemptModelId,
        });
        ElMessage.info(i18n.global.t('chat.autoSwitchedRetry', { provider: next.providerName, model: next.modelName }));
      }
    } finally {
      sending.value = false;
      isGenerating.value = false;
    }
  }

  async function sendScreenshotMessage(
    question: string,
    imageDataUrl: string,
    providerId?: string,
    modelId?: string,
  ): Promise<boolean> {
    if (sending.value || isGenerating.value) {
      ElMessage.warning(i18n.global.t('chat.waitingForReply'));
      return false;
    }

    // 【inc-473】新一轮开始: 上一轮的用户停止标记随之失效(与 sendMessage 同口径)
    userStopMark = null;

    resetAgentTrace(currentConversationId.value);
    if (!currentConversationId.value) {
      await createConversation({ providerId, modelId });
    }

    const conv = currentConversation.value;
    if (!conv) {
      ElMessage.error(i18n.global.t('chat.createConvFailedScreenshot'));
      return false;
    }

    const effectiveProviderId = providerId || lastProviderId.value || conv.providerId;
    const effectiveModelId = modelId || lastModelId.value || conv.modelId;
    const visibleQuestion = question.trim() || i18n.global.t('chat.describeScreenDefault');
    const userMessage: ChatMessage = {
      id: `msg_${Date.now()}_screenshot_user`,
      role: 'user',
      content: `${i18n.global.t('chat.screenshotMarker')} ${visibleQuestion}`,
      timestamp: Date.now(),
      status: 'sent',
      providerId: effectiveProviderId,
      modelId: effectiveModelId,
      metadata: { screenshot: { capturedAt: Date.now() } },
    };
    addMessageLocally(conv.id, userMessage);

    sending.value = true;
    isGenerating.value = true;
    const attemptStartedAt = Date.now();
    // 幂等重试契约：同一逻辑消息的故障转移重试都用同一 clientMessageId，
    // 主进程原地更新用户消息而不是再追加一条。
    const clientMessageId = userMessage.id;
    // 截图问答必然带图：故障转移候选必须是支持视觉的模型。
    const routingAttachments: RoutingAttachment[] = [{ type: 'image' }];

    try {
      let attemptProviderId = effectiveProviderId;
      let attemptModelId = effectiveModelId;
      const excluded: RoutingExclusion[] = [];

      for (let attempt = 0; ; attempt += 1) {
        let succeeded = false;
        let failure: unknown = null;
        let errorDisplay: any = null;
        let assistantData: ChatMessage | null = null;
        let ipcLevelFailure = false;
        try {
          const result = await electronAPI?.chat?.sendScreenshotMessage(
            conv.id,
            visibleQuestion,
            imageDataUrl,
            attemptProviderId,
            attemptModelId,
            clientMessageId,
          );
          if (result?.success === true && result.data) {
            assistantData = result.data;
            succeeded = result.data.status !== 'error';
            if (!succeeded) {
              failure = result.data.error || i18n.global.t('chat.screenshotUnderstandFailed');
              errorDisplay = failure;
            }
          } else {
            ipcLevelFailure = true;
            failure = result?.error || i18n.global.t('chat.screenshotQaFailed');
            errorDisplay = failure;
          }
          recordRoutingOutcome(
            attemptStartedAt,
            attemptProviderId,
            attemptModelId,
            succeeded,
            succeeded ? undefined : failure,
          );
        } catch (err) {
          ipcLevelFailure = true;
          failure = err;
          errorDisplay = err instanceof Error ? err.message : String(err);
          recordRoutingOutcome(attemptStartedAt, attemptProviderId, attemptModelId, false, err);
        }

        if (succeeded && assistantData) {
          handleMessageEvent({ conversationId: conv.id, message: assistantData });
          return true;
        }

        const next = attempt < MAX_FAILOVER_RETRIES
          ? resolveFailoverTarget(
              visibleQuestion,
              routingAttachments,
              excluded,
              attemptProviderId,
              attemptModelId,
              failure,
            )
          : null;
        if (!next) {
          if (ipcLevelFailure) {
            // IPC 级失败：主进程没写 assistant 消息，本地如实渲染一条
            addMessageLocally(conv.id, {
              id: `msg_${Date.now()}_screenshot_error`,
              role: 'assistant',
              content: errorDisplay,
              timestamp: Date.now(),
              status: 'error',
              error: errorDisplay,
            });
          } else if (assistantData) {
            // 主进程已写入并广播错误回复，这里显式渲染一次（handleMessageEvent 按 id 去重）
            handleMessageEvent({ conversationId: conv.id, message: assistantData });
          }
          ElMessage.error(errorDisplay);
          return false;
        }

        // 自动故障转移：排除失败端点，换下一个健康候选，用同一 clientMessageId 重试
        if (attemptProviderId && attemptModelId) {
          excluded.push({ providerId: attemptProviderId, modelId: attemptModelId });
        }
        attemptProviderId = next.providerId;
        attemptModelId = next.modelId;
        removeFailedAssistantMessagesLocally(conv.id, attemptStartedAt);
        updateMessageLocally(conv.id, userMessage.id, {
          providerId: attemptProviderId,
          modelId: attemptModelId,
        });
        ElMessage.info(i18n.global.t('chat.autoSwitchedRetry', { provider: next.providerName, model: next.modelName }));
      }
    } finally {
      sending.value = false;
      isGenerating.value = false;
    }
  }

  /**
   * 停止生成回复
   */
  async function stopGeneration(): Promise<void> {
    if (!currentConversationId.value) return;

    try {
      await electronAPI?.chat?.stopGeneration(currentConversationId.value);

      // 【inc-473】把最后一条 streaming 助手消息收口为 stopped(不一定是末条 ——
      // 任务结果等可能已追加在后);并登记用户停止标记: 主进程对被中止流的
      // 终态广播(error/sent)到达后按 stopped 语义改写, 停止与错误不混。
      const conv = currentConversation.value;
      if (conv) {
        for (let i = conv.messages.length - 1; i >= 0; i -= 1) {
          const m = conv.messages[i];
          if (m.role === 'assistant' && m.status === 'streaming') {
            updateMessageLocally(conv.id, m.id, { status: 'stopped' });
            userStopMark = { conversationId: conv.id, messageId: m.id, at: Date.now() };
            break;
          }
        }
      }

      isGenerating.value = false;
      sending.value = false;
    } catch (err) {
      console.error('停止生成失败:', err);
    }
  }

  /**
   * 继续生成
   */
  async function continueGeneration(): Promise<void> {
    if (!currentConversationId.value || sending.value) return;

    if (currentRecoverableRun.value?.requiresReconciliation) {
      ElMessage.warning(i18n.global.t('chat.toolResultUnverified'));
      return;
    }

    const conv = currentConversation.value;
    if (!conv || conv.messages.length === 0) return;

    const lastMsg = conv.messages[conv.messages.length - 1];
    if (lastMsg.role !== 'assistant') {
      ElMessage.warning(i18n.global.t('chat.lastMessageNotAi'));
      return;
    }

    sending.value = true;
    try {
      await electronAPI?.chat?.continueGeneration(currentConversationId.value);
      await fetchRecoverableRuns(currentConversationId.value);
    } catch (err: any) {
      console.error('继续生成失败:', err);
      ElMessage.error(err.message || i18n.global.t('chat.continueFailed'));
      sending.value = false;
    }
  }

  // ========== 设置管理 ==========

  /**
   * 获取设置
   */
  async function fetchSettings(): Promise<void> {
    try {
      const result = await electronAPI?.chat?.getSettings();
      if (result?.success && result.data) {
        settings.value = result.data;
      }
    } catch (err) {
      console.error('获取设置失败:', err);
    }
  }

  /**
   * 更新设置
   */
  async function updateSettings(updates: Partial<ChatSettings>): Promise<boolean> {
    try {
      const result = await electronAPI?.chat?.updateSettings(updates);
      if (result?.success && result.data) {
        settings.value = result.data;
        return true;
      }
    } catch (err) {
      console.error('更新设置失败:', err);
    }
    return false;
  }

  // ========== 模型选择 ==========

  /**
   * 更新当前会话的模型
   *
   * 核心逻辑：
   * - 更新当前会话绑定的模型
   * - 同时更新全局最后使用的模型
   * - 自动持久化到后端
   */
  async function setCurrentModel(providerId: string, modelId: string): Promise<boolean> {
    const conv = currentConversation.value;
    if (!conv) return false;

    // 更新全局最后使用的模型
    lastProviderId.value = providerId;
    lastModelId.value = modelId;

    // 更新当前会话的模型
    const success = await updateConversation(conv.id, { providerId, modelId });

    return success;
  }

  /**
   * 从后端获取最后使用的模型（初始化时调用）
   */
  async function fetchLastModel(): Promise<void> {
    try {
      const result = await electronAPI?.chat?.getLastModel?.();
      if (result?.success && result.data) {
        lastProviderId.value = result.data.providerId || null;
        lastModelId.value = result.data.modelId || null;
      }
    } catch (err) {
      console.error('获取最后模型失败:', err);
    }
  }

  /**
   * 选择会话
   *
   * 核心逻辑：
   * - 切换到指定会话
   * - 如果会话没有模型配置，自动继承全局最后使用的模型
   */
  function selectConversation(id: string): void {
    currentConversationId.value = id;

    const conv = conversations.value.find(c => c.id === id);
    if (conv) {

      // 如果会话没有模型但全局有最后使用的模型，自动同步
      if ((!conv.providerId || !conv.modelId) && lastProviderId.value && lastModelId.value) {
        updateConversation(id, {
          providerId: conv.providerId || lastProviderId.value,
          modelId: conv.modelId || lastModelId.value
        });
      }
    }
  }

  // ========== 本地操作（不调用后端）==========

  /**
   * 在本地添加消息（用于乐观更新）
   */
  function addMessageLocally(conversationId: string, message: ChatMessage): void {
    const conv = conversations.value.find(c => c.id === conversationId);
    if (conv) {
      conv.messages.push(message);
    }
  }

  /**
   * 在本地更新消息
   */
  function updateMessageLocally(conversationId: string, messageId: string, updates: Partial<ChatMessage>): void {
    const conv = conversations.value.find(c => c.id === conversationId);
    if (conv) {
      const msgIndex = conv.messages.findIndex(m => m.id === messageId);
      if (msgIndex !== -1) {
        conv.messages[msgIndex] = { ...conv.messages[msgIndex], ...updates };
      }
    }
  }

  /**
   * 替换临时消息ID为真实ID
   */
  function replaceMessageId(conversationId: string, tempId: string, realId: string): void {
    const conv = conversations.value.find(c => c.id === conversationId);
    if (conv) {
      const msgIndex = conv.messages.findIndex(m => m.id === tempId);
      if (msgIndex !== -1) {
        conv.messages[msgIndex].id = realId;
      }
    }
  }

  /**
   * 移除临时消息
   */
  function removeMessageLocally(conversationId: string, messageId: string): void {
    const conv = conversations.value.find(c => c.id === conversationId);
    if (conv) {
      const msgIndex = conv.messages.findIndex(m => m.id === messageId);
      if (msgIndex !== -1) {
        conv.messages.splice(msgIndex, 1);
      }
    }
  }

  // ========== IPC 事件处理 ==========

  /**
   * 处理收到的消息事件
   */
  function handleMessageEvent(data: { conversationId: string; message: ChatMessage }): void {
    const { conversationId } = data;

    // 查找会话
    const conv = conversations.value.find(c => c.id === conversationId);
    if (!conv) {
      return;
    }

    /**
     * 【inc-473】停止语义收口: 用户点停止后, 主进程对被中止流的终态是
     * error(旧管道把 AbortError 也按 error 落盘)或 sent(agent 管道以部分内容
     * 正常 resolve), 不得把本地 stopped 覆写回去。仅改写命中停止标记的那条
     * 消息、仅窗口内有效; 已产出的部分内容原样保留(原型契约: 停止的消息
     * 保留正文, 挂 stopped 标签与动作行, 不挂错误卡)。
     */
    let message = data.message;
    if (
      userStopMark
      && message.role === 'assistant'
      && (message.status === 'error' || message.status === 'sent')
      && message.id === userStopMark.messageId
      && Date.now() - userStopMark.at <= USER_STOP_SETTLE_WINDOW_MS
    ) {
      message = { ...message, status: 'stopped', error: undefined };
    }

    // 检查消息是否已存在（ID相同）
    const existingMsgIndex = conv.messages.findIndex(m => m.id === message.id);

    if (existingMsgIndex !== -1) {
      // 消息已存在，执行更新操作
      conv.messages.splice(existingMsgIndex, 1, message);
    } else {
      // 消息不存在，先检查是否有需要替换的临时消息（包括 msg_ 开头的）
      const tempMsgIndex = conv.messages.findIndex(m =>
        (m.id.startsWith('tmp_') || m.id.startsWith('msg_')) &&
        m.role === message.role &&
        m.content === message.content
      );

      if (tempMsgIndex !== -1) {
        // 【inc-473】停止标记若登记在这条临时消息上(用户在首条广播到达前点了停止),
        // 真实消息接管后同步标记 ID, 保证后续终态广播仍能命中改写。
        if (userStopMark && conv.messages[tempMsgIndex].id === userStopMark.messageId) {
          userStopMark = { ...userStopMark, messageId: message.id };
        }
        // 找到临时消息，替换为真实消息
        conv.messages.splice(tempMsgIndex, 1, message);
      } else {
        // 额外检查：是否有内容相同且角色相同的消息（防止重复）
        const duplicateMsgIndex = conv.messages.findIndex(m =>
          m.role === message.role &&
          m.content === message.content &&
          Math.abs(m.timestamp - message.timestamp) < 5000 // 5秒内
        );

        if (duplicateMsgIndex === -1) {
          // 没有重复，直接追加新消息
          conv.messages.push(message);
        }
      }
    }

    // 更新会话标题（第一条用户消息发送后，AI回复时自动生成标题）
    if (conv.messages.length === 2 && message.role === 'assistant' && message.status === 'streaming') {
      const newTitle = generateTitle(conv.messages[0].content);
      if (conv.title !== newTitle) {
        conv.title = newTitle;
      }
    }

    // 更新发送状态
    if (message.status !== 'streaming') {
      sending.value = false;
    }

    // 【inc-430】run 收口(assistant 终态落盘)后刷新检查点摘要 —— 链条带随新检查点出现
    if (
      message.role === 'assistant' &&
      message.status !== 'streaming' &&
      data.conversationId === currentConversationId.value
    ) {
      void fetchCheckpoints(data.conversationId);
    }
  }

  /**
   * 处理流式分块事件
   *
   * 新的流式协议：后端推送分块数据 { conversationId, messageId, delta, type }
   * - type: 'content' 表示追加到 content
   * - type: 'thinking' 表示追加到 thinking
   * - 直接修改现有消息对象，避免重复创建消息
   */
  function handleStreamChunkEvent(data: {
    conversationId: string;
    messageId: string;
    delta: string;
    type: 'content' | 'thinking';
  }): void {
    const { conversationId, messageId, delta, type } = data;

    // 查找会话
    const conv = conversations.value.find(c => c.id === conversationId);
    if (!conv) {
      return;
    }

    // 查找目标消息
    const msg = conv.messages.find(m => m.id === messageId);
    if (!msg) {
      return;
    }

    // 【inc-473】用户点停止后, 迟到的流式分块直接丢弃: 消息已收口为 stopped,
    // 不得被拉回 streaming —— 停止标签、光标清除、动作行出现都是停止契约的一部分。
    if (msg.status === 'stopped') {
      return;
    }

    // 根据 type 将 delta 追加到对应字段
    if (type === 'thinking') {
      msg.thinking = (msg.thinking || '') + delta;
    } else {
      msg.content = (msg.content || '') + delta;
    }

    // 确保消息状态为 streaming
    if (msg.status !== 'streaming') {
      msg.status = 'streaming';
    }

    // ===== NW 语义化生命体征: 每个 token chunk 驱动一次神经脉冲/粒子喷射 =====
    // 仅当前会话 + content 类型计入"输出 token", 避免后台会话串扰。
    // 惰性 import 避免 store 初始化环 (chat store 初始化时 orb store 可能未就绪)。
    if (conversationId === currentConversationId.value && type === 'content' && delta) {
      import('@/stores/orb').then(({ useOrbStore }) => {
        const orb = useOrbStore();
        orb.setState('speaking', 'nw token stream'); // thinking → speaking (优先级更高, 允许)
        orb.noteToken(delta.length);
      }).catch(() => { /* orb store 不可用时静默降级, 不影响聊天主链路 */ });
    }
  }

  /**
   * 处理会话更新事件
   */
  function handleConversationUpdate(data: { conversation: Conversation }): void {
    const { conversation } = data;

    const index = conversations.value.findIndex(c => c.id === conversation.id);
    if (index !== -1) {
      conversations.value[index] = conversation;
    }
  }

  /**
   * 生成会话标题
   */
  function generateTitle(content: string): string {
    const firstLine = content.split('\n')[0].trim();
    if (firstLine.length <= 30) {
      return firstLine || i18n.global.t('chat.newConversationTitle');
    }
    return firstLine.substring(0, 27) + '...';
  }

  // ========== 初始化 ==========

  // 保存事件取消函数
  let unsubscribeMessage: (() => void) | null = null;
  let unsubscribeConversation: (() => void) | null = null;
  let unsubscribeStream: (() => void) | null = null;
  /** 【NW】真实 token usage (主进程 CostTracker 同源) */
  let unsubscribeUsage: (() => void) | null = null;
  /** 【M1-D】任务计划确认 + 步骤流 */
  let unsubscribeTaskPlan: (() => void) | null = null;
  let unsubscribeTaskStep: (() => void) | null = null;
  /** 【M1-C】agent 工具调用事件 */
  let unsubscribeAgentEvent: (() => void) | null = null;
  /** confirm 级工具执行确认 */
  let unsubscribeToolConfirm: (() => void) | null = null;
  /** inc-142: 全局快捷键新建会话事件(托盘「新建会话」+ Ctrl+Alt+N 默认加速键,此前无消费者零效果) */
  let unsubscribeShortcut: (() => void) | null = null;

  /**
   * 初始化 Store
   */
  function initialize(): void {
    // 从 localStorage 加载最后使用的模型
    loadLastModelFromStorage();

    // 加载数据
    fetchConversations();
    fetchSettings();

    // 加载最后使用的模型（从后端）
    fetchLastModel();

    // 清理旧的事件监听（防止重复监听）
    if (unsubscribeMessage) {
      unsubscribeMessage();
    }
    if (unsubscribeConversation) {
      unsubscribeConversation();
    }
    if (unsubscribeStream) {
      unsubscribeStream();
    }
    if (unsubscribeUsage) {
      unsubscribeUsage();
    }
    if (unsubscribeToolConfirm) {
      unsubscribeToolConfirm();
      unsubscribeToolConfirm = null;
    }
    if (unsubscribeShortcut) {
      unsubscribeShortcut();
      unsubscribeShortcut = null;
    }

    // 注册 IPC 事件监听
    unsubscribeMessage = electronAPI?.chat?.onMessage?.((data: { conversationId: string; message: ChatMessage }) => {
      handleMessageEvent(data);
    }) || null;

    unsubscribeConversation = electronAPI?.chat?.onConversationUpdate?.((data: { conversation: Conversation }) => {
      handleConversationUpdate(data);
    }) || null;

    unsubscribeStream = electronAPI?.chat?.onStreamUpdate?.((data: { conversationId: string; messageId: string; delta: string; type: 'content' | 'thinking' }) => {
      handleStreamChunkEvent(data);
    }) || null;

    // ===== 【NW】真实 token usage → 生命体 Orb 精确遥测 =====
    // 主进程 dispatchToAgent 完成后广播, 与 CostTracker 记账同源。
    unsubscribeUsage = electronAPI?.chat?.onUsage?.((data: {
      conversationId: string;
      usage: {
        promptTokens: number;
        completionTokens: number;
        totalTokens: number;
        reasoningTokens?: number;
        model: string;
        contextWindow?: number;
      };
    }) => {
      if (data?.conversationId !== currentConversationId.value || !data?.usage) return;
      import('@/stores/orb').then(({ useOrbStore }) => {
        useOrbStore().setExactUsage({
          promptTokens: data.usage.promptTokens,
          completionTokens: data.usage.completionTokens,
          totalTokens: data.usage.totalTokens,
          model: data.usage.model,
          reasoningTokens: data.usage.reasoningTokens,
          contextWindow: data.usage.contextWindow,
        });
      }).catch(() => { /* orb store 不可用静默降级 */ });
    }) || null;

    // ===== 【M1-D】任务计划确认事件订阅 =====
    // 此前渲染层的确认弹窗是死代码:showTaskConfirmDialog 从未被置 true,
    // 因为主进程从不广播计划、preload 也无此通道。
    if (unsubscribeTaskPlan) unsubscribeTaskPlan();
    if (unsubscribeTaskStep) unsubscribeTaskStep();
    if (unsubscribeAgentEvent) unsubscribeAgentEvent();

    unsubscribeTaskPlan = electronAPI?.chat?.onTaskPlan?.((data: { conversationId: string; planId: string; instruction: string; steps: Array<{ order: number; description: string; status: string; params?: Record<string, unknown> }>; riskLevel: string }) => {
      if (data?.conversationId !== currentConversationId.value) return;
      pendingTaskPlan.value = data as unknown as TaskExecutionPlan;
      showTaskConfirmDialog.value = true;
    }) || null;

    unsubscribeTaskStep = electronAPI?.chat?.onTaskStep?.((data: { conversationId: string; planId: string; order: number; status: string; description?: string; error?: string }) => {
      if (data?.conversationId !== currentConversationId.value) return;
      const plan = pendingTaskPlan.value;
      if (!plan || plan.planId !== data.planId) return;
      const step = plan.steps.find(s => s.order === data.order);
      if (step) step.status = data.status as TaskStepResult['status'];
      // 触发响应式更新(plan 是 ref,改内部字段需要整体替换)
      pendingTaskPlan.value = { ...plan };
    }) || null;

    // ===== 【M1-C】agent 工具调用事件(可视化用) =====
    unsubscribeAgentEvent = electronAPI?.chat?.onAgentEvent?.((data: { conversationId: string; event: { type: string; runId: string; data: Record<string, unknown> } }) => {
      if (data?.conversationId !== currentConversationId.value) return;
      const ev = data.event;
      if (!ev) return;

      // 会话切换后第一次收到事件时重置轨迹 —— 不把上个会话的工具调用带过来
      if (agentTraceConvId.value !== data.conversationId) {
        agentTraceConvId.value = data.conversationId;
        agentTrace.value = [];
        subtaskTrace.value = [];
      }

      // 【P3】并行子任务：started 建档，done/failed 按 subtaskId 原地更新
      if (ev.type === 'subtask.started' || ev.type === 'subtask.done' || ev.type === 'subtask.failed') {
        const d = ev.data as {
          subtaskId?: string; childRunId?: string; parentRunId?: string; index?: number
          instruction?: string; durationMs?: number; tokens?: number; error?: string
        };
        const id = String(d.subtaskId ?? '');
        if (id) {
          const existing = subtaskTrace.value.find(s => s.id === id);
          if (existing) {
            if (ev.type === 'subtask.done') {
              existing.status = 'done';
              existing.durationMs = Number(d.durationMs ?? 0);
              existing.tokens = Number(d.tokens ?? 0);
            } else if (ev.type === 'subtask.failed') {
              existing.status = 'failed';
              existing.durationMs = Number(d.durationMs ?? 0);
              existing.error = d.error;
            }
          } else if (ev.type === 'subtask.started') {
            subtaskTrace.value.push({
              id,
              parentRunId: String(d.parentRunId ?? ev.runId ?? ''),
              childRunId: String(d.childRunId ?? ''),
              index: Number(d.index ?? 0),
              instruction: String(d.instruction ?? ''),
              status: 'running',
            });
          }
          subtaskTrace.value = [...subtaskTrace.value];
        }
        return;
      }

      if (ev.type === 'tool_call') {
        const d = ev.data as { name?: string; toolCallId?: string; args?: Record<string, unknown> }
        const toolName = String(d.name ?? '');
        agentTrace.value.push({
          type: 'tool_call',
          runId: ev.runId,
          name: toolName,
          ...(d.toolCallId ? { toolCallId: d.toolCallId } : {}),
          args: (d.args ?? {}) as Record<string, unknown>,
        });
        // 【v4.16】Agent 用 browser 工具时自动显示应用内浏览器面板，用户可见可介入
        if (toolName === 'browser') useBrowserStore().show();
      } else if (ev.type === 'tool_progress') {
        const d = ev.data as {
          name?: string
          toolCallId?: string
          progress?: number
          total?: number
          message?: string
        }
        const toolName = String(d.name ?? '')
        const toolCallId = d.toolCallId
        let index = -1
        for (let i = agentTrace.value.length - 1; i >= 0; i--) {
          const entry = agentTrace.value[i]
          if (entry.type !== 'tool_call' || entry.runId !== ev.runId) continue
          if (toolCallId ? entry.toolCallId === toolCallId : entry.name === toolName) {
            index = i
            break
          }
        }
        if (index >= 0) {
          const current = agentTrace.value[index]
          agentTrace.value[index] = {
            ...current,
            ...(typeof d.progress === 'number' ? { progress: d.progress } : {}),
            ...(typeof d.total === 'number' ? { total: d.total } : {}),
            ...(d.message ? { message: d.message } : {}),
          }
        }
      } else if (ev.type === 'tool_result') {
        const d = ev.data as {
          name?: string
          toolCallId?: string
          ok?: boolean
          durationMs?: number
          error?: string
        }
        agentTrace.value.push({
          type: 'tool_result',
          runId: ev.runId,
          name: String(d.name ?? ''),
          ...(d.toolCallId ? { toolCallId: d.toolCallId } : {}),
          ok: !!d.ok,
          durationMs: Number(d.durationMs ?? 0),
          error: d.error,
        });
      } else if (ev.type === 'content_delta' || ev.type === 'thinking_delta') {
        /* 【inc-420】流式契约补线: agent 路径的文本增量此前只喂 trace 可视化,
           消息正文要等最终 onMessage 才一次性出现 —— 用户看到的是「思考 → 全文」,
           而不是「字被写出来」(与原型流式契约在此断裂; 实测增长序列 0→130 单跳)。
           这里把增量写回流式占位: 优先 accumulated(幂等, 不怕重复/乱序),
           缺失时回退 delta 追加。占位即主进程 assistant_agent_* 占位(经 onMessage
           临时消息替换规则接管), 状态 streaming 期间唯一。 */
        const d = ev.data as { delta?: string; accumulated?: string };
        const conv = conversations.value.find((c) => c.id === data.conversationId);
        const target = conv?.messages
          .filter((m) => m.role === 'assistant' && m.status === 'streaming')
          .pop();
        if (target) {
          const next = typeof d.accumulated === 'string' ? d.accumulated : undefined;
          if (ev.type === 'content_delta') {
            target.content = next ?? (target.content || '') + String(d.delta ?? '');
          } else {
            target.thinking = next ?? (target.thinking || '') + String(d.delta ?? '');
          }
        }
      }
      agentTrace.value = [...agentTrace.value];
    }) || null;

    unsubscribeToolConfirm = electronAPI?.chat?.onToolConfirm?.((data: PendingToolConfirmation) => {
      if (data?.conversationId !== currentConversationId.value) return;
      // 同一时刻只展示一个。新请求到来时先显式拒绝旧请求，避免它一直挂到超时。
      const previous = pendingToolConfirmation.value;
      if (previous && previous.requestId !== data.requestId) {
        void Promise.resolve(
          electronAPI?.chat?.confirmToolRequest?.(previous.requestId, false),
        ).catch(() => {
          // 主进程可能已因 run 结束拒绝该请求；本地仍继续展示新请求。
        });
      }
      pendingToolConfirmation.value = data;
      showToolConfirmDialog.value = true;
    }) || null;

    // ===== inc-142: 全局快捷键新建会话事件(托盘「新建会话」+ Ctrl+Alt+N 默认加速键) =====
    // 主进程只向聚焦窗口发送;复用 createConversation(继承全局最后使用模型并自动选中新会话)。
    unsubscribeShortcut = electronAPI?.shortcut?.onNewConversation?.(() => {
      void createConversation();
    }) || null;
  }

  // ========== 导出 ==========

  return {
    // 状态
    conversations,
    currentConversationId,
    currentConversation,
    recoverableRuns,
    currentRecoverableRun,
    activeConversations,
    pinnedConversations,
    settings,
    loading,
    sending,
    recentConversations,

    // 全局模型选择
    lastProviderId,
    lastModelId,
    currentProviderId,
    currentModelId,

    // 会话管理
    fetchConversations,
    fetchRecoverableRuns,
    abandonRecoverableRun,

    // 【inc-430】检查点回退与分叉
    checkpoints,
    checkpointsByAnchor,
    fetchCheckpoints,
    rewindToCheckpoint,
    undoRewind,
    forkFromCheckpoint,
    pendingRewind,
    showCheckpointHistory,
    lastRewindInfo,
    requestRewind,
    confirmPendingRewind,
    cancelPendingRewind,
    openCheckpointHistory,
    closeCheckpointHistory,
    clearLastRewindInfo,
    getConversation,
    createConversation,
    updateConversation,
    deleteConversation,
    archiveConversation,
    pinConversation,
    selectConversation,

    // 模型选择
    setCurrentModel,
    fetchLastModel,

    // 消息发送
    sendMessage,
    sendScreenshotMessage,
    stopGeneration,
    continueGeneration,
    // 【inc-473】错误卡「重试」入口(摘除错误消息并以原用户消息就地重发)
    retryFailedMessage,

    // 设置
    fetchSettings,
    updateSettings,

    // 本地操作
    addMessageLocally,
    updateMessageLocally,
    replaceMessageId,
    removeMessageLocally,

    // 初始化
    initialize,

    // Phase 7: 会话管理增强
    archivedConversations,
    searchHits,
    searching,
    searchKeyword,
    quotedMessage,
    selectedConversations,
    setSearchKeyword,
    quoteMessage,
    clearQuotedMessage,
    editAndResendMessage,
    unarchiveConversation,
    batchDeleteConversations,
    toggleConversationSelection,
    clearConversationSelection,
    selectAllConversations,

    // 任务执行状态
    executingTask,
    currentTaskResult,
    isGenerating,
    showTaskConfirmDialog,
    pendingTaskPlan,
    showToolConfirmDialog,
    pendingToolConfirmation,
    agentTrace,
    subtaskTrace,
    resetAgentTrace,
    rejectExecuteTask,
    cancelExecuteTask,
    confirmExecuteTask,
    confirmToolRequest,
    rejectToolRequest
  };
});
