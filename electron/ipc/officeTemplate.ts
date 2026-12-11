/**
 * IPC 域:用户 Office 模板目录(officeTemplate:*,5 个)
 *
 * 【承载】list / refresh / remove / preview / import-master。
 * 【口径】模板是惰性数据(纯字体 + 颜色令牌,无可执行代码),风险面远小于
 *   插件域;清单无效的文件以 errors 如实列出,不静默丢弃。
 * 【删除】remove 删模板目录下的单个 JSON 文件并清理 masters/ 里的母版
 *   原件;内置模板不可删除,id 必须匹配文件名模式(无路径穿越面)。
 * 【母版导入】import-master 只接受本地路径(渲染层先经 dialog:openFile
 *   选文件);解析、存档、写清单、重扫都在目录服务里 fail-closed 完成。
 * 【P1-10】channel 字符串收拢到 ./channelRegistry 的 officeTemplateChannels(inc-126),
 *   本文件 handler 一律引用常量;请求/响应契约见 registry 的 schema。
 */
import { ipcMain } from 'electron'
import { UserTemplateCatalog } from '../agent/artifacts/userTemplates'
import { OFFICE_TEMPLATE_IDS, resolveOfficeTemplate } from '../agent/artifacts/officeTemplates'
import { officeTemplateChannels } from './channelRegistry'
import type { IpcContext } from './types'

export function registerOfficeTemplateIpc(ctx: IpcContext): void {
  // 目录视图(内置 + 用户 + 无效条目)
  ipcMain.handle(officeTemplateChannels.list, async () => {
    try {
      const catalog = UserTemplateCatalog.getInstance()
      await catalog.ensureScanned()
      return { success: true, data: catalog.view() }
    } catch (error) {
      ctx.log.error('officeTemplate:list 失败', error)
      return { success: false, error: String(error) }
    }
  })

  // 重新扫描(用户手动增删模板文件后)
  ipcMain.handle(officeTemplateChannels.refresh, async () => {
    try {
      const catalog = UserTemplateCatalog.getInstance()
      await catalog.refresh()
      return { success: true, data: catalog.view() }
    } catch (error) {
      ctx.log.error('officeTemplate:refresh 失败', error)
      return { success: false, error: String(error) }
    }
  })

  // 主题预览:内置或用户 id → 完整令牌(惰性加载,仅预览时取)
  ipcMain.handle(officeTemplateChannels.preview, async (_, id: string) => {
    try {
      const templateId = String(id ?? '')
      const builtin = resolveOfficeTemplate(templateId)
      if (builtin.ok && (OFFICE_TEMPLATE_IDS as readonly string[]).includes(templateId)) {
        return { success: true, data: builtin.template }
      }
      const catalog = UserTemplateCatalog.getInstance()
      await catalog.ensureScanned()
      const theme = catalog.get(templateId)
      if (theme) return { success: true, data: theme }
      return { success: false, error: `模板不存在: ${templateId}` }
    } catch (error) {
      ctx.log.error('officeTemplate:preview 失败', error)
      return { success: false, error: String(error) }
    }
  })

  // 删除用户模板(内置拒绝)→ 返回删除后的目录视图
  ipcMain.handle(officeTemplateChannels.remove, async (_, id: string) => {
    try {
      const catalog = UserTemplateCatalog.getInstance()
      const result = await catalog.remove(String(id ?? ''))
      if (!result.ok) return { success: false, error: result.error }
      return { success: true, data: catalog.view() }
    } catch (error) {
      ctx.log.error('officeTemplate:remove 失败', error)
      return { success: false, error: String(error) }
    }
  })

  // 导入真实 OOXML 母版(渲染层先经 dialog:openFile 选文件,再传路径)
  // → 返回新条目与最新目录视图
  ipcMain.handle(officeTemplateChannels.importMaster, async (_, filePath: unknown) => {
    try {
      const catalog = UserTemplateCatalog.getInstance()
      const result = await catalog.importMasterFromFile(String(filePath ?? ''))
      if (!result.ok) return { success: false, error: result.error }
      return { success: true, data: { entry: result.entry, view: catalog.view() } }
    } catch (error) {
      ctx.log.error('officeTemplate:import-master 失败', error)
      return { success: false, error: String(error) }
    }
  })
}
