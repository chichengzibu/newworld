/**
 * New World - Connector / CalendarConnector
 *
 * 日历连接器。**当前未接入任何日历 API**，因此所有 verb 都如实返回不可用。
 *
 * 【为什么不再返回假数据】
 * 此前的实现是 `ok: true` + 硬编码的"今日会议/午休/项目复盘"三条记录。
 * 后果很严重：
 *   · D3RemoteCommand 会调它，用户问"今天有什么安排"会得到**编造的日程**
 *   · 返回 ok:true 意味着调用方（含模型）会当成真实结果继续推理
 *   · 用户没有任何途径分辨这是假的 —— 这比直接报错危险得多
 *
 * 【现在的行为】
 * ok:false + 明确原因。调用方必须把"日历未接入"如实告诉用户，
 * 而不是伪造一份看起来合理的答案。
 *
 * 【接入真实 API 时该做什么】
 *   1. 在 ConfigStore 增加 connector.calendar.{provider, credentials}
 *   2. 把下面 unavailable() 换成真实 provider 调用
 *   3. 至少覆盖 list_today / list_upcoming，其余 verb 可按需
 *   4. 单测必须用 mock provider，不能打真实网络
 */

import { LogManager } from '../core/LogManager'
import type {
  Connector,
  ConnectorIntent,
  ConnectorContext,
  ConnectorResult,
} from '../contracts/types'

/** 统一的"未接入"结果 —— 显式失败，绝不伪造数据 */
function unavailable(verb: string): ConnectorResult {
  return {
    ok: false,
    error: `日历未接入：无法执行 ${verb}。请在设置中配置日历服务后重试。`,
  }
}

export class CalendarConnector implements Connector {
  public readonly id: string = 'calendar'
  private log = LogManager.getInstance()

  async execute(
    intent: ConnectorIntent,
    _ctx: ConnectorContext,
  ): Promise<ConnectorResult> {
    this.log.warn(
      `CalendarConnector: ${intent.verb} 被调用，但未接入任何日历 API —— 返回不可用（不伪造数据）`,
    )
    switch (intent.verb) {
      case 'list_today':
      case 'list_upcoming':
      case 'add_event':
      case 'find_free_slot':
        return unavailable(intent.verb)
      default:
        return { ok: false, error: `unknown verb: ${intent.verb}` }
    }
  }
}
