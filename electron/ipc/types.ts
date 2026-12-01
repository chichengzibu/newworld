/**
 * IpcContext —— IPC 域注册函数的共享依赖
 * ═══════════════════════════════════════════════════════════════
 * 【为什么要拆 IpcServer】
 * 拆分前是单个 3424 行的 `registerHandlers()`，里面塞了 216 个
 * `ipcMain.handle(...)`。改任何一处都要在三千行里 grep，且
 * 两个域重名 channel 时没人看得出来。
 *
 * 【为什么用显式上下文，而不是 import 一堆单例】
 * 各域 handler 实际只依赖三样东西：
 *   · log           —— 233 处调用，统一日志
 *   · novaBoot      —— 只有 nova 握手一处用
 *   · 各自的领域单例 —— 在模块内部 import 即可，不必走上下文
 * 显式传这三个，好处是：
 *   ① 域模块不 import IpcServer → **零循环依赖**
 *   ② 单测可以直接构造 ctx，不用起整个 IpcServer
 *
 * 【注册契约】
 * 每个域导出一个 `registerXxxIpc(ctx: IpcContext): void`，
 * 只做 ipcMain.handle 注册，不持有状态、不做初始化。
 * 由 IpcServer.registerHandlers() 按顺序调用。
 */

import type { LogManager } from '../core/LogManager'

/**
 * NOVA #003-C · M2 BootDirector 桥接接口。
 *
 * 【为什么定义在这里而不是 IpcServer.ts】
 * 拆分后 nova 域的注册函数需要这个类型，但域模块**不能 import IpcServer**
 * （否则循环依赖）。原先它定义在 IpcServer.ts:93，现在移到这里，
 * IpcServer 侧改为 re-export，保持既有 import 路径不变。
 */
export interface NovaBootBridge {
  /** nova:renderer-ready → BootDirector.markRendererReady() */
  markRendererReady(): void
}

export interface IpcContext {
  /** 统一日志（域内用它替代 this.log） */
  log: LogManager
  /**
   * Nova 启动桥 —— 只有 nova 域的 renderer-ready 握手需要。
   * 可为 null（未接线时）。
   */
  novaBoot: NovaBootBridge | null
}
