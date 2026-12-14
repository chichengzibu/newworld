/**
 * New World - IM 文件传输
 *
 * 平台差异收在本类内；所有平台执行真实网络上传，并在发送消息成功后才
 * 返回 ok:true。`stub` 保留为兼容字段，真实路径恒为 false。
 */

import { LogManager } from '../core/LogManager'
import { IMConfigStore, type IMConfig } from './IMConfigStore'
import {
  resolveOutboundMediaKind,
  FEISHU_MAX_IMAGE_UPLOAD_BYTES,
  FEISHU_TRANSCODABLE_AUDIO_EXTS,
  FEISHU_VOICE_FILE_NAME,
} from './FeishuOutboundMedia'
import {
  extractVideoCoverFrame,
  MEDIA_FFMPEG_MAX_AUDIO_DURATION_SECS,
  probeMediaDurationMs,
  transcodeAudioToOpus,
} from '../core/media/FfmpegMedia'
import { isRemoteMediaUrl, loadRemoteMedia } from '../core/media/RemoteMedia'
import * as fs from 'node:fs'
import * as path from 'node:path'

export type SupportedUploadPlatform =
  | 'im-feishu'
  | 'im-dingtalk'
  | 'im-wechat-work'
  | 'im-telegram'
  | 'im-slack'
  | 'im-discord'

export interface UploadArgs {
  platform: SupportedUploadPlatform
  /**
   * 本地文件路径(与 mediaUrl 二选一, 【inc-341】口径统一):
   * 非空 → 本地面(既有纪律); 空串且 mediaUrl 非空 → 远程下载面;
   * 两者皆空 → 诚实报错。
   */
  filePath: string
  /**
   * 【inc-341】远程媒体 URL(http/https; openclaw sendMediaFeishu mediaUrl 等价):
   * filePath 为空时流式下载至唯一临时目录后走既有管线
   * (协议守卫/字节上限/超时见 RemoteMedia 内核)。
   */
  mediaUrl?: string
  channelId: string
  targetUserId: string
  apiBaseUrl?: string
  accessToken?: string
  onProgress?: (percent: number) => void
}

export interface UploadResult {
  ok: boolean
  platform: SupportedUploadPlatform
  messageId?: string
  fileId?: string
  durationMs: number
  fileSize: number
  error?: string
  /** true 仅保留给历史调用方；当前实现真实上传时恒为 false */
  stub: boolean
}

const PLATFORM_LIMITS: Record<SupportedUploadPlatform, number> = {
  'im-feishu': 30 * 1024 * 1024,
  'im-dingtalk': 20 * 1024 * 1024,
  'im-wechat-work': 20 * 1024 * 1024,
  'im-telegram': 50 * 1024 * 1024,
  'im-slack': 1024 * 1024 * 1024,
  'im-discord': 25 * 1024 * 1024,
}

const DEFAULT_BASE_URLS: Record<SupportedUploadPlatform, string> = {
  'im-feishu': 'https://open.feishu.cn',
  'im-dingtalk': 'https://oapi.dingtalk.com',
  'im-wechat-work': 'https://qyapi.weixin.qq.com',
  'im-telegram': 'https://api.telegram.org',
  'im-slack': 'https://slack.com/api',
  'im-discord': 'https://discord.com/api/v10',
}

/** 【inc-341】远程媒体临时目录尽力清理(失败仅系统临时目录残留, 不影响发送结果) */
function removeRemoteMediaDirQuietly(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    // 尽力清理: 失败仅系统临时目录残留
  }
}

interface UploadOutcome {
  messageId?: string
  fileId?: string
}

/**
 * 【inc-339】文件头部字节尽力读取 —— 供 isOggOpusAudio 容器嗅探。
 * 读取失败返回 undefined, 路由诚实退化为纯扩展名口径。
 * (openclaw 嗅探全量缓冲; 此处仅读前 64KB, 偏离如实写入调研报告。)
 */
function readMediaHeadBytes(filePath: string, maxBytes: number): Buffer | undefined {
  let handle: number | undefined
  try {
    handle = fs.openSync(filePath, 'r')
    const buffer = Buffer.alloc(maxBytes)
    const bytesRead = fs.readSync(handle, buffer, 0, maxBytes, 0)
    return bytesRead > 0 ? buffer.subarray(0, bytesRead) : undefined
  } catch {
    return undefined
  } finally {
    if (handle !== undefined) {
      try {
        fs.closeSync(handle)
      } catch {
        // 尽力关闭: 失败仅影响本次探测, 不影响发送结果
      }
    }
  }
}

