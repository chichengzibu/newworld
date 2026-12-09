/**
 * IPC 域：Hermes 记忆与嵌入后端（hermes:*，8 个）
 *
 * 【承载】getMemories / saveCoreMemory（记忆读写）、
 * listEdits / rollbackEdit（完整快照审计与回滚）、
 * embedding:get / set / detect / test（嵌入后端配置）。
 * 【安全】嵌入配置和 API Key 存在独立的 EmbeddingConfigStore（safeStorage
 * 加密）；IPC 只回传非敏感字段和 apiKeyConfigured。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 hermesChannels(inc-125),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain } from 'electron'
import { HermesMemory } from '../hermes/HermesMemory'
import { MemoryEditService } from '../hermes/MemoryEditService'
import { EmbeddingService, type EmbeddingConfig, type EmbeddingModel } from '../hermes/EmbeddingService'
import { hermesChannels } from './channelRegistry'
import type { IpcContext } from './types'

export function registerHermesIpc(ctx: IpcContext): void {
    // ========== Hermes 记忆管理 ==========
    ipcMain.handle(hermesChannels.getMemories, async () => {
      try {
        const hermesMemory = HermesMemory.getInstance();
        return {
          success: true,
          data: {
            coreMemory: hermesMemory.getCoreMemory(),
            experienceMemory: hermesMemory.getExperienceMemory(),
            memories: hermesMemory.getAllMemories()
          }
        };
      } catch (error) {
        ctx.log.error('hermes:getMemories 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(hermesChannels.saveCoreMemory, async (_, content: string) => {
      try {
        const hermesMemory = HermesMemory.getInstance();
        hermesMemory.updateCoreMemory(content);
        return { success: true };
      } catch (error) {
        ctx.log.error('hermes:saveCoreMemory 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(hermesChannels.listEdits, (_, limit?: number) => {
      try {
        const requested = typeof limit === 'number' ? limit : 20
        return {
          success: true,
          data: MemoryEditService.getInstance().list(requested),
        }
      } catch (error) {
        ctx.log.error('hermes:listEdits 失败', error)
        return { success: false, error: String(error) }
      }
    })

    ipcMain.handle(hermesChannels.rollbackEdit, async (_, editId: unknown) => {
      try {
        const id = String(editId ?? '').trim()
        if (!id) return { success: false, error: 'editId 不能为空' }
        return {
          success: true,
          data: await MemoryEditService.getInstance().rollback(id),
        }
      } catch (error) {
        ctx.log.error('hermes:rollbackEdit 失败', error)
        return { success: false, error: String(error) }
      }
    })

    // ========== 【M3-A】嵌入后端配置 ==========
    // 此前 EmbeddingService 的三个真后端(ollama/openai/zhipu)代码都在,
    // 但【没有任何配置入口】—— provider 默认 stub-deterministic,
    // 于是召回用的是 SHA-256 伪向量:相似度是噪声,检索等于随机匹配。
    // 这四个通道是该能力对用户可见的入口。

    ipcMain.handle(hermesChannels.embeddingGet, async () => {
      try {
        const svc = EmbeddingService.getInstance();
        const cfg = svc.getConfig();
        const publicConfig = svc.getRedactedConfig();
        const model: EmbeddingModel = cfg.provider === 'ollama' ? 'ollama-nomic'
          : cfg.provider === 'openai' ? 'openai-ada'
          : cfg.provider === 'zhipu' ? 'zhipu-embedding'
          : 'stub-deterministic';
        return {
          success: true,
          data: {
            config: publicConfig,
            model,
            // 伪向量 = 语义是假的 —— 界面必须如实告知,不能让用户误以为检索在工作
            realVectors: model !== 'stub-deterministic',
          },
        };
      } catch (error) {
        ctx.log.error('hermes:embedding:get 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(hermesChannels.embeddingSet, async (_, cfg: EmbeddingConfig) => {
      try {
        const svc = EmbeddingService.getInstance();
        svc.setConfig(cfg ?? {});
        // 换后端/换模型 = 旧向量全部作废(维度/语义都变了)——
        // MemoryVectorStore 在下次 upsert 时会检测到并重建索引。
        ctx.log.info('[IpcServer] 嵌入后端已更新', { provider: cfg?.provider, model: cfg?.model });
        return { success: true, data: { config: svc.getRedactedConfig() } };
      } catch (error) {
        ctx.log.error('hermes:embedding:set 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /** 探测本地 ollama:可达吗?装了哪些嵌入模型? */
    ipcMain.handle(hermesChannels.embeddingDetect, async (_, baseUrl?: string) => {
      try {
        const svc = EmbeddingService.getInstance();
        return { success: true, data: await svc.listOllamaEmbeddingModels(baseUrl) };
      } catch (error) {
        ctx.log.error('hermes:embedding:detect 失败', error);
        return { success: false, error: String(error) };
      }
    });

    /**
     * 探测后端可用性 + 语义是否成立。
     * 「连上了」不等于「有用」—— 伪向量也连得上,但召回是噪声。
     * 故同时报告「可达」与「相近文本确实比无关文本更相似」。
     */
    ipcMain.handle(hermesChannels.embeddingTest, async (_, opts?: {
      provider?: 'ollama' | 'openai' | 'zhipu'
      baseUrl?: string
      apiKey?: string
      modelName?: string
    }) => {
      try {
        const svc = EmbeddingService.getInstance();
        const model: EmbeddingModel = opts?.provider === 'ollama' ? 'ollama-nomic'
          : opts?.provider === 'openai' ? 'openai-ada'
          : opts?.provider === 'zhipu' ? 'zhipu-embedding'
          : 'stub-deterministic';
        const result = await svc.probe({
          model,
          baseUrl: opts?.baseUrl,
          apiKey: opts?.apiKey,
          modelName: opts?.modelName,
        });
        return { success: true, data: result };
      } catch (error) {
        ctx.log.error('hermes:embedding:test 失败', error);
        return { success: false, error: String(error) };
      }
    });
}
