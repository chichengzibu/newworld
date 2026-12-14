/**
 * OpenClaw/Channel/Sandbox/命令确认（自 electron/preload.ts 拆出；P1-10 模块拆分）
 */

import { ipcRenderer } from 'electron';

import { IpcChannels } from '../channels';

import type { IpcCallback, IpcResponse } from '../types';

// ========== OpenClaw 核心执行引擎 ==========
// inc-162 零消费者审计:移除 healthCheck/batchExecute/checkPermission/getAuditLogs 四个渲染端桥方法
// (零消费;网关产品走外部 HTTP 链路,e2e 审计读取走 node:fs 直读);
// execute 保留:P0 安全 e2e 确定性入口(confirm 级命令在 HTTP/headless 源 fail-safe 拒绝,
// HTTP 不可达;task 管线需 LLM),属测试基础设施入口(非产品面),详见 inc162-classification.md。
export const openclaw = {
    // 执行操作
    execute: (request: any): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.OPENCLAW_EXECUTE, request)
};

// ========== Channel 能力域 (W3 新增) ==========
export const channel = {
    list: (): Promise<IpcResponse<Array<{
      id: string
      name: string
      kind: string
      enabled: boolean
      healthy: boolean
      healthError?: string
    }>>> => ipcRenderer.invoke(IpcChannels.CHANNEL_LIST),
    messageStats: (): Promise<IpcResponse<{
      total: number
      byChannel: Record<string, { in: number; out: number; total: number }>
      sinceMs: number
    }>> => ipcRenderer.invoke(IpcChannels.CHANNEL_MESSAGE_STATS),
    messageHistory: (opts?: { channelId?: string; limit?: number }): Promise<IpcResponse<any[]>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_MESSAGE_HISTORY, opts || {}),

    // 【inc-323】入站媒体内联预览 —— 根守卫读取(主进程 InboundMediaReader 纪律; 防任意文件读取)
    readInboundMedia: (req: { path: string }): Promise<IpcResponse<{ dataUrl: string; mime: string; size: number }>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_READ_INBOUND_MEDIA, req),

    // 【v4.13】各通道入站真实状态 —— 4 个免公网通道是否真的在收消息
    inboundStatus: (): Promise<IpcResponse<Record<string, { running: boolean; messages: number }>>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_INBOUND_STATUS),

    // 【inc-239】发送失败台账(dead letter) —— 跨重启可见, 可重投
    sendFailureLedger: (): Promise<IpcResponse<any[]>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_SEND_FAILURE_LEDGER),

    // 【inc-327】附件投递台账 —— 逐路径诚实结果可见(根守卫丢弃/无上传面/上传失败均如实入账)
    attachDeliveryLedger: (): Promise<IpcResponse<any[]>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_ATTACH_DELIVERY_LEDGER),

    // 【inc-328】附件重投面 —— 失败附件重新投递(kind 状态机诚实拒绝; 重投尝试入账血缘)
    attachDeliveryResubmit: (id: string): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_ATTACH_DELIVERY_RESUBMIT, { id }),

    // 【inc-332】附件自动重试观测面 —— 调度快照(id/attempt/下次重试/在途)
    attachRetryStatus: (): Promise<IpcResponse<any[]>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_ATTACH_RETRY_STATUS),

    // 【inc-338】EventBus 历史面 —— 近期事件观测(只读无副作用; 载荷超限主进程侧诚实截断)
    eventHistory: (opts?: { topic?: string; limit?: number }): Promise<IpcResponse<any[]>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_EVENT_HISTORY, opts || {}),
    sendFailureResend: (id: string): Promise<IpcResponse<{ ok: boolean; kind: string; error?: string }>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_SEND_FAILURE_RESEND, { id }),

    // 【inc-240】失败冷却态可见 —— 每通道冷却截止/连续失败数(UI 本地倒计时 tick)
    sendGuardState: (): Promise<IpcResponse<any[]>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_SEND_GUARD_STATE),

    // 【inc-287】bot 线程所有权展示面 —— bot 线程参与态可见可解释(提及策略事实依据)
    threadOwnershipList: (): Promise<IpcResponse<{ total: number; entries: any[] }>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_THREAD_OWNERSHIP_LIST),

    // 【inc-294】消息反应操作面 —— 消息查看器锚定平台消息 id, 调通道 reaction 原语(无原语通道诚实拒绝)
    messageReact: (req: { channelId: string; chatRef: string; messageRef: string; emoji: string; action?: 'add' | 'remove' }): Promise<IpcResponse<{ ok: boolean; error?: string }>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_MESSAGE_REACT, req),

    // 【inc-295】会话允许反应预取 —— 反应操作前知悉会话允许集(supported=false = 通道无预取原语)
    allowedReactions: (req: { channelId: string; chatRef: string }): Promise<IpcResponse<{ ok: boolean; supported: boolean; allowed?: string[]; error?: string }>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_ALLOWED_REACTIONS, req),

    // 【inc-299】消息反应读取面(审计留痕) —— 无读取原语通道诚实 supported=false(Telegram/Slack 平台事实)
    messageReactions: (req: { channelId: string; chatRef: string; messageRef: string; includeOperators?: boolean }): Promise<IpcResponse<{ ok: boolean; supported: boolean; reactions?: Array<{ emoji: string; count: number; operators?: Array<{ id: string; kind: 'app' | 'user' | 'unknown'; name?: string }> }>; error?: string }>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_MESSAGE_REACTIONS, req),

    // 【inc-301】移除本 bot 全部反应(组合原语) —— 无原语通道诚实 supported=false(Telegram 语义已覆盖 reaction remove)
    reactionRemoveOwn: (req: { channelId: string; chatRef: string; messageRef: string }): Promise<IpcResponse<{ ok: boolean; supported: boolean; removed?: string[]; error?: string }>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_REACTION_REMOVE_OWN, req),

    // 【inc-302】消息动作面(edit/delete/pin/unpin, PROVIDER_WRITE 治理) —— 无对应原语通道诚实 supported=false
    messageAction: (req: { channelId: string; chatRef: string; messageRef: string; action: 'edit' | 'delete' | 'pin' | 'unpin'; text?: string }): Promise<IpcResponse<{ ok: boolean; supported: boolean; error?: string }>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_MESSAGE_ACTION, req),

    // 【inc-306】置顶存量盘点 —— 无枚举原语通道诚实 supported=false(Telegram 平台事实)
    pinnedMessages: (req: { channelId: string; chatRef: string }): Promise<IpcResponse<{ ok: boolean; supported: boolean; pinned?: Array<{ messageRef: string; pinnedBy?: string; pinnedAtMs?: number }>; error?: string }>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_PINNED_MESSAGES, req),

    // 【inc-307 → inc-310】入站反应事件留痕 —— 无事件流通道诚实 supported=false(企微/QQ 未取证)
    reactionEvents: (req: { channelId: string; limit?: number }): Promise<IpcResponse<{ ok: boolean; supported: boolean; events?: Array<{ chatRef: string; messageRef: string; operatorId?: string; added: string[]; removed: string[]; atMs?: number }>; error?: string }>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_REACTION_EVENTS, req),

    // 【inc-316】入站置顶事件留痕 —— 无事件流通道诚实 supported=false(仅 Slack 已取证)
    pinEvents: (req: { channelId: string; limit?: number }): Promise<IpcResponse<{ ok: boolean; supported: boolean; events?: Array<{ chatRef: string; messageRef: string; operatorId?: string; action: 'pinned' | 'unpinned'; itemType?: string; atMs?: number }>; error?: string }>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_PIN_EVENTS, req),

    // 【inc-323】消息查看器活桥 —— 入站新消息/媒体落盘事件推送(返回退订函数)
    onMessageRecorded: (callback: (data: any) => void) => {
      const handler: IpcCallback = (_, data) => callback(data);
      ipcRenderer.on(IpcChannels.IM_MESSAGE_RECORDED, handler);
      return () => ipcRenderer.removeListener(IpcChannels.IM_MESSAGE_RECORDED, handler);
    },
    onMessageMediaUpdated: (callback: (data: any) => void) => {
      const handler: IpcCallback = (_, data) => callback(data);
      ipcRenderer.on(IpcChannels.IM_MESSAGE_MEDIA_UPDATED, handler);
      return () => ipcRenderer.removeListener(IpcChannels.IM_MESSAGE_MEDIA_UPDATED, handler);
    },

    // 【inc-329】附件投递活桥 —— 台账入账事件推送(投递/重投同源; 返回退订函数)
    onAttachRecorded: (callback: (data: any) => void) => {
      const handler: IpcCallback = (_, data) => callback(data);
      ipcRenderer.on(IpcChannels.IM_CHANNEL_ATTACH_RECORDED, handler);
      return () => ipcRenderer.removeListener(IpcChannels.IM_CHANNEL_ATTACH_RECORDED, handler);
    },

    // P0-04 路由规则
    routingList: (): Promise<IpcResponse<any[]>> => ipcRenderer.invoke(IpcChannels.ROUTING_LIST),
    routingAdd: (rule: any): Promise<IpcResponse<void>> => ipcRenderer.invoke(IpcChannels.ROUTING_ADD, rule),
    routingRemove: (id: string): Promise<IpcResponse<{ removed: boolean }>> =>
      ipcRenderer.invoke(IpcChannels.ROUTING_REMOVE, id),

    // P0-05 权限
    permissionList: (): Promise<IpcResponse<any[]>> => ipcRenderer.invoke(IpcChannels.PERMISSION_LIST),
    // P2-04 权限导入导出
    permissionExport: (): Promise<IpcResponse<string>> => ipcRenderer.invoke(IpcChannels.PERMISSION_EXPORT),
    permissionImport: (args: { json: string; mode?: 'merge' | 'replace' }): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.PERMISSION_IMPORT, args),

    // ClawHub 远程仓库 (registry): 检查更新 / 一键安装
    clawhubRegistryList: (baseUrl?: string): Promise<IpcResponse<any[]>> =>
      ipcRenderer.invoke(IpcChannels.CLAWHUB_REGISTRY_LIST, baseUrl),
    clawhubRegistryInstall: (entryId: string, baseUrl?: string): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.CLAWHUB_REGISTRY_INSTALL, entryId, baseUrl),

    // P1-08 模型评分
    modelRate: (args: any): Promise<IpcResponse<any>> => ipcRenderer.invoke(IpcChannels.MODEL_RATE, args),
    modelListRatings: (opts?: { modelId?: string }): Promise<IpcResponse<any[]>> =>
      ipcRenderer.invoke(IpcChannels.MODEL_LIST_RATINGS, opts || {}),
    modelGetStats: (): Promise<IpcResponse<any[]>> => ipcRenderer.invoke(IpcChannels.MODEL_GET_STATS),

    // P2-02 模型使用量
    modelUsageRecord: (args: { modelId: string; provider: string; tokens: number; cost: number }): Promise<IpcResponse<void>> =>
      ipcRenderer.invoke(IpcChannels.MODEL_USAGE_RECORD, args),
    modelUsageTop: (opts?: { n?: number; sortBy?: 'tokens' | 'cost' | 'calls' }): Promise<IpcResponse<any[]>> =>
      ipcRenderer.invoke(IpcChannels.MODEL_USAGE_TOP, opts || {}),
    modelUsageTotal: (): Promise<IpcResponse<any>> => ipcRenderer.invoke(IpcChannels.MODEL_USAGE_TOTAL),
    health: (channelId: string): Promise<IpcResponse<{ healthy: boolean; latencyMs?: number; error?: string; channelId: string }>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_HEALTH, channelId),
    send: (msg: { channelId: string; to: string; text?: string }): Promise<IpcResponse<{ channelId: string; to: string }>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_SEND, msg),
    pollerStatus: (): Promise<IpcResponse<{ running: boolean; offset: number; polls: number }>> =>
      ipcRenderer.invoke(IpcChannels.CHANNEL_POLLER_STATUS),
    permissionGrant: (args: { channelKind: string; userId: string }): Promise<IpcResponse<void>> =>
      ipcRenderer.invoke(IpcChannels.PERMISSION_GRANT, args),
    permissionRevoke: (args: { channelKind: string; userId: string }): Promise<IpcResponse<{ revoked: boolean }>> =>
      ipcRenderer.invoke(IpcChannels.PERMISSION_REVOKE, args)
};

