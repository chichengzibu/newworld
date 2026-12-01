/**
 * IPC 域：LLM Provider 凭据配置（llm-config:*，3 个）
 *
 * 【承载】list / upsert / test。
 * 【安全】API Key 存 LlmConfigStore（加密），list 返回时脱敏；
 * test 只发一次最小请求验证连通，不落日志。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 */

import { ipcMain } from 'electron'
import { LlmConfigStore } from '../llm/LlmConfigStore'
import type { IpcContext } from './types'

export function registerLlmConfigIpc(ctx: IpcContext): void {
  ipcMain.handle('llm-config:list', async () => {
    try {
      return { success: true, data: LlmConfigStore.getInstance().list() }
    } catch (error) {
      ctx.log.error('llm-config:list 失败', error)
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle('llm-config:upsert', async (_: any, args: { provider: 'openai' | 'anthropic' | 'zhipu'; apiKey?: string; defaultModel?: string; apiBaseUrl?: string; enabled: boolean }) => {
    try {
      LlmConfigStore.getInstance().set(args.provider, args)
      return { success: true, data: LlmConfigStore.getInstance().get(args.provider) }
    } catch (error) {
      ctx.log.error('llm-config:upsert 失败', error)
      return { success: false, error: String(error) }
    }
  })

  ipcMain.handle('llm-config:test', async (_: any, args: { provider: 'openai' | 'anthropic' | 'zhipu'; prompt?: string }) => {
    try {
      // 动态 import：LlmClient 依赖各 provider SDK，只在真正测试时加载
      const { LlmClient } = await import('../llm/LlmClient')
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
