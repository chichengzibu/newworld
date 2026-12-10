/**
 * New World - MCP Server 管理 composable
 *
 * 自 Settings.vue 机械抽出(代码结构整理):MCP server 列表加载 / 新增-编辑对话框 /
 * 保存(新增与更新双路径) / 删除确认门 / 连接测试 / 运行态加载(inc-172:
 * mcp:list-servers 此前零消费者)。消息文案保持原样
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

export function useMcpServers() {
  const mcpServers = ref<any[]>([]);
  const mcpDialogVisible = ref(false);
  const editingServer = ref<any>(null);
  // 运行态映射(inc-172):name → McpServerStatus。运行时无实例的 server 不在映射内,
  // 卡片侧按「无运行态信息」如实呈现,不臆造「未启动」。
  const mcpStatusByName = ref<Record<string, McpServerRuntimeStatus>>({});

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

  return {
    mcpServers,
    mcpStatusByName,
    mcpDialogVisible,
    editingServer,
    loadMcpServers,
    openAddDialog,
    openEditDialog,
    handleSaveMcp,
    handleDeleteServer,
    handleTestServer,
  };
}