class ImTokenError extends Error {}

export class FileTransferManager {
  private static instance: FileTransferManager
  private log = LogManager.getInstance()

  private constructor() {}

  public static getInstance(): FileTransferManager {
    if (!FileTransferManager.instance) FileTransferManager.instance = new FileTransferManager()
    return FileTransferManager.instance
  }

  getMaxFileSize(platform: SupportedUploadPlatform): number {
    return PLATFORM_LIMITS[platform] ?? 0
  }

  async uploadToIM(args: UploadArgs): Promise<UploadResult> {
    const start = Date.now()
    if (!(args.platform in PLATFORM_LIMITS)) {
      return this.failure(args, start, 0, `unsupported platform: ${args.platform}`)
    }
    // 【inc-341】媒体源解析(openclaw sendMediaFeishu mediaUrl 分支等价):
    // filePath 非空 → 本地面(既有纪律); 空 + mediaUrl → 流式下载至唯一临时目录
    // 后走既有管线(临时目录 finally 清理); 两者皆空/协议不符/下载失败 →
    // ok:false 诚实回报(不抛)。
    const filePathText = typeof args.filePath === 'string' ? args.filePath.trim() : ''
    let effectiveArgs = args
    let remoteMediaDir: string | undefined
    if (!filePathText) {
      const mediaUrlText = typeof args.mediaUrl === 'string' ? args.mediaUrl.trim() : ''
      if (!mediaUrlText) {
        return this.failure(args, start, 0, 'attachment source required: filePath or mediaUrl')
      }
      if (!isRemoteMediaUrl(mediaUrlText)) {
        return this.failure(
          args,
          start,
          0,
          `unsupported remote media url (http/https only): ${mediaUrlText}`,
        )
      }
      try {
        const loaded = await loadRemoteMedia({
          url: mediaUrlText,
          maxBytes: PLATFORM_LIMITS[args.platform],
        })
        remoteMediaDir = path.dirname(loaded.filePath)
        effectiveArgs = { ...args, filePath: loaded.filePath }
      } catch (error) {
        return this.failure(args, start, 0, this.errorText(error))
      }
    }
    try {
      return await this.uploadWithResolvedSource(effectiveArgs, start)
    } finally {
      if (remoteMediaDir !== undefined) {
        removeRemoteMediaDirQuietly(remoteMediaDir)
      }
    }
  }

  /**
   * 【inc-341】既有上传管线原样抽出(本地面/远程下载面统一于 filePath);
   * 行为与 inc-341 前 uploadToIM 主体完全同构。
   */
  private async uploadWithResolvedSource(args: UploadArgs, start: number): Promise<UploadResult> {
    if (!fs.existsSync(args.filePath)) {
      return this.failure(args, start, 0, `file not found: ${args.filePath}`)
    }

    const stat = fs.statSync(args.filePath)
    if (!stat.isFile()) {
      return this.failure(args, start, 0, `not a file: ${args.filePath}`)
    }
    const maxSize = PLATFORM_LIMITS[args.platform]
    if (stat.size > maxSize) {
      return this.failure(
        args,
        start,
        stat.size,
        `file too large: ${stat.size} bytes > ${maxSize} limit for ${args.platform}`,
      )
    }

    const baseUrl = this.resolveBaseUrl(args.platform, args.apiBaseUrl)
    const config = IMConfigStore.getInstance().get(args.platform)
    args.onProgress?.(1)

    try {
      let outcome: UploadOutcome
      switch (args.platform) {
        case 'im-telegram':
          outcome = await this.uploadTelegram(args, config, baseUrl)
          break
        case 'im-discord':
          outcome = await this.uploadDiscord(args, config, baseUrl)
          break
        case 'im-slack':
          outcome = await this.uploadSlack(args, config, baseUrl)
          break
        case 'im-feishu':
          outcome = await this.uploadFeishu(args, config, baseUrl)
          break
        case 'im-dingtalk':
          outcome = await this.uploadDingTalk(args, config, baseUrl)
          break
        case 'im-wechat-work':
          outcome = await this.uploadWechatWork(args, config, baseUrl)
          break
      }
      args.onProgress?.(100)
      this.log.info(
        `FileTransferManager: ${path.basename(args.filePath)} (${stat.size}B) → ${args.platform}`,
      )
      return {
        ok: true,
        platform: args.platform,
        messageId: outcome.messageId,
        fileId: outcome.fileId,
        durationMs: Date.now() - start,
        fileSize: stat.size,
        stub: false,
      }
    } catch (error) {
      return this.failure(args, start, stat.size, this.errorText(error))
    }
  }

