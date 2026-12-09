import { ipcMain } from 'electron'
import { IMWebhookConfigStore } from '../channel/IMWebhookConfigStore'
import { refreshChannels, getWebhookIngressStatus } from '../channel/bootstrap'
import type { ChannelKind } from '../channel/ChannelTypes'
import type { IpcContext } from './types'

function channelKind(value: unknown): ChannelKind {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('channelKind is required')
  }
  return value as ChannelKind
}

export function registerIMWebhookIpc(ctx: IpcContext): void {
  ipcMain.handle('channel-webhook:get', () => {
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

  ipcMain.handle('channel-webhook:save-settings', async (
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

  ipcMain.handle('channel-webhook:set-channel', async (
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

  ipcMain.handle('channel-webhook:rotate-key', async (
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

  ipcMain.handle('channel-webhook:revoke-key', async (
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

  ipcMain.handle('channel-webhook:status', () => {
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
