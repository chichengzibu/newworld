/**
 * IPC 域：模型与 Provider 管理（models:*，10 个）
 *
 * 【承载】models:list / get / add / update / delete / toggle / test /
 * syncOllama / fetch / getTemplates。
 *
 * 【注意与 model:*（单数）的区别】
 *   models:*  = 模型**配置**管理（增删改查、连通性测试、Ollama 同步）
 *   model:*   = 模型**评分与用量统计**（rate / usage-*），属于 insight 域
 * 两者名字只差一个 s，但职责完全不同，别混。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 modelsChannels(inc-128),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain } from 'electron'
import { ModelManager } from '../models/ModelManager'
import { modelsChannels } from './channelRegistry'
import type { IpcContext } from './types'



export function registerModelsIpc(ctx: IpcContext): void {
    // ========== 模型管理 ==========

    ipcMain.handle(modelsChannels.list, () => {
      try {
        const modelManager = ModelManager.getInstance();
        const providers = modelManager.getAllProviders();
        return { success: true, data: providers };
      } catch (error) {
        ctx.log.error('models:list 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(modelsChannels.get, (_, id: string) => {
      try {
        const modelManager = ModelManager.getInstance();
        const provider = modelManager.getProvider(id);
        return { success: true, data: provider };
      } catch (error) {
        ctx.log.error('models:get 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(modelsChannels.add, (_, data: any) => {
      try {
        const modelManager = ModelManager.getInstance();
        const provider = modelManager.addProvider(data);
        return { success: true, data: provider };
      } catch (error) {
        ctx.log.error('models:add 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(modelsChannels.update, (_, id: string, updates: any) => {
      try {
        const modelManager = ModelManager.getInstance();
        const provider = modelManager.updateProvider(id, updates);
        return { success: true, data: provider };
      } catch (error) {
        ctx.log.error('models:update 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(modelsChannels.delete, (_, id: string) => {
      try {
        const modelManager = ModelManager.getInstance();
        const deleted = modelManager.deleteProvider(id);
        return { success: true, data: deleted };
      } catch (error) {
        ctx.log.error('models:delete 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(modelsChannels.toggle, (_, id: string, enabled: boolean) => {
      try {
        const modelManager = ModelManager.getInstance();
        const result = modelManager.setProviderEnabled(id, enabled);
        return { success: true, data: result };
      } catch (error) {
        ctx.log.error('models:toggle 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(modelsChannels.test, async (_, providerId: string, modelId?: string) => {
      try {
        const modelManager = ModelManager.getInstance();
        const result = await modelManager.testProvider(providerId, modelId);
        return { success: true, data: result };
      } catch (error) {
        ctx.log.error('models:test 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(modelsChannels.syncOllama, async (_, providerId: string) => {
      try {
        const modelManager = ModelManager.getInstance();
        const models = await modelManager.syncOllamaModels(providerId);
        return { success: true, data: models };
      } catch (error) {
        ctx.log.error('models:syncOllama 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(modelsChannels.fetch, async (_, providerId: string) => {
      try {
        const modelManager = ModelManager.getInstance();
        const result = await modelManager.fetchModels(providerId);
        return result;
      } catch (error) {
        ctx.log.error('models:fetch 失败', error);
        return { success: false, models: [], error: String(error) };
      }
    });

    ipcMain.handle(modelsChannels.getTemplates, () => {
      try {
        ctx.log.info('models:getTemplates 被调用');
        const modelManager = ModelManager.getInstance();
        const templates = modelManager.getTemplates();
        ctx.log.info('models:getTemplates 返回', { count: templates.length });
        return { success: true, data: templates };
      } catch (error) {
        ctx.log.error('models:getTemplates 失败', error);
        return { success: false, error: String(error) };
      }
    });
}