  listSupportedPlatforms(): SupportedUploadPlatform[] {
    return Object.keys(PLATFORM_LIMITS) as SupportedUploadPlatform[]
  }

  private async uploadTelegram(
    args: UploadArgs,
    config: IMConfig | undefined,
    baseUrl: string,
  ): Promise<UploadOutcome> {
    const token = this.requiredToken(
      args.accessToken ?? config?.botToken ?? config?.accessToken,
      args.platform,
    )
    const form = await this.fileForm(args.filePath)
    form.set('chat_id', args.channelId || args.targetUserId)
    const response = await this.request(`${baseUrl}/bot${token}/sendDocument`, {
      method: 'POST',
      body: form,
    })
    const data = await this.json<{
      ok?: boolean
      description?: string
      result?: { message_id?: number; document?: { file_id?: string } }
    }>(response)
    if (!data.ok) throw new Error(data.description || 'Telegram sendDocument failed')
    args.onProgress?.(80)
    return {
      messageId: data.result?.message_id != null ? String(data.result.message_id) : undefined,
      fileId: data.result?.document?.file_id,
    }
  }

  private async uploadDiscord(
    args: UploadArgs,
    config: IMConfig | undefined,
    baseUrl: string,
  ): Promise<UploadOutcome> {
    const token = this.requiredToken(
      args.accessToken ?? config?.botToken ?? config?.accessToken,
      args.platform,
    )
    const channelId = args.channelId || args.targetUserId
    if (!channelId) throw new Error('Discord upload requires channelId')
    const form = await this.fileForm(args.filePath, 'files[0]')
    const response = await this.request(
      `${baseUrl}/channels/${encodeURIComponent(channelId)}/messages`,
      {
        method: 'POST',
        headers: { Authorization: `Bot ${token}` },
        body: form,
      },
    )
    const data = await this.json<{
      id?: string
      message?: string
      attachments?: Array<{ id?: string }>
    }>(response)
    args.onProgress?.(85)
    return {
      messageId: data.id,
      fileId: data.attachments?.[0]?.id,
    }
  }

