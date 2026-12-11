/**
 * New World - Agent tools 索引 (M1 v0.1)
 *
 * 工具集演进:
 *   M1 v0.1  5 工具对齐 ClaudeCode: Read / Edit / Bash / Glob / Grep
 *   M4-A     + load_skill（渐进披露）
 *   P3       + parallel_subtasks（多 agent 编排）
 *   P3-补短  + create_artifact（真 docx/xlsx/pptx）
 *   v4.8     + web_search（联网检索）
 *   v4.11    + web_fetch（网页正文抓取）
 *   v4.14    + browser（应用内浏览器 DOM 操作）+ screen（多模态屏幕理解）
 *   v4.18    + memory_read（记忆渐进披露：按 id 取全文）+ memory_write（记忆自编辑）
 *   v4.19    + computer_use（Windows 前台桌面输入，逐次审批）
 *   v4.20    + create_artifact_batch（批量套版 mail-merge：模板 + 数据 → N 份成品）
 *   inc-41    + read_email / read_calendar（连接器只读能力进入 agent 工具环）
 *   inc-42    + send_email（邮件发送，confirm 门控）
 *   inc-46    + read_webdav_files / read_webdav_file（云盘只读能力进入 agent 工具环）
 *   inc-47    + write_webdav_file（云盘写入路径，confirm 门控）
 *   inc-50    + read_github_repos / read_github_issues / read_github_issue（GitHub 只读能力进入 agent 工具环）
 *   inc-51    + create_github_issue / comment_github_issue（GitHub 写入路径，confirm 门控）
 *   inc-55    + read_github_pulls / read_github_pull（GitHub PR 只读能力进入 agent 工具环）
 *   inc-56    + merge_github_pull / close_github_pull / reopen_github_pull（GitHub PR 写入路径，confirm 门控）
 *   inc-57    + close_github_issue / reopen_github_issue（GitHub issue 关闭/重开，confirm 门控）
 *   inc-58    + download_email_attachment（邮件附件下载落盘，confirm 门控）
 *   inc-60    + delete_webdav_file（云盘文件删除，confirm 门控，高危不可恢复）
 *   inc-61    + create_webdav_folder（云盘目录创建，confirm 门控）
 *   inc-52    + find_calendar_free_slots（日历闲忙查询进入 agent 工具环，只读计算）
 *   inc-211   + memory_graph / memory_community / memory_timeline（深度记忆查询工具面暴露：实体图谱/社区摘要/时序回放，全只读 auto）
 *   inc-223   + memory_search（模型主动记忆搜索：关键词召回 + 摘要菜单 + 显式参考时刻，openclaw memory_search 工具面等价，只读 auto）
 */
export { ReadTool, ReadToolMetadata } from './ReadTool'
export { EditTool, EditToolMetadata } from './EditTool'
export { BashTool, BashToolMetadata } from './BashTool'
export { GlobTool, GlobToolMetadata } from './GlobTool'
export { GrepTool, GrepToolMetadata } from './GrepTool'
export { LoadSkillTool, LoadSkillToolMetadata } from './LoadSkillTool'
export { ParallelSubtasksTool, ParallelSubtasksToolMetadata } from './ParallelSubtasksTool'
export { CreateArtifactTool, CreateArtifactToolMetadata } from './CreateArtifactTool'
export { CreateArtifactBatchTool, CreateArtifactBatchToolMetadata } from './CreateArtifactBatchTool'
export { WebSearchTool } from './WebSearchTool'
export { WebFetchTool, extractText as extractHtmlText } from './WebFetchTool'
export { BrowserTool, BrowserToolMetadata } from './BrowserTool'
export { ScreenTool, ScreenToolMetadata } from './ScreenTool'
export { MemoryReadTool, MemoryReadToolMetadata } from './MemoryReadTool'
export { MemoryWriteTool, MemoryWriteToolMetadata } from './MemoryWriteTool'
export { MemoryGraphTool, MemoryGraphToolMetadata } from './MemoryGraphTool'
export { MemoryCommunityTool, MemoryCommunityToolMetadata } from './MemoryCommunityTool'
export { MemoryTimelineTool, MemoryTimelineToolMetadata } from './MemoryTimelineTool'
export { MemorySearchTool, MemorySearchToolMetadata } from './MemorySearchTool'
export { ComputerUseTool, ComputerUseToolMetadata } from './ComputerUseTool'
export { EmailReadTool, EmailReadToolMetadata } from './EmailReadTool'
export { CalendarReadTool, CalendarReadToolMetadata } from './CalendarReadTool'
export { CalendarFreeSlotsTool, CalendarFreeSlotsToolMetadata } from './CalendarReadTool'
export { SendEmailTool, SendEmailToolMetadata } from './SendEmailTool'
export { WebDavFilesTool, WebDavFilesToolMetadata } from './WebDavReadTool'
export { WebDavFileTool, WebDavFileToolMetadata } from './WebDavReadTool'
export { WebDavWriteTool, WebDavWriteToolMetadata } from './WebDavWriteTool'
export { GitHubReposTool, GitHubReposToolMetadata } from './GitHubReadTool'
export { GitHubIssuesTool, GitHubIssuesToolMetadata } from './GitHubReadTool'
export { GitHubIssueTool, GitHubIssueToolMetadata } from './GitHubReadTool'
export { GitHubPullsTool, GitHubPullsToolMetadata } from './GitHubReadTool'
export { GitHubPullTool, GitHubPullToolMetadata } from './GitHubReadTool'
export { GitHubCreateIssueTool, GitHubCreateIssueToolMetadata } from './GitHubWriteTool'
export { GitHubCommentIssueTool, GitHubCommentIssueToolMetadata } from './GitHubWriteTool'
export { GitHubMergePullTool, GitHubMergePullToolMetadata } from './GitHubWriteTool'
export { GitHubClosePullTool, GitHubClosePullToolMetadata } from './GitHubWriteTool'
export { GitHubReopenPullTool, GitHubReopenPullToolMetadata } from './GitHubWriteTool'
export { GitHubCloseIssueTool, GitHubCloseIssueToolMetadata } from './GitHubWriteTool'
export { GitHubReopenIssueTool, GitHubReopenIssueToolMetadata } from './GitHubWriteTool'
export { DownloadEmailAttachmentTool, DownloadEmailAttachmentToolMetadata } from './DownloadEmailAttachmentTool'
export { WebDavDeleteTool, WebDavDeleteToolMetadata } from './WebDavDeleteTool'
export { WebDavMkdirTool, WebDavMkdirToolMetadata } from './WebDavMkdirTool'
export type { PiPiTool, ToolExecResult, ProducedArtifact, RuntimeToolContext } from './Tool'

