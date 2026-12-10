/**
 * IPC 域：全局快捷键配置（shortcut:*，2 个，inc-157）
 *
 * 【承载】设置页「全局唤起快捷键」条目的读取与保存：
 *   · shortcut:get —— 返回当前生效配置（渲染端契约 { success, data: { toggle } }）
 *   · shortcut:set —— 保存快捷键（渲染端契约 ('toggle', accelerator)）
 *
 * 【为什么是这个域】渲染端 useShortcutConfig / Settings.vue / Settings.test.ts
 * 照着一套 electronAPI.shortcut.get/set 建好，但 preload 命名空间从未有过这两个
 * 方法（inc-143 调用点守卫以冻结清单入账）；主进程 GlobalShortcut 的
 * getShortcutConfig / updateShortcut 也早已就绪却零调用方——本域是两者之间缺失的
 * 桥，接线后设置页的录制 / 保存 / 恢复默认才真正生效，并在运行期即时重注册。
 *
 * 【键映射】渲染端契约键 'toggle' 映射主进程配置键 'toggleWindow'（同一档：
 * 全局唤起 / 隐藏主窗口，默认 CommandOrControl+Alt+P）。白名单只收 'toggle'：
 * 设置页只接线了这一档；未知键一律拒绝（fail-closed，同时挡住向 ConfigStore
 * shortcuts 命名空间的键注入——ConfigStore 自身的 BLOCKED_CONFIG_KEYS 是第二层防御）。
 *
 * 【校验边界】加速键只做基础校验（非空字符串、长度上限）；合法性最终由
 * Electron globalShortcut.register 判定（无效 / 被占用时注册失败并记日志，
 * 配置仍持久化，下次启动重试）。
 *
 * 【拆分来源】原计划散在 app-config / window 域；快捷键是独立 wire 前缀，
 * 按 registry 多域模式单独成域。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 shortcutChannels(inc-157),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */

import { ipcMain } from 'electron'
import { GlobalShortcut } from '../core/GlobalShortcut'
import { shortcutChannels } from './channelRegistry'
import type { IpcContext } from './types'

/** 加速键长度上限：现实加速键（如 CommandOrControl+Shift+F12）远小于此，
 *  上限只拦畸形输入，不替代 Electron 的合法性判定。 */
const ACCELERATOR_MAX_LENGTH = 64

export function registerShortcutIpc(ctx: IpcContext): void {
    // ========== 全局快捷键配置 ==========

    ipcMain.handle(shortcutChannels.get, async () => {
      try {
        const config = GlobalShortcut.getInstance().getShortcutConfig();
        // 渲染端契约：{ success, data: { toggle } }——useShortcutConfig.loadShortcutConfig
        // 读 data.toggle，缺失时前端回退默认 Ctrl+Alt+P。
        return { success: true, data: { toggle: config.toggleWindow } };
      } catch (error) {
        ctx.log.error('shortcut:get 失败', error);
        return { success: false, error: String(error) };
      }
    });

    ipcMain.handle(shortcutChannels.set, async (_, key: unknown, accelerator: unknown) => {
      try {
        // 键白名单：只收渲染端契约键 'toggle'（映射主进程 toggleWindow 档）。
        // 其他键（含 __proto__ / constructor 等注入形态）一律拒绝。
        if (key !== 'toggle') {
          return { success: false, error: '未知的快捷键配置键' };
        }
        if (typeof accelerator !== 'string') {
          return { success: false, error: '加速键必须是字符串' };
        }
        const normalized = accelerator.trim();
        if (!normalized || normalized.length > ACCELERATOR_MAX_LENGTH) {
          return { success: false, error: '加速键为空或超出长度上限' };
        }
        const ok = GlobalShortcut.getInstance().updateShortcut('toggleWindow', normalized);
        if (!ok) {
          return { success: false, error: '快捷键更新失败' };
        }
        return { success: true };
      } catch (error) {
        ctx.log.error('shortcut:set 失败', error);
        return { success: false, error: String(error) };
      }
    });
}
