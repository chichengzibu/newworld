/**
 * New World - MCP server 名称策略 (inc-147 对抗矩阵:工具名碰撞/影子化)
 *
 * 【为什么 server 名是安全边界】
 * MCP 工具以 qualified name `server__tool` 进入 LLM 工具表(见 agent/McpToolAdapter.ts)。
 * server 名是 qualified name 的第一段,同时承担三个角色:
 *   1. 工具身份前缀 —— parseMcpToolName 按第一个 `__` 切分还原 server/tool;
 *   2. 工具移除前缀 —— LlmAgentBrain.removeMcpToolsOfServer 在 server 停用时按 `server__` 前缀移除;
 *   3. 命名空间边界 —— 插件工具 qualified name 固定为 `plugin__<id>__<tool>`(见 plugin/PluginToolAdapter.ts)。
 * server 名不受约束时,恶意或粗心的配置可以:
 *   - 制造跨 server qualified name 歧义:server "a__b" + tool "c" 与 server "a" + tool "b__c"
 *     产生同一 qualified name,parse 与前缀移除都会认错身份(先到先得、身份漂移);
 *   - 注册名为 "plugin" 的 server 蹲占插件工具名:启动时 MCP 同步先于插件激活,蹲占是
 *     系统性的;确认对话框显示的是无法区分的 qualified name,用户分不清自己确认的是
 *     插件工具还是冒名者;
 *   - 内置工具不受此威胁:内置名不含 `__`(不变量测试钉住),qualified name 不可能与
 *     内置名精确相等;且 syncMcpTools 有内置优先同名跳过 —— 双保险。
 *
 * 【策略(fail-closed,两类入口校验)】
 *   - 名字必须是非空字符串(trim 后);
 *   - 不得包含 `__`(qualified name 分隔符)—— 一刀切消除上述歧义:qualified name
 *     的第一段唯一确定 server,parse 与前缀移除因此精确;
 *   - 不得为 "plugin" 且不得以 "plugin__" 开头(插件工具命名空间保留)。`__` 已禁时
 *     "plugin" 是唯一能与插件命名空间相撞的名字,前缀检查是纵深防御。
 * 校验入口:McpConfigStore.add(配置时)与 McpManager.startServer/startServerOnce
 * (运行时,含 IPC 注入的任意配置与重连路径)。历史遗留的含 `__` 配置在启动时被
 * 明确拒绝,用户改名即可 —— 不做静默迁移。
 */

/** MCP 工具 qualified name 分隔符 —— 双下划线,避开冒号在 function name 里的兼容问题 */
export const MCP_NAME_SEPARATOR = '__'

/** 保留的插件工具命名空间前缀(插件 qualified name = `plugin__<id>__<tool>`) */
export const PLUGIN_NAMESPACE_PREFIX = 'plugin'

/**
 * 校验 MCP server 名称,违反策略抛 Error(调用方决定呈现方式:IPC 返 success:false、启动日志 WARN)。
 * 大小写敏感:provider function name 大小写敏感,`Plugin` 与 `plugin` 是不同名字,不构成撞名。
 */
export function validateMcpServerName(name: unknown): void {
  if (typeof name !== 'string' || name.trim().length === 0) {
    throw new Error('MCP server 名称必须是非空字符串')
  }
  if (name.includes(MCP_NAME_SEPARATOR)) {
    throw new Error(
      `MCP server 名称不能包含 "${MCP_NAME_SEPARATOR}"(工具 qualified name 分隔符,会造成工具命名空间歧义): ${name}`,
    )
  }
  if (
    name === PLUGIN_NAMESPACE_PREFIX
    || name.startsWith(`${PLUGIN_NAMESPACE_PREFIX}${MCP_NAME_SEPARATOR}`)
  ) {
    throw new Error(
      `MCP server 名称 "${name}" 属于保留的插件工具命名空间(plugin__<id>__<tool>),请改名`,
    )
  }
}