/**
 * IPC 域：LLM Provider 凭据配置（llm-config:*，3 个）
 *
 * 【承载】list / upsert / test。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 llmConfigChannels(inc-122),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 * 【安全】API Key 存 LlmConfigStore（加密），list 返回时脱敏；
 * test 只发一次最小请求验证连通，不落日志。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 */

import { ipcMain } from 'electron'
import { LlmConfigStore } from '../llm/LlmConfigStore'
import { LlmClient } from '../llm/LlmClient'
import { llmConfigChannels } from './channelRegistry'
import type { IpcContext } from './types'

export function registerLlmConfigIpc(ctx: IpcContext): void {
  ipcMain.handle(llmConfigChannels.list, async () => {
    try {
      return { success: true, data: LlmConfigStore.getInstance().list() }
    } catch (error) {
      ctx.log.error('llm-config:list 失败', error)
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle(llmConfigChannels.upsert, async (_: any, args: { provider: 'openai' | 'anthropic' | 'zhipu'; apiKey?: string; defaultModel?: string; apiBaseUrl?: string; enabled: boolean }) => {
    try {
      LlmConfigStore.getInstance().set(args.provider, args)
      return { success: true, data: LlmConfigStore.getInstance().get(args.provider) }
    } catch (error) {
      ctx.log.error('llm-config:upsert 失败', error)
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle(llmConfigChannels.test, async (_: any, args: { provider: 'openai' | 'anthropic' | 'zhipu'; prompt?: string }) => {
    try {
      const result = await LlmClient.getInstance().complete(
        args.prompt || 'ping',
        { provider: args.provider, maxTokens: 64 }
      )
      return { success: result.ok, data: result, error: result.error }
    } catch (error) {
      ctx.log.error('llm-config:test 失败', error)
      return { success: false, error: String(error) }
    }
  })
}
