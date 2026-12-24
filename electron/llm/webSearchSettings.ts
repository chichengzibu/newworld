/**
 * New World - 联网搜索开关（v4.8）
 *
 * 语义对齐 ChatGPT / Claude / WorkBuddy：联网搜索是一个「给模型用的能力开关」，
 * 不是让用户自己输关键词的页面。开关状态存 ConfigStore 的 `nova.webSearch.enabled`，
 * 默认关闭（尊重隐私与成本；用户开启即视为授权模型联网检索）。
 *
 * inc-439 起独立搜索页(/search)已退役：联网检索只保留对话框工具条这一个开关，
 * 开启即授权模型自主调用 web_search / web_fetch，结果作为不可信外部内容回注。
 */
import { ConfigStore } from '../core/ConfigStore'

const KEY = 'nova.webSearch.enabled'

/** 默认关闭：模型默认不联网，用户显式开启才授权 */
export function isWebSearchEnabled(): boolean {
  try {
    const v = ConfigStore.getInstance().get(KEY)
    return v === true
  } catch {
    return false
  }
}

export function setWebSearchEnabled(enabled: boolean): boolean {
  try {
    ConfigStore.getInstance().set(KEY, !!enabled)
    return true
  } catch {
    return false
  }
}

export function getWebSearchSettings(): { enabled: boolean } {
  return { enabled: isWebSearchEnabled() }
}
