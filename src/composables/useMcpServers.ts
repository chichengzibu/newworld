/**
 * New World - MCP Server 管理 composable
 *
 * 自 Settings.vue 机械抽出(代码结构整理):MCP server 列表加载 / 新增-编辑对话框 /
 * 保存(新增与更新双路径) / 删除确认门 / 连接测试 / 运行态加载(inc-172:
 * mcp:list-servers 此前零消费者) / 运行时控制(inc-174:mcp:start-server/stop-server/
 * start-all-enabled/stop-all 此前零消费者)。消息文案保持原样
 * (硬编码中文,与抽出源同口径);模板绑定名不变。
 */
import { ref } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';

/**
 * MCP server 运行态(inc-172)——electron/mcp/types.ts McpServerStatus 的渲染端镜像
 * (preload 返回 IpcResponse<any[]>,此处为 UI 消费面的类型声明)。
 */
export interface McpServerRuntimeStatus {
  name: string;
  state: 'stopped' | 'starting' | 'ready' | 'crashed' | 'stopping';
  pid: number | null;
  startedAt: number | null;
  lastError: string | null;
  toolCount: number;
  transport: 'stdio' | 'http' | 'sse';
  resourceCount: number;
  promptCount: number;
  capabilities: Record<string, unknown>;
}

/**
 * MCP 工具条目(inc-180:mcp:list-tools 检视图)——McpTool 的渲染端消费面投影。
 * inputSchema 仅消费 required(必填参数提示),逐字段防御归一在 handleInspectServer 完成。
 */
export interface McpToolItem {
  name: string;
  description: string;
  inputSchema?: { required?: unknown; properties?: unknown };
}

/**
 * MCP 提示词条目(inc-182:mcp:list-prompts 检视图)——McpPrompt 的渲染端消费面投影。
 * arguments 仅消费 name/required(参数提示),逐字段防御归一在 handleInspectServer 完成。
 */
export interface McpPromptItem {
  name: string;
  description: string;
  arguments: Array<{ name: string; required: boolean }>;
}

/**
 * MCP 资源条目(inc-182:mcp:list-resources 检视图)——McpResource 的渲染端消费面投影。
 * 只读发现呈 uri/名称/描述/mimeType;资源内容读取(read-resource)与提示词渲染后续切片。
 */
export interface McpResourceItem {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export function useMcpServers() {
  const mcpServers = ref<any[]>([]);
  const mcpDialogVisible = ref(false);
  const editingServer = ref<any>(null);
  // 运行态映射(inc-172):name → McpServerStatus。运行时无实例的 server 不在映射内,
  // 卡片侧按「无运行态信息」如实呈现,不臆造「未启动」。
  const mcpStatusByName = ref<Record<string, McpServerRuntimeStatus>>({});
  // 能力检视图(inc-180 工具 + inc-182 提示词/资源,三目录此前均零消费者)。对话框即时打开呈加载态,
  // 三目录并行预取后注入;卡片保持呈现式(不在卡片内取数),与本簇既有「宿主取数、卡片呈现」分工一致。
  const mcpToolsDialogVisible = ref(false);
  const inspectedServerName = ref('');
  const inspectedTools = ref<McpToolItem[]>([]);
  const inspectedPrompts = ref<McpPromptItem[]>([]);
  const inspectedResources = ref<McpResourceItem[]>([]);
  const mcpToolsLoading = ref(false);

  async function loadMcpServers(): Promise<void> {
    // 配置与运行态独立加载(inc-172):任一失败不阻塞另一路;
    // 运行态失败/API 缺失按既有失败口径保留原映射,不谎报状态。
    await Promise.all([loadMcpConfigList(), loadMcpServerStatus()]);
  }

  async function loadMcpConfigList(): Promise<void> {
    try {
      const result = await (window as any).electronAPI?.mcp?.list();
      if (result?.success && result?.data) {
        mcpServers.value = result.data;
      }
    } catch (error) {
      console.error('加载 MCP Server 失败:', error);
    }
  }

  async function loadMcpServerStatus(): Promise<void> {
    try {
      const api = (window as any).electronAPI?.mcp;
      if (typeof api?.listServers !== 'function') return; // API 缺失:不触碰既有映射,不谎报运行态
      const result = await api.listServers();
      if (result?.success && Array.isArray(result?.data)) {
        const map: Record<string, McpServerRuntimeStatus> = {};
        for (const s of result.data as McpServerRuntimeStatus[]) {
          if (s && typeof s.name === 'string') map[s.name] = s;
        }
        mcpStatusByName.value = map;
      }
      // success:false → 保留既有映射(与配置加载失败口径一致,错误时不清空)
    } catch (error) {
      console.error('加载 MCP 运行态失败:', error);
    }
  }

  function openAddDialog(): void {
    editingServer.value = null;
    mcpDialogVisible.value = true;
  }

  function openEditDialog(server: any): void {
    editingServer.value = { ...server };
    mcpDialogVisible.value = true;
  }

