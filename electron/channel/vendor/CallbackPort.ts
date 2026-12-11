/**
 * New World - Channel / vendor / CallbackPort
 *
 * 回调端点监听端口归一化共享纯函数(inc-26 引入,inc-28 移入本模块供企微/飞书共用)。
 * 使用方:vendor/WechatWorkCallbackServer、vendor/FeishuCallbackServer。
 */

/**
 * inc-26:回调监听端口归一化 —— 0 表示由 OS 每次启动自动分配(临时端口);
 * 1-65535 的整数按固定监听使用(回调 URL 跨重启稳定);其余值一律回落 0。
 */
export function normalizeCallbackPort(input: unknown): number {
  if (typeof input !== 'number' || !Number.isInteger(input)) return 0
  if (input < 0 || input > 65535) return 0
  return input
}
