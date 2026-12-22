/**
 * IPC 域:用户级生命周期 hooks(hooks:*,6 个,inc-413)
 *
 * 【承载】list / setEnabled(总开关) / add / update / remove / test(试运行)。
 * 【口径】
 *   · 校验在 HookConfigStore.fail-closed: 非法输入 throw → success:false,
 *     中文原因直接给 UI(与 plugin/schedule 域同款 handler 包装);
 *   · test 用合成载荷跑一条已存规则, 返回完整 HookOutcome(退出码/裁决/
 *     截断输出), 供用户在依赖它之前先核对 —— 不产生工具链副作用;
 *   · 规则变更只落盘, 引擎每次工具调用现读(用户规则 + 插件 hooks 提供者
 *     合并, inc-428), 无需重启。
 * 【信任】hook 命令以用户权限在本机 shell 执行(与 Claude Code hooks 同一
 * 信任模型): UI 如实呈现风险, 总开关可一键停用全部规则; 每次实际运行
 * 落统一审计账本 userData/audit/openclaw.audit.jsonl, kind:'hook'
 * (HookEngine 纪律 2;inc-428 起与命令决策/MCP/网络归因同账本)。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 hookChannels,
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */
import { ipcMain } from 'electron'
import { HookConfigStore } from '../hooks/HookConfigStore'
import { HookEngine } from '../hooks/HookEngine'
import type { HookRuleInput } from '../hooks/HookTypes'
import { hookChannels } from './channelRegistry'
import type { IpcContext } from './types'

export function registerHooksIpc(ctx: IpcContext): void {
  // 规则快照(总开关 + 规则列表)
  ipcMain.handle(hookChannels.list, () => {
    try {
      return { success: true, data: HookConfigStore.getInstance().getSnapshot() }
    } catch (error) {
      ctx.log.error('hooks:list 失败', error)
      return { success: false, error: String(error) }
    }
  })

  // 总开关:临时停用全部规则(规则本体保留)
  ipcMain.handle(hookChannels.setEnabled, (_, payload: { enabled?: boolean }) => {
    try {
      const enabled = payload?.enabled === true
      return { success: true, data: HookConfigStore.getInstance().setEnabled(enabled) }
    } catch (error) {
      ctx.log.error('hooks:setEnabled 失败', error)
      return { success: false, error: String(error) }
    }
  })

  // 新增规则(存储生成 id;校验 fail-closed)
  ipcMain.handle(hookChannels.add, (_, payload: unknown) => {
    try {
      return { success: true, data: HookConfigStore.getInstance().addRule((payload ?? {}) as HookRuleInput) }
    } catch (error) {
      ctx.log.error('hooks:add 失败', error)
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  // 更新规则(合并语义:未提供字段沿用现值)
  ipcMain.handle(hookChannels.update, (_, payload: { id?: string; patch?: unknown }) => {
    try {
      const id = typeof payload?.id === 'string' ? payload.id : ''
      if (!id) return { success: false, error: '缺少规则 id' }
      return {
        success: true,
        data: HookConfigStore.getInstance().updateRule(id, (payload?.patch ?? {}) as HookRuleInput),
      }
    } catch (error) {
      ctx.log.error('hooks:update 失败', error)
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  // 删除规则
  ipcMain.handle(hookChannels.remove, (_, payload: { id?: string }) => {
    try {
      const id = typeof payload?.id === 'string' ? payload.id : ''
      if (!id) return { success: false, error: '缺少规则 id' }
      return { success: true, data: HookConfigStore.getInstance().removeRule(id) }
    } catch (error) {
      ctx.log.error('hooks:remove 失败', error)
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
  })

  // 试运行:合成载荷跑一条规则, 回完整结果供核对
  ipcMain.handle(hookChannels.test, async (_, payload: { id?: string }) => {
    try {
      const id = typeof payload?.id === 'string' ? payload.id : ''
      if (!id) return { success: false, error: '缺少规则 id' }
      const rule = HookConfigStore.getInstance().getSnapshot().rules.find((item) => item.id === id)
      if (!rule) return { success: false, error: `hook 规则不存在: ${id}` }
      const outcome = await HookEngine.getInstance().runTest(rule)
      return { success: true, data: { outcome } }
    } catch (error) {
      ctx.log.error('hooks:test 失败', error)
      return { success: false, error: String(error) }
    }
  })
}
