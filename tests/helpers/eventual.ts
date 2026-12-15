/**
 * 确定性等待原语（测试基础设施面, inc-401 集中）。
 *
 * 背景: 集成测试曾用固定 setTimeout 休眠等待异步事件到达
 * (子进程通知 / SSE 推送 / store 异步动作)。全量套件负载下事件到达
 * 可能超出固定预算, 产生时序 flake(inc-399 记录过一例
 * McpResourceUpdatedEvent); 固定休眠同时拖慢正常路径(必须睡满预算)。
 * 行业实践同向: testing-library waitFor 以轮询条件替代固定等待
 * (https://testing-library.com/docs/dom-testing-library/api-async/),
 * box/flaky 等工具把 flaky 归因到"对时间而非对状态断言"。
 *
 * 纪律:
 * - waitFor / waitForEvent 轮询可观察条件, 等待时长随真实到达自适应,
 *   不再与机器负载绑定;
 * - waitFor 保留布尔返回语义(mcp 矩阵测试依赖 `const ok = await waitFor(...)`);
 * - waitForEvent 超时抛出带说明的错误, 失败直接指向"哪个事件没到达",
 *   而非下游 diff 断言;
 * - 两者共用同一轮询循环: 先判条件 → 再判期限 → 休眠一拍。
 */

export interface WaitForEventOptions {
  /** 等待上限毫秒, 缺省 5s。全量套件单 worker 负载下事件到达可被拉长, 预算须宽于正常值一个量级。 */
  timeoutMs?: number
  /** 轮询间隔毫秒, 缺省 25ms。间隔只影响检测延迟, 不影响正确性。 */
  intervalMs?: number
}

/**
 * 轮询条件直到成立或超时。返回是否成立(不抛出)。
 * 自 tests/helpers/mcp-process-injection.ts 集中迁移(inc-401), 签名与语义不变。
 */
export async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs: number,
  intervalMs = 250,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await predicate()) return true
    if (Date.now() >= deadline) return false
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
}

/**
 * 等待事件到达变体: 条件成立则立即返回, 超时抛出带说明的错误。
 * 用于"固定休眠后断言事件已到达"的 flaky 模式替换(inc-401)。
 */
export async function waitForEvent(
  predicate: () => boolean | Promise<boolean>,
  message: string,
  options: WaitForEventOptions = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 5_000
  const intervalMs = options.intervalMs ?? 25
  const ok = await waitFor(predicate, timeoutMs, intervalMs)
  if (!ok) throw new Error(`${message}(等待上限 ${timeoutMs}ms)`)
}