// ========== Sandbox 档位配置（真实实现） ==========
// detect/run/preview/stop 四个 stub 方法已删除，档位配置是真实实现，保留：
export const sandbox = {
    /** M4.9：Codex 式砂箱档位 / 自动审查配置 */
    getApprovalConfig: (): Promise<IpcResponse<{
      tier: 'read-only' | 'workspace' | 'full'
      autoReview: boolean
      limits: { maxConcurrent: number; maxMemoryMB: number; maxChildProcesses: number; sampleIntervalMs: number }
      workspaceDirs?: string[]
    }>> => ipcRenderer.invoke(IpcChannels.SANDBOX_GET_APPROVAL_CONFIG),
    setApprovalConfig: (patch: {
      tier?: 'read-only' | 'workspace' | 'full'
      autoReview?: boolean
      limits?: Partial<{ maxConcurrent: number; maxMemoryMB: number; maxChildProcesses: number }>
      workspaceDirs?: string[]
    }): Promise<IpcResponse<{ tier: string; autoReview: boolean; workspaceDirs?: string[] }>> =>
      ipcRenderer.invoke(IpcChannels.SANDBOX_SET_APPROVAL_CONFIG, patch),

    /**
     * 网络请求归因（默认关闭）。
     * 【能力边界】只记录「哪个命令访问了哪个域名」，用于事后审计；
     * **不阻止**网络访问 —— 靠 HTTP(S)_PROXY 注入实现，可被 --noproxy/raw socket 绕过。
     * UI 必须把 note 展示出来，不能让用户以为这是网络管控。
     */
    getNetworkAttribution: (): Promise<IpcResponse<{
      enabled: boolean
      running: boolean
      port: number
      note: string
    }>> => ipcRenderer.invoke(IpcChannels.SANDBOX_GET_NETWORK_ATTRIBUTION),

    /** 切换网络归因；**重启后生效**（代理在 boot 阶段起，运行中切换会半生效） */
    setNetworkAttribution: (enabled: boolean): Promise<IpcResponse<{
      saved: boolean
      effectiveAfter: string
    }>> => ipcRenderer.invoke(IpcChannels.SANDBOX_SET_NETWORK_ATTRIBUTION, enabled)
};

// ========== 命令确认 (v3 #5 弹窗, #002-v3 步骤 2.6/2.7) ==========
// 主进程经 BrowserWindow.webContents.send('command:confirm-request') 推送,
// 渲染端 (Chat.vue 弹窗组件) 监听并回执。此处只暴露 IPC, 不暴露 UI 细节。
export const command = {
    /** 订阅确认请求; 返回 unsubscribe。 */
    onConfirmRequest: (callback: (req: {
      opId: string
      command: string
      args: string[]
      cwd?: string
      workspaceWarning?: string
      networkWarning?: string
      executionWarning?: string
    }) => void) => {
      const handler: IpcCallback = (_e, req) => callback(req);
      ipcRenderer.on(IpcChannels.COMMAND_CONFIRM_REQUEST, handler);
      return () => ipcRenderer.removeListener(IpcChannels.COMMAND_CONFIRM_REQUEST, handler);
    },
    /** 回执确认结果 (允许/拒绝)。 */
    replyConfirm: (opId: string, ok: boolean): void => {
      ipcRenderer.send(IpcChannels.COMMAND_CONFIRM_REPLY, { opId, ok });
    }
};