import { ReadTool } from './ReadTool'
import { EditTool } from './EditTool'
import { BashTool } from './BashTool'
import { GlobTool } from './GlobTool'
import { GrepTool } from './GrepTool'
import { LoadSkillTool } from './LoadSkillTool'
import { ParallelSubtasksTool } from './ParallelSubtasksTool'
import { CreateArtifactTool } from './CreateArtifactTool'
import { CreateArtifactBatchTool } from './CreateArtifactBatchTool'
import { WebSearchTool } from './WebSearchTool'
import { WebFetchTool } from './WebFetchTool'
import { BrowserTool } from './BrowserTool'
import { ScreenTool } from './ScreenTool'
import { MemoryReadTool } from './MemoryReadTool'
import { MemoryWriteTool } from './MemoryWriteTool'
import { MemoryGraphTool } from './MemoryGraphTool'
import { MemoryCommunityTool } from './MemoryCommunityTool'
import { MemoryTimelineTool } from './MemoryTimelineTool'
import { MemorySearchTool } from './MemorySearchTool'
import { ComputerUseTool } from './ComputerUseTool'
import { EmailReadTool } from './EmailReadTool'
import { CalendarReadTool, CalendarFreeSlotsTool } from './CalendarReadTool'
import { SendEmailTool } from './SendEmailTool'
import { WebDavFilesTool, WebDavFileTool } from './WebDavReadTool'
import { WebDavWriteTool } from './WebDavWriteTool'
import { GitHubReposTool, GitHubIssuesTool, GitHubIssueTool, GitHubPullsTool, GitHubPullTool } from './GitHubReadTool'
import { GitHubCreateIssueTool, GitHubCommentIssueTool, GitHubMergePullTool, GitHubClosePullTool, GitHubReopenPullTool, GitHubCloseIssueTool, GitHubReopenIssueTool } from './GitHubWriteTool'
import { DownloadEmailAttachmentTool } from './DownloadEmailAttachmentTool'
import { WebDavDeleteTool } from './WebDavDeleteTool'
import { WebDavMkdirTool } from './WebDavMkdirTool'
import type { PiPiTool } from './Tool'
import { ConfigStore } from '../../core/ConfigStore'

/** 内置工具实例数组 — LlmAgentBrain / ToolRegistry 用
 *  (M4-A: load_skill 渐进披露; P3: parallel_subtasks 多 agent 编排入口;
 *   P3-补短: create_artifact 真 docx/xlsx/pptx 成品交付;
 *   v4.8: web_search 联网搜索 —— 由开关决定是否进入本次 run 的白名单;
 *   v4.11: web_fetch 网页正文抓取 —— 补上「模型读网页」这条刚需路径;
 *   v4.14: browser 应用内浏览器 DOM 操作 + screen 多模态屏幕理解;
 *   v4.20: create_artifact_batch 批量套版 —— 模板 + 数据 → N 份成品;
 *   inc-41: read_email / read_calendar —— 连接器只读能力进入 agent 工具环;
 *   inc-42: send_email —— 邮件发送（confirm 门控，UI 每次发送前确认）;
 *   inc-46: read_webdav_files / read_webdav_file —— 云盘只读能力进入 agent 工具环;
 *   inc-47: write_webdav_file —— 云盘文本上传（confirm 门控，UI 每次上传前确认）;
 *   inc-50: read_github_repos / read_github_issues / read_github_issue —— GitHub 只读能力进入 agent 工具环;
 *   inc-51: create_github_issue / comment_github_issue —— GitHub 写入路径 v1（confirm 门控，UI 每次创建/评论前确认）;
 *   inc-55: read_github_pulls / read_github_pull —— GitHub PR 只读能力进入 agent 工具环;
 *   inc-56: merge_github_pull / close_github_pull / reopen_github_pull —— GitHub PR 写入路径 v1（confirm 门控，合并不可轻易撤回）;
 *   inc-57: close_github_issue / reopen_github_issue —— GitHub issue 关闭/重开（confirm 门控，只改状态不删除内容）;
 *   inc-58: download_email_attachment —— 邮件附件下载落盘（confirm 门控，工作区内不覆盖）;
 *   inc-60: delete_webdav_file —— 云盘文件删除（confirm 门控，高危不可恢复，仅文件）;
 *   inc-52: find_calendar_free_slots —— 日历闲忙查询（只读计算，基于订阅真实日程）;
 *   inc-211: memory_graph / memory_community / memory_timeline —— 深度记忆查询（只读派生索引查询，无副作用，auto 放行）;
 *   inc-223: memory_search —— 模型主动记忆搜索（关键词召回 + 摘要菜单 + 显式参考时刻，只读，auto 放行）) */