  async function handleSaveMcp(data: any): Promise<void> {
    try {
      let result;
      if (data.isEdit) {
        result = await (window as any).electronAPI?.mcp?.update(data);
      } else {
        result = await (window as any).electronAPI?.mcp?.add(data);
      }

      if (result?.success) {
        ElMessage.success(data.isEdit ? '更新成功' : '添加成功');
        mcpDialogVisible.value = false;
        loadMcpServers();
      } else {
        ElMessage.error(result?.error || '保存失败');
      }
    } catch (error) {
      console.error('保存 MCP Server 失败:', error);
      ElMessage.error('保存失败');
    }
  }

  async function handleDeleteServer(name: string): Promise<void> {
    try {
      await ElMessageBox.confirm(
        `确定要删除 MCP Server "${name}" 吗？`,
        '删除确认',
        {
          confirmButtonText: '删除',
          cancelButtonText: '取消',
          type: 'warning'
        }
      );

      const result = await (window as any).electronAPI?.mcp?.remove(name);
      if (result?.success) {
        ElMessage.success('删除成功');
        loadMcpServers();
      }
    } catch {}
  }

  async function handleTestServer(name: string): Promise<void> {
    try {
      const result = await (window as any).electronAPI?.mcp?.test(name);
      if (result?.success) {
        ElMessage.success('连接测试成功');
      } else {
        ElMessage.error('连接测试失败: ' + (result?.error || '未知错误'));
      }
      // inc-172: 测试后刷新运行态(测试探测可能改变实例状态;无论成败都如实重读)
      void loadMcpServerStatus();
    } catch (error) {
      console.error('测试 MCP Server 连接失败:', error);
      ElMessage.error('连接测试失败');
    }
  }


  // ========== 运行时控制(inc-174:mcp:start-server/stop-server/start-all-enabled/stop-all 此前零消费者) ==========
  // 控制忙碌台账:key=server 名,'all' 表示全局操作。启动/停止期间按钮禁用并防重入。
  // 配置层与运行时层分离是后端既定语义(add/update/remove 只改配置;stop 只停进程不删配置),
  // 控制动作只触碰运行时层,不改配置;mcp:toggle(配置层启用开关)无产品端入口,维持零消费者。
  const mcpControlPending = ref<Record<string, boolean>>({});

  function setControlPending(key: string, on: boolean): void {
    if (on) {
      mcpControlPending.value = { ...mcpControlPending.value, [key]: true };
    } else {
      const next = { ...mcpControlPending.value };
      delete next[key];
      mcpControlPending.value = next;
    }
  }

  /** 控制 API 缺失时显式提示不可用(inc-169 API 缺失口径),返回 false 表示不可继续 */
  function controlApiReady(method: 'startServer' | 'stopServer' | 'startAllEnabled' | 'stopAll'): boolean {
    const api = (window as any).electronAPI?.mcp;
    if (typeof api?.[method] !== 'function') {
      ElMessage.warning('当前环境不支持 MCP 运行时控制');
      return false;
    }
    return true;
  }

  async function handleStartServer(server: any): Promise<void> {
    if (!controlApiReady('startServer')) return;
    const key = String(server?.name ?? '');
    if (mcpControlPending.value[key]) return; // 防重入:进行中的控制未完成前忽略重复触发
    setControlPending(key, true);
    try {
      const result = await (window as any).electronAPI?.mcp?.startServer(server);
      if (result?.success) {
        ElMessage.success(`"${key}" 已启动`);
      } else {
        ElMessage.error('启动失败: ' + (result?.error || '未知错误'));
      }
    } catch (error) {
      console.error('启动 MCP Server 失败:', error);
      ElMessage.error('启动失败');
    } finally {
      setControlPending(key, false);
      void loadMcpServerStatus(); // 无论成败如实重读运行态(与连接测试同口径)
    }
  }

  async function handleStopServer(name: string): Promise<void> {
    if (!controlApiReady('stopServer')) return;
    if (mcpControlPending.value[name]) return;
    setControlPending(name, true);
    try {
      const result = await (window as any).electronAPI?.mcp?.stopServer(name);
      if (result?.success) {
        ElMessage.success(`"${name}" 已停止`);
      } else {
        ElMessage.error('停止失败: ' + (result?.error || '未知错误'));
      }
    } catch (error) {
      console.error('停止 MCP Server 失败:', error);
      ElMessage.error('停止失败');
    } finally {
      setControlPending(name, false);
      void loadMcpServerStatus();
    }
  }

  async function handleStartAllEnabled(): Promise<void> {
    if (!controlApiReady('startAllEnabled')) return;
    if (mcpControlPending.value.all) return;
    setControlPending('all', true);
    try {
      const result = await (window as any).electronAPI?.mcp?.startAllEnabled();
      if (result?.success && Array.isArray(result?.data)) {
        const ready = (result.data as McpServerRuntimeStatus[]).filter((s) => s?.state === 'ready').length;
        ElMessage.success(`已启动 ${ready}/${result.data.length} 个已启用服务`);
      } else {
        ElMessage.error('全部启动失败: ' + (result?.error || '未知错误'));
      }
    } catch (error) {
      console.error('全部启动 MCP Server 失败:', error);
      ElMessage.error('全部启动失败');
    } finally {
      setControlPending('all', false);
      void loadMcpServerStatus();
    }
  }