  private async uploadSlack(
    args: UploadArgs,
    config: IMConfig | undefined,
    baseUrl: string,
  ): Promise<UploadOutcome> {
    const token = this.requiredToken(
      args.accessToken ?? config?.botToken ?? config?.accessToken,
      args.platform,
    )
    const stat = fs.statSync(args.filePath)
    const filename = path.basename(args.filePath)
    const auth = { Authorization: `Bearer ${token}` }
    const query = new URLSearchParams({ filename, length: String(stat.size) })
    const urlResponse = await this.request(
      `${baseUrl}/files.getUploadURLExternal?${query.toString()}`,
      { method: 'GET', headers: auth },
    )
    const urlData = await this.json<{
      ok?: boolean
      error?: string
      upload_url?: string
      file_id?: string
    }>(urlResponse)
    if (!urlData.ok || !urlData.upload_url || !urlData.file_id) {
      throw new Error(urlData.error || 'Slack getUploadURLExternal failed')
    }

    const form = await this.fileForm(args.filePath)
    const uploadResponse = await this.request(urlData.upload_url, {
      method: 'POST',
      body: form,
    })
    await this.assertHttpOk(uploadResponse, 'Slack upload')
    args.onProgress?.(70)

    const completeResponse = await this.request(`${baseUrl}/files.completeUploadExternal`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        files: [{ id: urlData.file_id, title: filename }],
        ...(args.channelId ? { channel_id: args.channelId } : {}),
      }),
    })
    const complete = await this.json<{
      ok?: boolean
      error?: string
      files?: Array<{ id?: string }>
    }>(completeResponse)
    if (!complete.ok) throw new Error(complete.error || 'Slack completeUploadExternal failed')
    args.onProgress?.(90)
    return {
      fileId: complete.files?.[0]?.id ?? urlData.file_id,
      messageId: complete.files?.[0]?.id ?? urlData.file_id,
    }
  }

  private async uploadFeishu(
    args: UploadArgs,
    config: IMConfig | undefined,
    baseUrl: string,
  ): Promise<UploadOutcome> {
    // 【inc-325/inc-339】出站媒体种类路由(openclaw sendMediaFeishu resolveFeishuOutboundMediaKind 等价):
    // 图片走 im/v1/images + image_key 内联图泡; 文档带飞书预览 file_type; 其余照旧 stream。
    // 【inc-339】容器嗅探: 文件头部字节经 isOggOpusAudio; 原生 ogg/opus 恒走语音气泡(无需门控)。
    let kind = resolveOutboundMediaKind({
      fileName: path.basename(args.filePath),
      buffer: readMediaHeadBytes(args.filePath, 64 * 1024),
    })
    if (kind.msgType === 'image') {
      return this.uploadFeishuImage(args, config, baseUrl)
    }
    // 【inc-339】语音气泡意图门控(openclaw audioAsVoice 等价): 非原生 Opus 音频经本地
    // ffmpeg 转码为 opus; 转码失败/ffmpeg 缺位 → warn + 诚实降级文件发送, 不静默。
    let effectivePath = args.filePath
    let effectiveName = path.basename(args.filePath)
    let tempTranscoded: string | undefined
    const audioExt = path.extname(args.filePath).toLowerCase()
    if (
      config?.audioAsVoice === true &&
      kind.msgType !== 'audio' &&
      FEISHU_TRANSCODABLE_AUDIO_EXTS.has(audioExt)
    ) {
      try {
        tempTranscoded = await transcodeAudioToOpus({
          inputPath: args.filePath,
          maxDurationSeconds: MEDIA_FFMPEG_MAX_AUDIO_DURATION_SECS,
        })
        // 转码产物头部重走同一路由(单一代码路径; ffmpeg -f opus 产物必然命中 audio 分支)
        kind = resolveOutboundMediaKind({
          fileName: FEISHU_VOICE_FILE_NAME,
          buffer: readMediaHeadBytes(tempTranscoded, 64 * 1024),
        })
        effectivePath = tempTranscoded
        effectiveName = FEISHU_VOICE_FILE_NAME
      } catch (error) {
        this.log.warn('[FileTransfer] 音频转 opus 失败, 诚实降级为文件发送', error)
      }
    }
    // 【inc-339/inc-340】语音气泡与视频时长探测(openclaw durationMs 纪律:
    // audio|media 上传时携带; 探测失败/缺位 → undefined 诚实缺位)。
    const voiceDurationMs =
      kind.msgType === 'audio' || kind.msgType === 'media'
        ? await probeMediaDurationMs({ filePath: effectivePath })
        : undefined
    // 【inc-340】视频封面(openclaw prepareVideoCover 等价): msg_type media 携 image_key 封面;
    // 封面提取失败/ffmpeg 缺位 → warn + 诚实降级: 按文件发送(openclaw media && !imageKey → file 纪律等价)。
    let coverImageKey: string | undefined
    let coverTempPath: string | undefined
    if (kind.msgType === 'media') {
      try {
        coverTempPath = await extractVideoCoverFrame({
          inputPath: effectivePath,
          maxBytes: FEISHU_MAX_IMAGE_UPLOAD_BYTES,
        })
        const coverStat = fs.statSync(coverTempPath)
        if (coverStat.size <= 0 || coverStat.size > FEISHU_MAX_IMAGE_UPLOAD_BYTES) {
          throw new Error(`video cover size invalid: ${coverStat.size} bytes`)
        }
        coverImageKey = await this.uploadFeishuImageKey(args, coverTempPath, config, baseUrl)
      } catch (error) {
        this.log.warn('[FileTransfer] 视频封面不可用, 诚实降级为文件发送', error)
        coverImageKey = undefined
      }
    }
    // 【inc-340】发送 msg_type 口径(openclaw media && !imageKey → file 降级纪律等价)。
    const sendMsgType =
      kind.msgType === 'media' && coverImageKey === undefined ? 'file' : kind.msgType
    try {
      const upload = await this.withTenantTokenRetry(
        args,
        config,
        baseUrl,
        async (token) => {
          const form = await this.fileForm(effectivePath)
          form.set('file_type', kind.fileType)
          form.set('file_name', effectiveName)
          if (voiceDurationMs !== undefined) {
            form.set('duration', String(voiceDurationMs))
          }
          const uploadResponse = await this.request(`${baseUrl}/open-apis/im/v1/files`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
            body: form,
          })
          const data = await this.json<{
            code?: number
            msg?: string
            data?: { file_key?: string }
          }>(uploadResponse)
          this.throwIfTokenFailure(data)
          if (data.code !== 0 || !data.data?.file_key) {
            throw new Error(data.msg || `Feishu upload failed (${data.code ?? 'unknown'})`)
          }
          return data
        },
      )
      args.onProgress?.(75)

      const latestConfig = IMConfigStore.getInstance().get(args.platform) ?? config
      const receiveId = args.channelId || args.targetUserId
      const sent = await this.withTenantTokenRetry(
        args,
        latestConfig,
        baseUrl,
        async (token) => {
          const sendResponse = await this.request(
            `${baseUrl}/open-apis/im/v1/messages?receive_id_type=chat_id`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                receive_id: receiveId,
                msg_type: sendMsgType,
                content: JSON.stringify({
                  file_key: upload.data?.file_key,
                  ...(coverImageKey !== undefined ? { image_key: coverImageKey } : {}),
                }),
              }),
            },
          )
          const data = await this.json<{
            code?: number
            msg?: string
            data?: { message_id?: string }
          }>(sendResponse)
          this.throwIfTokenFailure(data)
          if (data.code !== 0) throw new Error(data.msg || `Feishu send failed (${data.code ?? 'unknown'})`)
          return data
        },
      )
      return { fileId: upload.data?.file_key, messageId: sent.data?.message_id }
    } finally {
      for (const tempPath of [tempTranscoded, coverTempPath]) {
        if (tempPath !== undefined) {
          try {
            fs.unlinkSync(tempPath)
          } catch {
            // 尽力清理: 失败仅系统临时目录残留, 不影响发送结果
          }
        }
      }
    }
  }

  /**
   * 【inc-325/inc-340】飞书图片出站(openclaw sendMediaFeishu image 分支等价):
   * 10MB 图片上限 → im/v1/images(image_type=message) → image_key → msg_type image 内联发出。
   * 上传逻辑抽出 uploadFeishuImageKey 供视频封面复用(单一代码路径)。
   */
  private async uploadFeishuImage(
    args: UploadArgs,
    config: IMConfig | undefined,
    baseUrl: string,
  ): Promise<UploadOutcome> {
    const imageKey = await this.uploadFeishuImageKey(args, args.filePath, config, baseUrl)
    args.onProgress?.(75)
    const latestConfig = IMConfigStore.getInstance().get(args.platform) ?? config
    const receiveId = args.channelId || args.targetUserId
    const sent = await this.withTenantTokenRetry(
      args,
      latestConfig,
      baseUrl,
      async (token) => {
        const sendResponse = await this.request(
          `${baseUrl}/open-apis/im/v1/messages?receive_id_type=chat_id`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              receive_id: receiveId,
              msg_type: 'image',
              content: JSON.stringify({ image_key: imageKey }),
            }),
          },
        )
        const data = await this.json<{
          code?: number
          msg?: string
          data?: { message_id?: string }
        }>(sendResponse)
        this.throwIfTokenFailure(data)
        if (data.code !== 0) throw new Error(data.msg || `Feishu send failed (${data.code ?? 'unknown'})`)
        return data
      },
    )
    return { fileId: imageKey, messageId: sent.data?.message_id }
  }

  /**
   * 【inc-340】飞书图片上传(仅返回 image_key) —— openclaw prepareVideoCover uploadImage 缝等价;
   * 10MB 上限与错误口径同图片分支。
   */
  private async uploadFeishuImageKey(
    args: UploadArgs,
    filePath: string,
    config: IMConfig | undefined,
    baseUrl: string,
  ): Promise<string> {
    const stat = fs.statSync(filePath)
    if (stat.size > FEISHU_MAX_IMAGE_UPLOAD_BYTES) {
      throw new Error(
        `image too large for inline send: ${stat.size} bytes > ${FEISHU_MAX_IMAGE_UPLOAD_BYTES} limit`,
      )
    }
    const upload = await this.withTenantTokenRetry(
      args,
      config,
      baseUrl,
      async (token) => {
        const form = await this.fileForm(filePath, 'image')
        form.set('image_type', 'message')
        const uploadResponse = await this.request(`${baseUrl}/open-apis/im/v1/images`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: form,
        })
        const data = await this.json<{
          code?: number
          msg?: string
          data?: { image_key?: string }
        }>(uploadResponse)
        this.throwIfTokenFailure(data)
        if (data.code !== 0 || !data.data?.image_key) {
          throw new Error(data.msg || `Feishu image upload failed (${data.code ?? 'unknown'})`)
        }
        return data
      },
    )
    return upload.data?.image_key ?? ''
  }

  private async uploadDingTalk(
    args: UploadArgs,
    config: IMConfig | undefined,
    baseUrl: string,
  ): Promise<UploadOutcome> {
    const upload = await this.withTenantTokenRetry(
      args,
      config,
      baseUrl,
      async (token) => {
        const form = await this.fileForm(args.filePath)
        form.set('type', 'file')
        const uploadResponse = await this.request(
          `${baseUrl}/media/upload?access_token=${encodeURIComponent(token)}&type=file`,
          { method: 'POST', body: form },
        )
        const data = await this.json<{
          errcode?: number
          errmsg?: string
          media_id?: string
        }>(uploadResponse)
        this.throwIfTokenFailure(data)
        if (data.errcode !== 0 || !data.media_id) {
          throw new Error(data.errmsg || `DingTalk upload failed (${data.errcode ?? 'unknown'})`)
        }
        return data
      },
    )
    args.onProgress?.(75)

    const latestConfig = IMConfigStore.getInstance().get(args.platform) ?? config
    const sent = await this.withTenantTokenRetry(
      args,
      latestConfig,
      baseUrl,
      async (token) => {
        const sendResponse = await this.request(
          `${baseUrl}/topapi/message/corpconversation/asyncsend_v2?access_token=${encodeURIComponent(token)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              agent_id: latestConfig?.agentId,
              userid_list: args.targetUserId,
              msgtype: 'file',
              file: { media_id: upload.media_id },
            }),
          },
        )
        const data = await this.json<{
          errcode?: number
          errmsg?: string
          task_id?: number
        }>(sendResponse)
        this.throwIfTokenFailure(data)
        if (data.errcode !== 0) throw new Error(data.errmsg || `DingTalk send failed (${data.errcode ?? 'unknown'})`)
        return data
      },
    )
    return {
      fileId: upload.media_id,
      messageId: sent.task_id != null ? String(sent.task_id) : undefined,
    }
  }

  private async uploadWechatWork(
    args: UploadArgs,
    config: IMConfig | undefined,
    baseUrl: string,
  ): Promise<UploadOutcome> {
    const upload = await this.withTenantTokenRetry(
      args,
      config,
      baseUrl,
      async (token) => {
        const form = await this.fileForm(args.filePath)
        const uploadResponse = await this.request(
          `${baseUrl}/cgi-bin/media/upload?access_token=${encodeURIComponent(token)}&type=file`,
          { method: 'POST', body: form },
        )
        const data = await this.json<{
          errcode?: number
          errmsg?: string
          media_id?: string
        }>(uploadResponse)
        this.throwIfTokenFailure(data)
        if (data.errcode !== 0 || !data.media_id) {
          throw new Error(data.errmsg || `WeCom upload failed (${data.errcode ?? 'unknown'})`)
        }
        return data
      },
    )
    args.onProgress?.(75)

    const latestConfig = IMConfigStore.getInstance().get(args.platform) ?? config
    const sent = await this.withTenantTokenRetry(
      args,
      latestConfig,
      baseUrl,
      async (token) => {
        const sendResponse = await this.request(
          `${baseUrl}/cgi-bin/message/send?access_token=${encodeURIComponent(token)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              touser: args.targetUserId,
              msgtype: 'file',
              agentid: latestConfig?.agentId,
              file: { media_id: upload.media_id },
            }),
          },
        )
        const data = await this.json<{
          errcode?: number
          errmsg?: string
          msgid?: string
        }>(sendResponse)
        this.throwIfTokenFailure(data)
        if (data.errcode !== 0) throw new Error(data.errmsg || `WeCom send failed (${data.errcode ?? 'unknown'})`)
        return data
      },
    )
    return { fileId: upload.media_id, messageId: sent.msgid }
  }

  private async feishuToken(
    args: UploadArgs,
    config: IMConfig | undefined,
    baseUrl: string,
    forceRefresh = false,
  ): Promise<string> {
    const direct = this.reusableAccessToken(args, config, forceRefresh)
    if (direct) return direct
    const appId = config?.appId ?? config?.appKey
    const appSecret = config?.appSecret ?? config?.corpSecret
    if (!appId || !appSecret) {
      throw new Error(`no access token configured for ${args.platform}`)
    }
    const response = await this.request(`${baseUrl}/open-apis/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    })
    const data = await this.json<{
      code?: number
      msg?: string
      tenant_access_token?: string
      expire?: number
    }>(response)
    if (data.code !== 0 || !data.tenant_access_token) {
      throw new Error(data.msg || 'Feishu tenant token failed')
    }
    this.persistMintedToken(args.platform, data.tenant_access_token, data.expire)
    return data.tenant_access_token
  }

  private async dingTalkToken(
    args: UploadArgs,
    config: IMConfig | undefined,
    baseUrl: string,
    forceRefresh = false,
  ): Promise<string> {
    const direct = this.reusableAccessToken(args, config, forceRefresh)
    if (direct) return direct
    const appKey = config?.appKey ?? config?.appId
    const appSecret = config?.appSecret ?? config?.corpSecret
    if (!appKey || !appSecret) {
      throw new Error(`no access token configured for ${args.platform}`)
    }
    const query = new URLSearchParams({ appkey: appKey, appsecret: appSecret })
    const response = await this.request(`${baseUrl}/gettoken?${query.toString()}`, { method: 'GET' })
    const data = await this.json<{
      errcode?: number
      errmsg?: string
      access_token?: string
      expires_in?: number
    }>(response)
    if (data.errcode !== 0 || !data.access_token) {
      throw new Error(data.errmsg || 'DingTalk access token failed')
    }
    this.persistMintedToken(args.platform, data.access_token, data.expires_in)
    return data.access_token
  }

  private async wechatWorkToken(
    args: UploadArgs,
    config: IMConfig | undefined,
    baseUrl: string,
    forceRefresh = false,
  ): Promise<string> {
    const direct = this.reusableAccessToken(args, config, forceRefresh)
    if (direct) return direct
    const corpId = config?.corpId ?? config?.appId
    const corpSecret = config?.corpSecret ?? config?.appSecret
    if (!corpId || !corpSecret) {
      throw new Error(`no access token configured for ${args.platform}`)
    }
    const query = new URLSearchParams({ corpid: corpId, corpsecret: corpSecret })
    const response = await this.request(`${baseUrl}/cgi-bin/gettoken?${query.toString()}`, {
      method: 'GET',
    })
    const data = await this.json<{
      errcode?: number
      errmsg?: string
      access_token?: string
      expires_in?: number
    }>(response)
    if (data.errcode !== 0 || !data.access_token) {
      throw new Error(data.errmsg || 'WeCom access token failed')
    }
    this.persistMintedToken(args.platform, data.access_token, data.expires_in)
    return data.access_token
  }

  /**
   * Explicit per-call tokens always win. Persisted tokens are reused only when
   * they have at least one minute left, so an upload never starts with a token
   * that is about to expire mid-request.
   */
  private reusableAccessToken(
    args: UploadArgs,
    config: IMConfig | undefined,
    forceRefresh = false,
  ): string | undefined {
    if (!forceRefresh && args.accessToken) return args.accessToken
    if (forceRefresh) return undefined
    if (!config?.accessToken) return undefined
    if (!config.accessTokenExpiresAt) return config.accessToken
    return config.accessTokenExpiresAt - Date.now() > 60_000
      ? config.accessToken
      : undefined
  }

  /**
   * Some platforms only reveal that a cached tenant token is invalid when the
   * business API returns 200 plus an auth error code. Refresh once and retry
   * the failed request; never loop indefinitely and never replace an explicit
   * per-call token behind the caller's back.
   */
  private async withTenantTokenRetry<T>(
    args: UploadArgs,
    config: IMConfig | undefined,
    baseUrl: string,
    action: (token: string) => Promise<T>,
  ): Promise<T> {
    const token = await this.tenantToken(args, config, baseUrl)
    try {
      return await action(token)
    } catch (error) {
      if (!(error instanceof ImTokenError) || args.accessToken) throw error
      IMConfigStore.getInstance().set(args.platform, {
        accessToken: undefined,
        accessTokenExpiresAt: undefined,
      })
      this.log.warn(`FileTransferManager: ${args.platform} token rejected; refreshing once`)
      const freshConfig = IMConfigStore.getInstance().get(args.platform)
      const token = await this.tenantToken(args, freshConfig, baseUrl, true)
      return action(token)
    }
  }

  private async tenantToken(
    args: UploadArgs,
    config: IMConfig | undefined,
    baseUrl: string,
    forceRefresh = false,
  ): Promise<string> {
    switch (args.platform) {
      case 'im-feishu':
        return this.feishuToken(args, config, baseUrl, forceRefresh)
      case 'im-dingtalk':
        return this.dingTalkToken(args, config, baseUrl, forceRefresh)
      case 'im-wechat-work':
        return this.wechatWorkToken(args, config, baseUrl, forceRefresh)
      default:
        throw new Error(`platform ${args.platform} does not use tenant tokens`)
    }
  }

  private throwIfTokenFailure(data: unknown): void {
    if (!data || typeof data !== 'object') return
    const value = data as { code?: unknown; errcode?: unknown; msg?: unknown; errmsg?: unknown }
    const code = Number(value.code ?? value.errcode)
    const message = String(value.msg ?? value.errmsg ?? '')
    const authCodes = new Set([40001, 40014, 42001, 99991661, 99991663, 99991664, 99991668])
    if (
      authCodes.has(code) ||
      /token[^.]*(invalid|expired|not found|missing|illegal)/i.test(message) ||
      /(invalid|expired)[^.]*token/i.test(message) ||
      /unauthori[sz]ed/i.test(message)
    ) {
      throw new ImTokenError(message || `tenant token rejected (${code})`)
    }
  }

  private persistMintedToken(
    platform: SupportedUploadPlatform,
    token: string,
    expiresInSeconds: number | undefined,
  ): void {
    const ttlMs = Math.max(60, expiresInSeconds ?? 7200) * 1000
    IMConfigStore.getInstance().set(platform, {
      accessToken: token,
      accessTokenExpiresAt: Date.now() + ttlMs,
    })
  }

  private async fileForm(filePath: string, field = 'file'): Promise<FormData> {
    const form = new FormData()
    const blob = await fs.openAsBlob(filePath)
    form.append(field, blob, path.basename(filePath))
    return form
  }

  private async request(url: string, init: RequestInit): Promise<Response> {
    this.assertHttpUrl(url)
    let lastError: Error | null = null
    for (let attempt = 0; attempt < 3; attempt++) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 60_000)
      try {
        const response = await fetch(url, { ...init, signal: controller.signal })
        if ((response.status === 429 || response.status >= 500) && attempt < 2) {
          await response.body?.cancel().catch(() => {})
          await this.sleep(this.retryDelay(response, attempt))
          continue
        }
        return response
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error))
        if (attempt < 2) {
          await this.sleep(250 * (2 ** attempt))
          continue
        }
      } finally {
        clearTimeout(timer)
      }
    }
    throw lastError ?? new Error('network request failed')
  }

  private async json<T>(response: Response): Promise<T> {
    await this.assertHttpOk(response, 'IM API')
    const text = await response.text()
    try {
      return JSON.parse(text) as T
    } catch {
      throw new Error(`invalid JSON response (${response.status})`)
    }
  }

  private async assertHttpOk(response: Response, label: string): Promise<void> {
    if (response.ok) return
    if (response.status === 401) {
      throw new ImTokenError(`${label} failed: HTTP 401`)
    }
    const body = await response.text().catch(() => '')
    throw new Error(`${label} failed: HTTP ${response.status}${body ? ` ${body.slice(0, 200)}` : ''}`)
  }

  private retryDelay(response: Response, attempt: number): number {
    const retryAfter = Number(response.headers.get('retry-after'))
    if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(retryAfter * 1000, 5000)
    return 250 * (2 ** attempt)
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms))
  }

  private requiredToken(token: string | undefined, platform: SupportedUploadPlatform): string {
    if (!token) throw new Error(`no access token configured for ${platform}`)
    return token
  }

  private resolveBaseUrl(platform: SupportedUploadPlatform, override?: string): string {
    const base = (override || DEFAULT_BASE_URLS[platform]).replace(/\/+$/, '')
    this.assertHttpUrl(base)
    return base
  }

  private assertHttpUrl(value: string): void {
    let parsed: URL
    try {
      parsed = new URL(value)
    } catch {
      throw new Error(`invalid API URL: ${value}`)
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('IM API only supports http/https URLs')
    }
  }

  private errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
  }

  private failure(
    args: UploadArgs,
    start: number,
    fileSize: number,
    error: string,
  ): UploadResult {
    return {
      ok: false,
      platform: args.platform,
      durationMs: Date.now() - start,
      fileSize,
      error,
      stub: false,
    }
  }
}