export const BUILTIN_TOOLS: PiPiTool[] = [
  new ReadTool(),
  new EditTool(),
  new BashTool(),
  new GlobTool(),
  new GrepTool(),
  new LoadSkillTool(),
  new ParallelSubtasksTool(),
  new CreateArtifactTool(),
  new CreateArtifactBatchTool(),
  new WebSearchTool(),
  // inc-158: web_fetch 显式配置放行内网抓取(默认 false = 拒绝回环/内网/链路本地;
  //  主机级 SSRF 边界见 electron/agent/tools/ssrfGuard.ts)
  new WebFetchTool({ allowPrivateNetwork: () => ConfigStore.getInstance().get('network.webFetchAllowPrivateNetwork') === true }),
  new BrowserTool(),
  new ScreenTool(),
  new MemoryReadTool(),
  new MemoryWriteTool(),
  // inc-211: 深度记忆查询进入 agent 工具环（实体图谱/社区摘要/时序回放，全只读 auto 放行）
  new MemoryGraphTool(),
  new MemoryCommunityTool(),
  new MemoryTimelineTool(),
  // inc-223: 模型主动记忆搜索进入 agent 工具环（关键词召回 + 摘要菜单，只读 auto 放行）
  new MemorySearchTool(),
  new ComputerUseTool(),
  // inc-41: 连接器只读能力进入 agent 工具环（邮件 IMAP / 日历 ICS）
  new EmailReadTool(),
  new CalendarReadTool(),
  // inc-52: 日历闲忙查询进入 agent 工具环（只读计算，无需新凭据）
  new CalendarFreeSlotsTool(),
  // inc-42: 邮件写入进入 agent 工具环（发送经 ToolGate confirm 门控）
  new SendEmailTool(),
  // inc-46: 云盘只读能力进入 agent 工具环（WebDAV 目录列举 / 文本读取）
  new WebDavFilesTool(),
  new WebDavFileTool(),
  // inc-47: 云盘写入进入 agent 工具环（文本上传经 ToolGate confirm 门控）
  new WebDavWriteTool(),
  // inc-50: GitHub 只读能力进入 agent 工具环（仓库/issue 列表与详情）
  new GitHubReposTool(),
  new GitHubIssuesTool(),
  new GitHubIssueTool(),
  // inc-55: GitHub PR 只读能力进入 agent 工具环（PR 列表与详情）
  new GitHubPullsTool(),
  new GitHubPullTool(),
  // inc-51: GitHub 写入进入 agent 工具环（创建/评论经 ToolGate confirm 门控）
  new GitHubCreateIssueTool(),
  new GitHubCommentIssueTool(),
  // inc-56: GitHub PR 写入进入 agent 工具环（合并/关闭/重开经 ToolGate confirm 门控）
  new GitHubMergePullTool(),
  new GitHubClosePullTool(),
  new GitHubReopenPullTool(),
  // inc-57: GitHub issue 关闭/重开进入 agent 工具环（经 ToolGate confirm 门控）
  new GitHubCloseIssueTool(),
  new GitHubReopenIssueTool(),
  // inc-58: 邮件附件下载落盘进入 agent 工具环（经 ToolGate confirm 门控）
  new DownloadEmailAttachmentTool(),
  // inc-60: 云盘文件删除进入 agent 工具环（经 ToolGate confirm 门控，高危不可恢复）
  new WebDavDeleteTool(),
  // inc-61: 云盘目录创建进入 agent 工具环（经 ToolGate confirm 门控）
  new WebDavMkdirTool(),
]

/** 把 PiPiTool 列表转成 OpenAI-style LlmTool[] (LlmClient.chat.tools 字段用) */
export function toolsToLlmSchema(tools: PiPiTool[]): Array<{
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}> {
  return tools.map(t => ({
    type: 'function' as const,
    function: {
      name: t.metadata.name,
      description: t.metadata.description,
      parameters: t.metadata.parametersJson,
    },
  }))
}
