/**
 * IPC 域:IM 公网回调中继入口配置(channel-webhook:*,6 个)
 *
 * 【承载】get / save-settings / set-channel / rotate-key / revoke-key / status。
 * 【口径】读侧只回 IMWebhookIngressView 脱敏视图(签名密钥 secret 不出主进程);
 * rotate-key 是唯一携新 secret 跨边界的通道(用户需据此配置厂商回调)。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 channelWebhookChannels(inc-127),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */
import { ipcMain } from 'electron'
import { IMWebhookConfigStore } from '../channel/IMWebhookConfigStore'
import { refreshChannels, getWebhookIngressStatus } from '../channel/bootstrap'
import { channelWebhookChannels } from './channelRegistry'
import type { ChannelKind } from '../channel/ChannelTypes'
import type { IpcContext } from './types'

function channelKind(value: unknown): ChannelKind {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('channelKind is required')
  }
  return value as ChannelKind
}

export function registerIMWebhookIpc(ctx: IpcContext): void {
  ipcMain.handle(channelWebhookChannels.get, () => {
    try {
      return {
        success: true,
        data: {
          config: IMWebhookConfigStore.getInstance().getRedactedConfig(),
          status: getWebhookIngressStatus(),
        },
      }
    } catch (error) {
      ctx.log.error('channel-webhook:get failed', error)
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle(channelWebhookChannels.saveSettings, async (
    _,
    settings: {
      enabled?: boolean
      host?: string
      port?: number
      basePath?: string
      tlsEnabled?: boolean
      tlsCertificatePath?: string | null
      tlsPrivateKeyPath?: string | null
      maxBodyBytes?: number
      clockSkewMs?: number
      replayWindowMs?: number
    },
  ) => {
    try {
      const config = await IMWebhookConfigStore.getInstance().updateServerSettings(
        settings ?? {},
      )
      await refreshChannels()
      return { success: true, data: config }
    } catch (error) {
      ctx.log.error('channel-webhook:save-settings failed', error)
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle(channelWebhookChannels.setChannel, async (
    _,
    args: { channelKind: string; enabled: boolean },
  ) => {
    try {
      await IMWebhookConfigStore.getInstance().setChannelEnabled(
        channelKind(args?.channelKind),
        args?.enabled === true,
      )
      await refreshChannels()
      return { success: true }
    } catch (error) {
      ctx.log.error('channel-webhook:set-channel failed', error)
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle(channelWebhookChannels.rotateKey, async (
    _,
    args: { channelKind: string; overlapMs?: number },
  ) => {
    try {
      const rotated = await IMWebhookConfigStore.getInstance().rotateKey(
        channelKind(args?.channelKind),
        args?.overlapMs,
      )
      await refreshChannels()
      return { success: true, data: rotated }
    } catch (error) {
      ctx.log.error('channel-webhook:rotate-key failed', error)
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle(channelWebhookChannels.revokeKey, async (
    _,
    args: { channelKind: string; keyId: string },
  ) => {
    try {
      if (typeof args?.keyId !== 'string' || !args.keyId.trim()) {
        return { success: false, error: 'keyId is required' }
      }
      const revoked = await IMWebhookConfigStore.getInstance().revokeKey(
        channelKind(args?.channelKind),
        args.keyId.trim(),
      )
      await refreshChannels()
      return { success: true, data: { revoked } }
    } catch (error) {
      ctx.log.error('channel-webhook:revoke-key failed', error)
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle(channelWebhookChannels.status, () => {
    try {
      return {
        success: true,
        data: {
          config: IMWebhookConfigStore.getInstance().getRedactedConfig(),
          status: getWebhookIngressStatus(),
        },
      }
    } catch (error) {
      return { success: false, error: String(error) }
    }
  })
}
