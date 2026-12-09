/**
 * New World - MCP Server 管理 composable
 *
 * 自 Settings.vue 机械抽出(代码结构整理):MCP server 列表加载 / 新增-编辑对话框 /
 * 保存(新增与更新双路径) / 删除确认门 / 连接测试。消息文案保持原样
 * (硬编码中文,与抽出源同口径);模板绑定名不变。
 */
import { ref } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';

export function useMcpServers() {
  const mcpServers = ref<any[]>([]);
  const mcpDialogVisible = ref(false);
  const editingServer = ref<any>(null);

  async function loadMcpServers(): Promise<void> {
    try {
      const result = await (window as any).electronAPI?.mcp?.list();
      if (result?.success && result?.data) {
        mcpServers.value = result.data;
      }
    } catch (error) {
      console.error('加载 MCP Server 失败:', error);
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
    } catch (error) {
      console.error('测试 MCP Server 连接失败:', error);
      ElMessage.error('连接测试失败');
    }
  }

  return {
    mcpServers,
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
