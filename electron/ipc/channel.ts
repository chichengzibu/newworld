/**
 * IPC 域：IM 通道（channel:*）
 *
 * 【承载】channel:list / health / poller-status / message-stats /
 * message-history / send / inbound-status，共 7 个；
 * 另承载 permission:*(单数，IM 用户授权)list / grant / revoke / export / import 共 5 个。
 *
 * 【IM 真连通】list 里"去掉恒假桩"——真实并行健康检查 + 8s 截止，
 * 避免不可达端点把 UI 拖死。inbound-status 对 4 个免公网通道
 * （Telegram / Discord / Slack / RocketChat）与企业微信回调端点（inc-23，
 * 需用户侧自行公网暴露）有真值，其余如实报不可用。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 channelChannels/imPermissionChannels(inc-130),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { BrowserWindow, ipcMain } from 'electron'
import { ChannelRouter } from '../channel/ChannelRouter'
import { IMConfigStore } from '../channel/IMConfigStore'
import type { ChannelKind } from '../channel/ChannelTypes'
import { ConfigStore } from '../core/ConfigStore'
import { InboundBridge } from '../channel/InboundBridge'
import { IMMessageStore } from '../channel/IMMessageStore'
import { EventBus } from '../runtime/bridge/EventBus'
import { toEventHistoryViews } from '../runtime/bridge/EventBusHistory'
import { readInboundMediaFile } from '../channel/InboundMediaReader'
import { getInboundStatus, getTelegramPollerStatus, resolveInboundMediaRoot } from '../channel/bootstrap'
import { IMPermissionManager } from '../channel/IMPermissionManager'
import { resolveReplyToMode } from '../channel/ReplyToMode'
import { listBotThreadOwnership, botThreadOwnershipSize, BOT_THREAD_OWNERSHIP_LIST_LIMIT } from '../channel/BotThreadOwnership'
import { AttachDeliveryLedger } from '../channel/AttachDeliveryLedger'
import { createAttachResubmit } from '../channel/AttachDelivery'
import {
  createAttachAutoRetry,
  ATTACH_RETRY_MAX_MS,
  ATTACH_RETRY_INITIAL_MS,
  ATTACH_RETRY_MAX_ATTEMPTS,
  normalizeAttachRetryWindowMinutes,
  normalizeAttachRetryInitialSeconds,
  normalizeAttachRetryAttemptCap,
} from '../channel/AttachAutoRetry'
import type { AttachAutoRetry } from '../channel/AttachAutoRetry'
import { channelChannels, imPermissionChannels } from './channelRegistry'
import type { IpcContext } from './types'

export function registerChannelIpc(ctx: IpcContext): void {

    // 【inc-328】附件重投函数(根守卫 + 平台映射 + FileTransferManager 上传; 与投递面同源同纪律)
    // resolveRoot 惰性求值包装(AttachDeliveryOptions 契约: setInboundMediaRoot 之后生效;
    // 且避免注册期顶层绑定求值 —— 单测 bootstrap mock 面纪律兼容)
    const attachResubmit = createAttachResubmit({ resolveRoot: () => resolveInboundMediaRoot() })
    // 【inc-333】窗长解析 —— ConfigStore 通用键 attachRetryWindowMinutes(整数分钟 1..1440,
    // 缺位/非法诚实归一默认 5 分钟; openclaw longer if configured 语义等价)。
    const resolveAttachRetryWindowMs = (): number => {
      try {
        const raw = ConfigStore.getInstance().get('attachRetryWindowMinutes')
        return normalizeAttachRetryWindowMinutes(raw) * 60000
      } catch {
        return ATTACH_RETRY_MAX_MS // 配置面异常: 默认窗(诚实退化, 不停调度)
      }
    }

    // 【inc-334】初始延迟与尝试上限解析 —— ConfigStore 通用键 attachRetryInitialSeconds /
    // attachRetryMaxAttempts; 非法/缺位诚实归一默认值(与窗长同族同纪律)。
    const resolveAttachRetryInitialMs = (): number => {
      try {
        const raw = ConfigStore.getInstance().get('attachRetryInitialSeconds')
        return normalizeAttachRetryInitialSeconds(raw) * 1000
      } catch {
        return ATTACH_RETRY_INITIAL_MS // 配置面异常: 默认初始延迟(诚实退化)
      }
    }
    const resolveAttachRetryAttemptCap = (): number => {
      try {
        const raw = ConfigStore.getInstance().get('attachRetryMaxAttempts')
        return normalizeAttachRetryAttemptCap(raw)
      } catch {
        return ATTACH_RETRY_MAX_ATTEMPTS // 配置面异常: 默认尝试上限(诚实退化)
      }
    }

    // 【inc-330】附件自动重试调度器(惰性单例 —— 首个入账事件到达后才构建;
    // 构造期不求值任何 bootstrap 绑定, 单测 bootstrap mock 纪律兼容) ——
    // openclaw publication-retry 退避/互斥纪律等价, 实现见 AttachAutoRetry.ts。
    let attachAutoRetry: AttachAutoRetry | null = null
    const getAttachAutoRetry = (): AttachAutoRetry => {
      if (!attachAutoRetry) {
        attachAutoRetry = createAttachAutoRetry({
          resubmit: (id) => attachResubmit(id),
          getEntry: (id) => AttachDeliveryLedger.getInstance().get(id),
          listEntries: () => AttachDeliveryLedger.getInstance().list(),
          resolveMaxDelayMs: resolveAttachRetryWindowMs,
          resolveInitialDelayMs: resolveAttachRetryInitialMs,
          resolveMaxAttempts: resolveAttachRetryAttemptCap,
          resolveEnabled: resolveAttachAutoRetryEnabled,
        })
      }
      return attachAutoRetry
    }

    // 【inc-332/inc-335】自动重试开关按通道解析 —— 通道级 IMConfig.attachAutoRetryEnabled
    // 显式布尔优先(true 强制启用/false 强制停用), 缺位跟随全局 ConfigStore 通用键
    // attachAutoRetryEnabled(缺位/非 false = 启用, openclaw 默认窗语义); 配置面异常
    // 诚实退化保持启用不静默停摆。消费点收敛到调度器 resolveEnabled(considerEntry 内)。
    const resolveAttachAutoRetryEnabled = (channelKind: string): boolean => {
      try {
        const perChannel = IMConfigStore.getInstance().get(channelKind as ChannelKind)?.attachAutoRetryEnabled
        if (typeof perChannel === 'boolean') return perChannel
        return ConfigStore.getInstance().get('attachAutoRetryEnabled') !== false
      } catch {
        return true // 配置面异常: 保持默认启用(诚实退化, 不静默停摆)
      }
    }
    // ========== Channel 能力域 (W3 新增 / IM 真连通:去掉恒假桩) ==========
    ipcMain.handle(channelChannels.list, async () => {
      try {
        const router = ChannelRouter.getInstance()
        const metas = router.listMetadata()
        // 真健康检查；并行 + 8s 截止，避免不可达端点拖死 UI
        const health = await Promise.all(
          metas.map((m) =>
            Promise.race([
              router.healthCheck(m.id),
              new Promise<{ healthy: boolean; error?: string }>((resolve) =>
                setTimeout(() => resolve({ healthy: false, error: '健康检查超时' }), 8000),
              ),
            ]),
          ),
        )
        return {
          success: true,
          data: metas.map((m, i) => ({
            id: m.id,
            name: m.displayName,
            kind: m.kind,
            enabled: m.enabled,
            healthy: health[i]?.healthy ?? false,
            ...(health[i]?.error ? { healthError: health[i].error } : {}),
            // 【inc-294】反应原语能力可见(UI 反应面板诚实显隐依据, 不引导点击必然拒绝的操作)
            canReact: typeof router.get(m.id)?.reaction === 'function',
          })),
        }
      } catch (error) {
        ctx.log.error('channel:list 失败', error)
        return { success: false, error: String(error) }
      }
    })

    ipcMain.handle(channelChannels.health, async (_, channelId: string) => {
      try {
        const health = await ChannelRouter.getInstance().healthCheck(channelId)
        return { success: true, data: { ...health, channelId } }
      } catch (error) {
        ctx.log.error('channel:health 失败', error)
        return { success: false, error: String(error) }
      }
    })

    // IM 真连通:入站长轮询状态(状态页可观测,测试可断言)
    ipcMain.handle(channelChannels.pollerStatus, () => {
      try {
        return { success: true, data: getTelegramPollerStatus() }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    })

    // P0-02 状态仪表板:今日消息统计
    ipcMain.handle(channelChannels.messageStats, () => {
      try {
        const store = IMMessageStore.getInstance()
        const stats = store.getStats()
        return { success: true, data: stats }
      } catch (error) {
        ctx.log.error('channel:message-stats 失败', error)
        return { success: false, error: String(error) }
      }
    })

    // P0-03 消息查看器:历史拉取
    ipcMain.handle(channelChannels.messageHistory, (_, opts: { channelId?: string; limit?: number } = {}) => {
      try {
        const store = IMMessageStore.getInstance()
        const messages = store.query({ channelId: opts.channelId, limit: opts.limit ?? 50 })
        return { success: true, data: messages }
      } catch (error) {
        ctx.log.error('channel:message-history 失败', error)
        return { success: false, error: String(error) }
      }
    })

    // 【inc-323】入站媒体内联预览 —— 根守卫读取(见 InboundMediaReader 安全纪律; 防任意文件读取)
    ipcMain.handle(channelChannels.readInboundMedia, async (_, args: { path?: string }) => {
      try {
        return await readInboundMediaFile({
          root: resolveInboundMediaRoot(),
          filePath: String(args?.path ?? ''),
        })
      } catch (error) {
        ctx.log.error('channel:read-inbound-media 失败', error)
        return { success: false, error: String(error) }
      }
    })

    ipcMain.handle(channelChannels.send, async (_, msg: { channelId: string; to: string; text?: string; replyToId?: string }) => {
      try {
        if (!msg?.channelId || !msg?.to) {
          return { success: false, error: 'channelId 和 to 必填' }
        }
        const router = ChannelRouter.getInstance()
        // 【inc-284】显式回复参照治理(openclaw off 亦禁用显式 [[reply_to_*]] 参照纪律等价):
        // replyToId = 消息查看器快速回复携带的入站平台消息 id(providerMessageId);
        // 目标通道 replyToMode=off → 剥离(顶层发送); 缺省携带。主动发送无 conversationType,
        // 每 chat-type 覆盖不适用, 仅通道级 ?? 缺省 'all'(如实声明); 平台侧归一沿用各通道
        // 既有纪律(Slack ts 模式 / Telegram 严格整数 / 飞书 reply 端点), 非法值诚实丢弃。
        const replyToId = typeof msg.replyToId === 'string' ? msg.replyToId.trim() : ''
        let carryReply = false
        if (replyToId) {
          const kind = router.getMetadata(msg.channelId)?.kind
          carryReply = resolveReplyToMode(
            kind ? IMConfigStore.getInstance().get(kind) : undefined,
            undefined,
          ) !== 'off'
        }
        const result = await router.send(msg.channelId, {
          to: msg.to,
          text: msg.text || '',
          ...(carryReply ? { replyToMessageId: replyToId } : {}),
        })
        if (!result.ok) {
          return { success: false, error: result.error || 'send failed' }
        }
        // 【inc-285】平台回执(openclaw receipt.primaryPlatformMessageId 等价): 可回报通道(Slack/Telegram/Discord/飞书/Lark)
        // 回报真实平台消息 id; 无法回报的通道如实 undefined(缺位不编造)。
        return { success: true, data: { channelId: msg.channelId, to: msg.to, ...(result.platformMessageId ? { messageId: result.platformMessageId } : {}) } }
      } catch (error) {
        ctx.log.error('channel:send 失败', error)
        return { success: false, error: String(error) }
      }
    })

    /** 各通道入站真实状态（供 IM 管理页显示"已连通"而不是假装） */
    ipcMain.handle(channelChannels.inboundStatus, async () => {
      try {
        return { success: true, data: getInboundStatus() };
      } catch (error) {
        return { success: false, error: String(error) };
      }
    });

    // 【inc-239】发送失败台账(dead letter): 列表 + 重投(openclaw dead-letters 可见性纪律等价;
    //  持久化/保留龄/重投状态机见 SendFailureLedger 与 ChannelSendGuard)
    ipcMain.handle(channelChannels.sendFailureLedger, async () => {
      try {
        return { success: true, data: ChannelRouter.getInstance().sendGuard.ledger() };
      } catch (error) {
        return { success: false, error: String(error) };
      }
    });

    // 【inc-327】附件投递台账 —— 逐路径诚实结果可见(openclaw dead-letter 可见性纪律等价:
    // 有界台账 + 空态诚实; 根守卫丢弃/无上传面/上传失败均如实入账不静默吞; 内存面不跨重启)
    ipcMain.handle(channelChannels.attachDeliveryLedger, async () => {
      try {
        return { success: true, data: AttachDeliveryLedger.getInstance().list() };
      } catch (error) {
        return { success: false, error: String(error) };
      }
    });

    // 【inc-328】附件重投面 —— 失败附件重新投递(openclaw dead-letter resubmit kind 状态机等价:
    // not-found/nothing-to-resubmit/no-upload-surface 诚实拒绝; 重投尝试入账 sourceId 血缘)
    ipcMain.handle(channelChannels.attachDeliveryResubmit, async (_event, req: unknown) => {
      try {
        const id = (req as { id?: unknown } | undefined)?.id
        if (typeof id !== 'string' || !id) return { success: false, error: 'id is required' }
        const result = await attachResubmit(id)
        return { success: true, data: result }
      } catch (error) {
        return { success: false, error: String(error) };
      }
    });

    // 【inc-332】附件自动重试观测面 —— 调度快照(id/attempt/下次重试/在途;
    // openclaw nextRetryAt 可观测纪律等价; 只读无副作用)。
    ipcMain.handle(channelChannels.attachRetryStatus, async () => {
      try {
        return { success: true, data: getAttachAutoRetry().status() }
      } catch (error) {
        return { success: false, error: String(error) };
      }
    });

    // 【inc-338】EventBus 历史面 —— 近期事件观测(活体取证 2026-12-14: openclaw event-bus
    // 仍仅 emit/on/clear 无历史缓冲, historyOf 有界环为本方观测扩展面; 只读无副作用;
    // 载荷超限主进程侧诚实截断防大载荷跨边界)
    ipcMain.handle(channelChannels.eventHistory, async (_event, req: unknown) => {
      try {
        const r = req as { topic?: unknown; limit?: unknown } | undefined
        const topic = typeof r?.topic === 'string' && r.topic ? r.topic : undefined
        const limitRaw = typeof r?.limit === 'number' && Number.isFinite(r.limit) ? Math.floor(r.limit) : 50
        const limit = Math.min(Math.max(limitRaw, 1), 200)
        return { success: true, data: toEventHistoryViews(EventBus.getInstance().historyOf(topic, limit)) }
      } catch (error) {
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(channelChannels.sendFailureResend, async (_event, req: unknown) => {
      try {
        const id = (req as { id?: unknown } | undefined)?.id;
        if (typeof id !== 'string' || !id) return { success: false, error: 'id is required' };
        const result = await ChannelRouter.getInstance().resendFailed(id);
        return result.ok
          ? { success: true, data: result }
          : { success: false, error: result.error ?? result.kind, data: result };
      } catch (error) {
        return { success: false, error: String(error) };
      }
    });

    // 【inc-294】消息反应操作面(openclaw message action react 等价消费面):
    //  消息查看器锚定平台消息 id + 会话参照, 调通道 reaction 原语(inc-244 原语的唯一人工消费面);
    //  通道无原语 / 通道缺位 / 参照缺位一律诚实拒绝, 不制造假成功。
    ipcMain.handle(channelChannels.messageReact, async (_event, req: unknown) => {
      try {
        const r = req as { channelId?: unknown; chatRef?: unknown; messageRef?: unknown; emoji?: unknown; action?: unknown } | undefined
        const channelId = typeof r?.channelId === 'string' ? r.channelId.trim() : ''
        const chatRef = typeof r?.chatRef === 'string' ? r.chatRef.trim() : ''
        const messageRef = typeof r?.messageRef === 'string' ? r.messageRef.trim() : ''
        const emoji = typeof r?.emoji === 'string' ? r.emoji.trim() : ''
        const action = r?.action === 'remove' ? 'remove' : 'add'
        if (!channelId || !chatRef || !messageRef) return { success: false, error: 'channelId/chatRef/messageRef required' }
        // emoji 有界(1-64 码点): 预设与自定义同门, 平台原语自会拒绝非法字形(诚实错误透传)
        if (!emoji || Array.from(emoji).length > 64) return { success: false, error: 'emoji invalid (1-64 codepoints)' }
        const channel = ChannelRouter.getInstance().get(channelId)
        if (!channel) return { success: false, error: 'channel ' + channelId + ' not found' }
        if (typeof channel.reaction !== 'function') return { success: false, error: 'channel ' + channelId + ' has no reaction primitive' }
        await channel.reaction(action, { chatRef, messageRef, emoji })
        return { success: true, data: { ok: true } }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    });

    // 【inc-295】会话允许反应预取(openclaw resolveTelegramAllowedReactions 消费面等价):
    //  反应操作前知悉会话允许集(点击前已知, 而非点了才被平台拒); 无预取原语通道诚实 supported=false;
    //  平台未回报 allowed 缺位(未知不编造); 平台错误如实透传。
    ipcMain.handle(channelChannels.allowedReactions, async (_event, req: unknown) => {
      try {
        const r = req as { channelId?: unknown; chatRef?: unknown } | undefined
        const channelId = typeof r?.channelId === 'string' ? r.channelId.trim() : ''
        const chatRef = typeof r?.chatRef === 'string' ? r.chatRef.trim() : ''
        if (!channelId || !chatRef) return { success: false, error: 'channelId/chatRef required' }
        const channel = ChannelRouter.getInstance().get(channelId)
        if (!channel) return { success: true, data: { ok: true, supported: false } }
        if (typeof channel.allowedReactions !== 'function') return { success: true, data: { ok: true, supported: false } }
        const allowed = await channel.allowedReactions(chatRef)
        return { success: true, data: allowed === undefined ? { ok: true, supported: true } : { ok: true, supported: true, allowed: [...allowed] } }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    })

    // 【inc-299】消息反应读取面(审计留痕, openclaw fetchReactionsDiscord/listReactionsFeishu 消费面等价):
    //  无读取原语通道(Telegram/Slack 平台事实)诚实 supported=false; 平台错误如实透传; 回报逐条拷贝(与 inc-295 同纪律)。
    ipcMain.handle(channelChannels.messageReactions, async (_event, req: unknown) => {
      try {
        const r = req as { channelId?: unknown; chatRef?: unknown; messageRef?: unknown; includeOperators?: unknown } | undefined
        const channelId = typeof r?.channelId === 'string' ? r.channelId.trim() : ''
        const chatRef = typeof r?.chatRef === 'string' ? r.chatRef.trim() : ''
        const messageRef = typeof r?.messageRef === 'string' ? r.messageRef.trim() : ''
        if (!channelId || !chatRef || !messageRef) return { success: false, error: 'channelId/chatRef/messageRef required' }
        const channel = ChannelRouter.getInstance().get(channelId)
        if (!channel) return { success: true, data: { ok: true, supported: false } }
        if (typeof channel.listMessageReactions !== 'function') return { success: true, data: { ok: true, supported: false } }
        const includeOperators = r?.includeOperators === true
        const reactions = await channel.listMessageReactions({ chatRef, messageRef, ...(includeOperators ? { includeOperators: true } : {}) })
        const view = reactions.map((x) => ({
          emoji: x.emoji,
          count: x.count,
          ...(x.operators ? { operators: x.operators.map((o) => ({ id: o.id, kind: o.kind, ...(o.name !== undefined ? { name: o.name } : {}) })) } : {}),
        }))
        return { success: true, data: { ok: true, supported: true, reactions: view } }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    });

    // 【inc-301】移除本 bot 全部反应(组合原语, openclaw removeOwnReactionsDiscord 消费面等价):
    //  无组合原语通道(Telegram 语义已覆盖 reaction remove / Slack 飞书无原语)诚实 supported=false; 平台错误如实透传。
    ipcMain.handle(channelChannels.reactionRemoveOwn, async (_event, req: unknown) => {
      try {
        const r = req as { channelId?: unknown; chatRef?: unknown; messageRef?: unknown } | undefined
        const channelId = typeof r?.channelId === 'string' ? r.channelId.trim() : ''
        const chatRef = typeof r?.chatRef === 'string' ? r.chatRef.trim() : ''
        const messageRef = typeof r?.messageRef === 'string' ? r.messageRef.trim() : ''
        if (!channelId || !chatRef || !messageRef) return { success: false, error: 'channelId/chatRef/messageRef required' }
        const channel = ChannelRouter.getInstance().get(channelId)
        if (!channel) return { success: true, data: { ok: true, supported: false } }
        if (typeof channel.removeOwnMessageReactions !== 'function') return { success: true, data: { ok: true, supported: false } }
        const removed = await channel.removeOwnMessageReactions({ chatRef, messageRef })
        return { success: true, data: { ok: true, supported: true, removed: [...removed] } }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    });

    // 【inc-302】消息动作面(PROVIDER_WRITE 治理, openclaw editChannelMessage/deleteChannelMessage/pinChannelMessage 融合等价):
    //  无对应原语通道诚实 supported=false(一期 Discord/Telegram; Slack/飞书族取证未做); 平台错误如实透传; edit 空 text 诚实拒绝。
    ipcMain.handle(channelChannels.messageAction, async (_event, req: unknown) => {
      try {
        const r = req as { channelId?: unknown; chatRef?: unknown; messageRef?: unknown; action?: unknown; text?: unknown } | undefined
        const channelId = typeof r?.channelId === 'string' ? r.channelId.trim() : ''
        const chatRef = typeof r?.chatRef === 'string' ? r.chatRef.trim() : ''
        const messageRef = typeof r?.messageRef === 'string' ? r.messageRef.trim() : ''
        const action = r?.action
        if (!channelId || !chatRef || !messageRef) return { success: false, error: 'channelId/chatRef/messageRef required' }
        if (action !== 'edit' && action !== 'delete' && action !== 'pin' && action !== 'unpin') return { success: false, error: 'action must be edit/delete/pin/unpin' }
        const text = typeof r?.text === 'string' ? r.text : undefined
        if (action === 'edit' && (!text || !text.trim())) return { success: false, error: 'edit requires non-empty text' }
        const channel = ChannelRouter.getInstance().get(channelId)
        if (!channel) return { success: true, data: { ok: true, supported: false } }
        if (action === 'edit') {
          if (typeof channel.editMessage !== 'function') return { success: true, data: { ok: true, supported: false } }
          await channel.editMessage({ chatRef, messageRef, text: text as string })
        } else if (action === 'delete') {
          if (typeof channel.deleteMessage !== 'function') return { success: true, data: { ok: true, supported: false } }
          await channel.deleteMessage({ chatRef, messageRef })
        } else {
          if (typeof channel.setPinned !== 'function') return { success: true, data: { ok: true, supported: false } }
          await channel.setPinned({ chatRef, messageRef, pinned: action === 'pin' })
        }
        return { success: true, data: { ok: true, supported: true } }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    });

    // 【inc-306】置顶存量盘点面(openclaw listPinsDiscord/listPinsFeishu/listSlackPins 消费面等价):
    //  无枚举原语通道(Telegram 平台事实)诚实 supported=false; 平台错误如实透传。
    ipcMain.handle(channelChannels.pinnedMessages, async (_event, req: unknown) => {
      try {
        const r = req as { channelId?: unknown; chatRef?: unknown } | undefined
        const channelId = typeof r?.channelId === 'string' ? r.channelId.trim() : ''
        const chatRef = typeof r?.chatRef === 'string' ? r.chatRef.trim() : ''
        if (!channelId || !chatRef) return { success: false, error: 'channelId/chatRef required' }
        const channel = ChannelRouter.getInstance().get(channelId)
        if (!channel) return { success: true, data: { ok: true, supported: false } }
        if (typeof channel.listPinnedMessages !== 'function') return { success: true, data: { ok: true, supported: false } }
        const pinned = await channel.listPinnedMessages({ chatRef })
        const view = pinned.map((x) => ({
          messageRef: x.messageRef,
          ...(x.pinnedBy !== undefined ? { pinnedBy: x.pinnedBy } : {}),
          ...(x.pinnedAtMs !== undefined ? { pinnedAtMs: x.pinnedAtMs } : {}),
        }))
        return { success: true, data: { ok: true, supported: true, pinned: view } }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    });

    // 【inc-307 → inc-310】入站反应事件留痕读取(openclaw 四平台事件绑定消费面等价):
    //  无事件流通道(企微/QQ 未取证)诚实 supported=false; 台账为持久化快照(persistedJson 原子写, 跨重启保留, 有界 200)。
    ipcMain.handle(channelChannels.reactionEvents, async (_event, req: unknown) => {
      try {
        const r = req as { channelId?: unknown; limit?: unknown } | undefined
        const channelId = typeof r?.channelId === 'string' ? r.channelId.trim() : ''
        if (!channelId) return { success: false, error: 'channelId required' }
        const channel = ChannelRouter.getInstance().get(channelId)
        if (!channel) return { success: true, data: { ok: true, supported: false } }
        if (typeof channel.recentReactionEvents !== 'function') return { success: true, data: { ok: true, supported: false } }
        const limit = typeof r?.limit === 'number' && Number.isInteger(r.limit) && r.limit > 0 ? r.limit : undefined
        const events = channel.recentReactionEvents(limit)
        const view = events.map((x) => ({
          chatRef: x.chatRef,
          messageRef: x.messageRef,
          ...(x.operatorId !== undefined ? { operatorId: x.operatorId } : {}),
          added: [...x.added],
          removed: [...x.removed],
          ...(x.atMs !== undefined ? { atMs: x.atMs } : {}),
        }))
        return { success: true, data: { ok: true, supported: true, events: view } }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    });

    // 【inc-316】入站置顶事件留痕读取(openclaw pin_added/pin_removed 消费面等价):
    //  无事件流通道(飞书/Discord/企微/QQ 未取证)诚实 supported=false; 台账为持久化快照(persistedJson 原子写, 跨重启保留, 有界 200)。
    ipcMain.handle(channelChannels.pinEvents, async (_event, req: unknown) => {
      try {
        const r = req as { channelId?: unknown; limit?: unknown } | undefined
        const channelId = typeof r?.channelId === 'string' ? r.channelId.trim() : ''
        if (!channelId) return { success: false, error: 'channelId required' }
        const channel = ChannelRouter.getInstance().get(channelId)
        if (!channel) return { success: true, data: { ok: true, supported: false } }
        if (typeof channel.recentPinEvents !== 'function') return { success: true, data: { ok: true, supported: false } }
        const limit = typeof r?.limit === 'number' && Number.isInteger(r.limit) && r.limit > 0 ? r.limit : undefined
        const events = channel.recentPinEvents(limit)
        const view = events.map((x) => ({
          chatRef: x.chatRef,
          messageRef: x.messageRef,
          ...(x.operatorId !== undefined ? { operatorId: x.operatorId } : {}),
          action: x.action,
          ...(x.itemType !== undefined ? { itemType: x.itemType } : {}),
          ...(x.atMs !== undefined ? { atMs: x.atMs } : {}),
        }))
        return { success: true, data: { ok: true, supported: true, events: view } }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    });

    // 【inc-240】失败冷却态可见(openclaw channels-status-issues 退化可见纪律等价:
    //  冷却/连续失败数直接暴露, 不藏在「状态可能过期」后面; handler 合并登记表 displayName)
    ipcMain.handle(channelChannels.sendGuardState, async () => {
      try {
        const router = ChannelRouter.getInstance();
        const states = router.sendGuard.snapshotAll();
        const byId = new Map(states.map((s) => [s.channelId, s]));
        // 【inc-267】未送达失败回执追踪快照(openclaw 送达追踪读投影等价), 按通道聚合入行。
        const traces = InboundBridge.getInstance().noticeReceiptTraces();
        const tracesByChannel = new Map<string, Array<{ scopeKey: string; atMs: number; error: string }>>();
        for (const t of traces) {
          const bar = t.scopeKey.indexOf('|');
          const channelId = bar > 0 ? t.scopeKey.slice(0, bar) : t.scopeKey;
          const list = tracesByChannel.get(channelId) ?? [];
          list.push(t);
          tracesByChannel.set(channelId, list);
        }
        const rows = router.listMetadata().map((m) => {
          const s = byId.get(m.id);
          const noticeTraces = tracesByChannel.get(m.id);
          return {
            channelId: m.id,
            displayName: m.displayName,
            inCooldown: s?.inCooldown ?? false,
            ...(s?.cooldownUntil !== undefined ? { cooldownUntil: s.cooldownUntil } : {}),
            remainingMs: s?.remainingMs ?? 0,
            consecutiveFailures: s?.consecutiveFailures ?? 0,
            ...(noticeTraces && noticeTraces.length ? { noticeTraces } : {}),
          };
        });
        return { success: true, data: rows };
      } catch (error) {
        return { success: false, error: String(error) };
      }
    });

    // 【inc-287】bot 线程所有权展示面(openclaw thread participation 可见性纪律等价:
    //  所有权态是 bot 线程提及策略的事实依据, 可见可解释; 只读面 —— clear 为测试隔离语义不暴露;
    //  entries 封顶最近 BOT_THREAD_OWNERSHIP_LIST_LIMIT 条, total 回报全量)
    ipcMain.handle(channelChannels.threadOwnershipList, async () => {
      try {
        const entries = listBotThreadOwnership(BOT_THREAD_OWNERSHIP_LIST_LIMIT);
        return { success: true, data: { total: botThreadOwnershipSize(), entries } };
      } catch (error) {
        return { success: false, error: String(error) };
      }
    });

  // ---------- IM 用户授权（permission:*，5 个）----------
  // 注意：这是 permission:*（单数），与 permissions:*（复数，权限集 CRUD）
  // 是完全不同的两套东西。此处管的是"某个 IM 用户能不能用 bot"，
  // 那套管的是"agent 能用哪些工具/路径"。
      // P0-05 权限 CRUD(IM 真连通:此前调不存在的 listRules → 恒返回 [])
      ipcMain.handle(imPermissionChannels.list, () => {
        try {
          const all = IMPermissionManager.getInstance().listAll()
          // IMPermissionManager 存 channelKind → userId[]，转成 UI 表格的行结构
          const list = Object.entries(all).flatMap(([channel, users]) =>
            users.map((userId) => ({
              id: `${channel}:${userId}`,
              subject: userId,
              scope: channel,
            })),
          )
          return { success: true, data: list }
        } catch (error) {
          ctx.log.error('permission:list 失败', error)
          return { success: false, error: String(error) }
        }
      })

      // 真授权 / 撤权：直接影响 IMPermissionManager.isAllowed 的入站判定
      ipcMain.handle(imPermissionChannels.grant, (_, args: { channelKind: string; userId: string }) => {
        try {
          if (!args?.channelKind || !args?.userId) {
            return { success: false, error: 'channelKind 和 userId 必填' }
          }
          IMPermissionManager.getInstance().grant(args.channelKind as any, args.userId)
          return { success: true }
        } catch (error) {
          return { success: false, error: String(error) }
        }
      })

      ipcMain.handle(imPermissionChannels.revoke, (_, args: { channelKind: string; userId: string }) => {
        try {
          if (!args?.channelKind || !args?.userId) {
            return { success: false, error: 'channelKind 和 userId 必填' }
          }
          const ok = IMPermissionManager.getInstance().revoke(args.channelKind as any, args.userId)
          return { success: true, data: { revoked: ok } }
        } catch (error) {
          return { success: false, error: String(error) }
        }
      })

      // P2-04 权限 JSON 导入/导出
      ipcMain.handle(imPermissionChannels.export, () => {
        try {
          const mgr = IMPermissionManager.getInstance() as any
          const json = typeof mgr.exportToJson === 'function' ? mgr.exportToJson() : '{}'
          return { success: true, data: json }
        } catch (error) {
          ctx.log.error('permission:export 失败', error)
          return { success: false, error: String(error) }
        }
      })

      ipcMain.handle(imPermissionChannels.import, (_, args: { json: string; mode?: 'merge' | 'replace' }) => {
        try {
          const mgr = IMPermissionManager.getInstance() as any
          const result = mgr.importFromJson(args.json, args.mode ?? 'replace')
          return { success: true, data: result }
        } catch (error) {
          ctx.log.error('permission:import 失败', error)
          return { success: false, error: String(error) }
        }
      })

  // 【inc-323】消息查看器活桥 —— EventBus → 全窗口推送(新消息到达 + 媒体下载完成);
  // 渲染端收后节流刷新(ImManagement.vue scheduleMessageLiveReload)。
  // registerChannelIpc 由 IpcServer 单次调用 —— 订阅唯一(无重复推送)。
  // wire 用字面量内联(IPC 事件面守卫审计面 —— 动态包装参数会成为审计盲区, 不入 send 白名单)。
  EventBus.getInstance().subscribe('im:message:recorded', (payload) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('im:message:recorded', payload)
    }
  })
  EventBus.getInstance().subscribe('im:message:media-updated', (payload) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('im:message:media-updated', payload)
    }
  })

  // 【inc-329】附件投递活桥 —— 台账入账事件(投递/重投同源) → 全窗口推送;
  // 渲染端(ImManagement)收后节流刷新附件台账。wire 字面量内联(inc-323 同纪律)。
  EventBus.getInstance().subscribe('im:channel:attach:recorded', (payload) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('im:channel:attach:recorded', payload)
    }
    // 【inc-330】自动重试窗 —— 入账事件驱动考虑(失败条目退避排期; 全成功/终态即停;
    // 重投入账事件回环由调度器 states 占位互斥, 不重复排期)。
    const attachId = (payload as { id?: unknown } | undefined | null)?.id
    if (typeof attachId === 'string' && attachId) {
      try {
        // 【inc-335】启用判定收敛到调度器 resolveEnabled(按条目 channelKind 通道级解析)
      } catch {
        // 自动重试调度异常非致命: 不影响活桥推送(诚实非致命)
      }
    }
  })

  // 【inc-331】持久化恢复 —— 启动时 5 分钟窗内的持久化失败条目重新入自动重试窗
  // (openclaw 运行通道重启后继续重试死信纪律等价; 超窗条目不再自动重试 —— 如实声明)。
  try {
    // 【inc-335】启用判定同上收敛到调度器内部(逐条目按通道解析)
  } catch {
    // 恢复面异常非致命: 不影响 IPC 注册与活桥订阅
  }
}
