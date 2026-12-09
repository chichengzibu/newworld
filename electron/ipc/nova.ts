/**
 * IPC 域：Nova 启动握手 / 联网搜索 / 语音（nova:*）
 *
 * 【承载】nova:renderer-ready（启动握手）、nova:search（联网搜索）、
 * nova:search:get/set-settings（搜索开关）、nova:voice:get/set-settings。
 *
 * 【依赖注入】renderer-ready 走 ctx.novaBoot（IpcContext 带进来），
 * 不直接 import BootDirector —— 避免 IpcServer → electron 启动时序耦合。
 * Bridge 未挂载时静默 no-op。
 *
 * 【拆分来源】electron/core/IpcServer.ts 原 registerHandlers()。
 */

import { ipcMain } from 'electron'
import { ConfigStore } from '../core/ConfigStore'
import type { IpcContext } from './types'

/**
 * 语音设置补丁的形状（字段级白名单，防 renderer 注入异常值）。
 * 原本是 registerHandlers 内的局部 type，拆分后提到模块级。
 */
type NovaVoiceSettingsPatch = Partial<{
  enabled: boolean
  autoRead: boolean
  rate: number
  pitch: number
  volume: number
}>

/**
 * provider 单例只注册一次（进程级）。
 *
 * 【为什么放在模块作用域】原先是 IpcServer 的 private static 字段，
 * 但只有本域用。搬到这里后 IpcServer 少了两个静态字段，
 * "谁在用这个状态"也一目了然。
 * 测试隔离由 vitest pool:forks 保证（各 fork 独立实例）。
 */
let novaSearchSeeded = false
/** 语音设置的默认值兜底只做一次（避免重复 fs 写） */
let novaVoiceSeeded = false

export function registerNovaIpc(ctx: IpcContext): void {
    // ========== NOVA #003-C · M2 — BootDirector handshake (第②笔) ==========
    // 命名空间 nova:* (与既有 webcontainer:renderer-ready 命名空间分属, 不冲突)
    //   交叉引用: electron/preload/api/imIntegration.ts webcontainer.notifyRendererReady → 'webcontainer:renderer-ready'
    //   本处只追加 nova:renderer-ready(真就绪握手), 零改动既有语义
    //   nova:boot-event 走 main→splash 推(SplashWindow.pushBootLog), 不经 ipcMain
    //   旧 nova:boot-skip 已随"跳过"入口一并移除
    //
    ipcMain.handle('nova:renderer-ready', async () => {
      try {
        ctx.novaBoot?.markRendererReady();
        return { success: true };
      } catch (error) {
        return { success: false, error: String(error as Error) };
      }
    });

    // ========== NOVA #004-B · M3 — 联网搜索 (第②笔, 追加式; NovaBootBridge 零改) ==========
    // 命名空间 nova:* 续段; 与 nova:renderer-ready (M2) 同命名空间分属。
    // 红线: 不进 commandDecide / 安全确认链(稿 F3 §2 结论); 端点域名硬编码在 provider 内。
    // 动态 import(对齐本文件 llm-config:test / llm:chat 段的 await import 既有惯例)。
    // 单例注册只发生一次(static 标志); 单测隔离由 vitest pool:forks 天然保证。
    ipcMain.handle('nova:search', async (_: unknown, args: { query: string; count?: number; locale?: string }) => {
      type NovaSearchModule = typeof import('../core/search');
      let mod: NovaSearchModule;
      try {
        mod = await import('../core/search');
      } catch (error) {
        return { success: false, error: String(error) };
      }
      const { SearchRegistry, DuckDuckGoHtmlProvider, SearchError, DEFAULT_TIMEOUT_MS } = mod;
      if (!novaSearchSeeded) {
        SearchRegistry.getInstance().register(new DuckDuckGoHtmlProvider());
        novaSearchSeeded = true;
      }
      const provider = SearchRegistry.getInstance().default();
      if (!provider) {
        return { success: false, error: 'no provider registered' };
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), DEFAULT_TIMEOUT_MS);
      try {
        const startedAt = Date.now();
        const data = await provider.search({
          query: typeof args?.query === 'string' ? args.query : '',
          count: typeof args?.count === 'number' ? args.count : undefined,
          locale: typeof args?.locale === 'string' ? args.locale : undefined,
          signal: controller.signal,
        }, globalThis.fetch);
        return { success: true, data, elapsedMs: Date.now() - startedAt };
      } catch (error) {
        const code = error instanceof SearchError ? error.code : 'network';
        return { success: false, error: String(error), code };
      } finally {
        clearTimeout(timer);
      }
    });

    // ========== v4.8 — 联网搜索开关(get/set) ==========
    // 静态 import webSearchSettings(纯 ConfigStore 读写,零 electron 依赖)。
    ipcMain.handle('nova:search:get-settings', async () => {
      try {
        const { getWebSearchSettings } = await import('../llm/webSearchSettings')
        return { success: true, data: getWebSearchSettings() }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    })

    ipcMain.handle('nova:search:set-settings', async (_: unknown, patch: { enabled?: boolean }) => {
      try {
        const { setWebSearchEnabled, getWebSearchSettings } = await import('../llm/webSearchSettings')
        if (typeof patch?.enabled === 'boolean') setWebSearchEnabled(patch.enabled)
        return { success: true, data: getWebSearchSettings() }
      } catch (error) {
        return { success: false, error: String(error) }
      }
    })

      ipcMain.handle('nova:voice:get-settings', async () => {
      try {
    if (!novaVoiceSeeded) {
      // 首次访问: 确保 ConfigStore 拿到默认值兜底
      const cs = ConfigStore.getInstance();
      const cur = cs.get('nova.voice.settings');
      if (cur === undefined) {
        cs.set('nova.voice.settings', {
          enabled: false,
          autoRead: false,
          rate: 1.0,
          pitch: 1.0,
          volume: 1.0,
        });
      }
      novaVoiceSeeded = true;
    }
    const settings = ConfigStore.getInstance().get('nova.voice.settings');
    return { success: true, data: settings };
      } catch (error) {
    return { success: false, error: String(error as Error) };
      }
      });

      ipcMain.handle('nova:voice:set-settings', async (_: unknown, patch: NovaVoiceSettingsPatch) => {
      try {
    if (!patch || typeof patch !== 'object') {
      return { success: false, error: 'patch 必填(可空对象), 非法入参' };
    }
    const cs = ConfigStore.getInstance();
    const cur = cs.get('nova.voice.settings') ?? {};
    // 字段级白名单 + 类型兜底(防 renderer 注入异常值)
    const next: Record<string, unknown> = { ...cur };
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    if (typeof patch.autoRead === 'boolean') next.autoRead = patch.autoRead;
    if (typeof patch.rate === 'number' && Number.isFinite(patch.rate)) next.rate = patch.rate;
    if (typeof patch.pitch === 'number' && Number.isFinite(patch.pitch)) next.pitch = patch.pitch;
    if (typeof patch.volume === 'number' && Number.isFinite(patch.volume)) next.volume = patch.volume;
    cs.set('nova.voice.settings', next);
    return { success: true, data: next };
      } catch (error) {
    return { success: false, error: String(error as Error) };
      }
      });
}