  async function handleStopAll(): Promise<void> {
    if (!controlApiReady('stopAll')) return;
    if (mcpControlPending.value.all) return;
    setControlPending('all', true);
    try {
      const result = await (window as any).electronAPI?.mcp?.stopAll();
      if (result?.success) {
        ElMessage.success('已全部停止 MCP Server');
      } else {
        ElMessage.error('全部停止失败: ' + (result?.error || '未知错误'));
      }
    } catch (error) {
      console.error('全部停止 MCP Server 失败:', error);
      ElMessage.error('全部停止失败');
    } finally {
      setControlPending('all', false);
      void loadMcpServerStatus();
    }
  }

  /**
   * 能力检视图(inc-180 工具 + inc-182 提示词/资源):列出某 server 当前提供的工具/提示词/资源
   * (只读发现,不涉执行;invoke 属审批边界另行评估,资源内容读取与提示词渲染后续切片)。
   * 三目录并行预取(Promise.allSettled 语义,单路失败不阻塞其余两路);各回全量就绪条目(带 server
   * 归属)按 server 名过滤,坏行过滤与防御归一同既有口径。API 缺失/读取失败显式提示不谎报
   * (inc-169 口径),对话框保持打开呈空态由提示承载真相。
   */
  async function handleInspectServer(server: any): Promise<void> {
    inspectedServerName.value = server?.name ?? '';
    inspectedTools.value = [];
    inspectedPrompts.value = [];
    inspectedResources.value = [];
    mcpToolsDialogVisible.value = true;
    const api = (window as any).electronAPI?.mcp;
    if (
      typeof api?.listTools !== 'function' ||
      typeof api?.listPrompts !== 'function' ||
      typeof api?.listResources !== 'function'
    ) {
      ElMessage.warning('当前环境不支持 MCP 能力检视图');
      return;
    }
    mcpToolsLoading.value = true;
    const name = server?.name;
    // 单目录结算:成功则过滤注入,失败显式提示并 console 记录;单路异常不阻塞其余两路。
    const settle = async (request: Promise<any>, apply: (data: any[]) => void, label: string): Promise<void> => {
      try {
        const result = await request;
        if (result?.success && Array.isArray(result.data)) {
          apply(result.data);
        } else {
          ElMessage.error(label + '读取失败:' + (result?.error || '未知错误'));
        }
      } catch (error) {
        console.error('加载 ' + label + ' 失败:', error);
        ElMessage.error(label + '读取失败');
      }
    };
    await Promise.all([
      settle(api.listTools(), (data) => {
        inspectedTools.value = data
          .filter((t: any) => t && t.server === name)
          .map((t: any) => ({
            name: typeof t.name === 'string' ? t.name : '',
            description: typeof t.description === 'string' ? t.description : '',
            inputSchema: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : undefined,
          }))
          .filter((t: McpToolItem) => t.name);
      }, '工具列表'),
      settle(api.listPrompts(), (data) => {
        inspectedPrompts.value = data
          .filter((p: any) => p && p.server === name)
          .map((p: any) => ({
            name: typeof p.name === 'string' ? p.name : '',
            description: typeof p.description === 'string' ? p.description : '',
            arguments: Array.isArray(p.arguments)
              ? p.arguments
                  .filter((a: any) => a && typeof a.name === 'string')
                  .map((a: any) => ({ name: a.name, required: a.required === true }))
              : [],
          }))
          .filter((p: McpPromptItem) => p.name);
      }, '提示词列表'),
      settle(api.listResources(), (data) => {
        inspectedResources.value = data
          .filter((r: any) => r && r.server === name)
          .map((r: any) => ({
            uri: typeof r.uri === 'string' ? r.uri : '',
            name: typeof r.name === 'string' ? r.name : '',
            description: typeof r.description === 'string' ? r.description : '',
            mimeType: typeof r.mimeType === 'string' ? r.mimeType : '',
          }))
          .filter((r: McpResourceItem) => r.uri || r.name);
      }, '资源列表'),
    ]);
    mcpToolsLoading.value = false;
  }

  return {
    mcpServers,
    mcpStatusByName,
    mcpDialogVisible,
    editingServer,
    mcpControlPending,
    loadMcpServers,
    openAddDialog,
    openEditDialog,
    handleSaveMcp,
    handleDeleteServer,
    handleTestServer,
    handleStartServer,
    handleStopServer,
    handleStartAllEnabled,
    handleStopAll,
    mcpToolsDialogVisible,
    inspectedServerName,
    inspectedTools,
    inspectedPrompts,
    inspectedResources,
    mcpToolsLoading,
    handleInspectServer,
  };
}
