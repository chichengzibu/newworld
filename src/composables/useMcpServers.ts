/**
 * New World - MCP Server 管理 composable
 *
 * 自 Settings.vue 机械抽出(代码结构整理):MCP server 列表加载 / 新增-编辑对话框 /
 * 保存(新增与更新双路径) / 删除确认门 / 连接测试 / 运行态加载(inc-172:
 * mcp:list-servers 此前零消费者) / 运行时控制(inc-174:mcp:start-server/stop-server/
 * start-all-enabled/stop-all 此前零消费者)。消息文案走 mcpServers.* 语言包键(inc-427 收口);模板绑定名不变。
 */
import { ref } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import i18n from '@/locales';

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

/**
 * MCP 资源内容条目(inc-183:mcp:read-resource 检阅)——McpResourceContents 的渲染端消费面投影。
 * 文本与二进制互斥呈现;逐字段防御归一在 handleViewResource 完成。
 */
export interface McpResourceContentItem {
  text?: string;
  blob?: string;
  mimeType: string;
}

/**
 * 资源内容检阅详情(inc-183)。对话框据此呈详情视图(替代三页签目录),返回即清空。
 */
export interface McpResourceDetail {
  serverName: string;
  uri: string;
  title: string;
  loading: boolean;
  error: string;
  contents: McpResourceContentItem[];
  truncated: boolean;
}

/**
 * MCP 提示词消息条目(inc-184:mcp:get-prompt 渲染)——McpPromptResult.messages 的渲染端消费面投影。
 * 文本/图像/资源三类内容互斥呈现;图像与无文本资源呈占位不内联,文本超长截断标注(truncated 对
 * 文本与资源内嵌文本同口径)。
 */
export interface McpPromptMessageItem {
  role: 'user' | 'assistant';
  text?: string;
  truncated?: boolean;
  image?: { mimeType: string };
  resource?: { uri: string; text?: string };
}

/**
 * MCP 提示词渲染详情(inc-184)。对话框据此呈参数表单与消息结果;返回即清空。
 */
export interface McpPromptDetail {
  serverName: string;
  name: string;
  description: string;
  arguments: Array<{ name: string; required: boolean }>;
  loading: boolean;
  error: string;
  generated: boolean;
  messages: McpPromptMessageItem[];
}

/** 资源内容文本截断上限(字符);超出截断呈现并标注,避免超长内容撑爆对话框。 */
const RESOURCE_TEXT_LIMIT = 8000;

/** 文本截断(inc-184,与 inc-183 同口径):超上限截断并标注。 */
function capPromptText(text: string): { text: string; truncated: boolean } {
  if (text.length <= RESOURCE_TEXT_LIMIT) return { text, truncated: false };
  return { text: text.slice(0, RESOURCE_TEXT_LIMIT), truncated: true };
}

/**
 * 提示词消息逐字段防御归一(inc-184):文本/图像/资源三类互斥;文本(含资源内嵌文本)超长截断标注,
 * 图像仅呈 mimeType 占位(不携带 base64 体量),无文本资源呈 uri 占位;坏行过滤。
 */
function normalizePromptMessages(raw: unknown[]): McpPromptMessageItem[] {
  const out: McpPromptMessageItem[] = [];
  for (const m of raw) {
    if (!m || typeof m !== 'object') continue;
    const message = m as Record<string, unknown>;
    const role = message.role === 'assistant' ? 'assistant' : 'user';
    const content = message.content;
    if (!content || typeof content !== 'object') continue;
    const part = content as Record<string, unknown>;
    if (typeof part.text === 'string') {
      const capped = capPromptText(part.text);
      out.push({ role, text: capped.text, truncated: capped.truncated });
    } else if (part.type === 'image' && typeof part.data === 'string') {
      out.push({ role, image: { mimeType: typeof part.mimeType === 'string' ? part.mimeType : '' } });
    } else if (part.type === 'resource' && part.resource && typeof part.resource === 'object') {
      const resource = part.resource as Record<string, unknown>;
      const uri = typeof resource.uri === 'string' ? resource.uri : '';
      if (typeof resource.text === 'string') {
        const capped = capPromptText(resource.text);
        out.push({ role, resource: { uri, text: capped.text }, truncated: capped.truncated });
      } else {
        out.push({ role, resource: { uri } });
      }
    }
  }
  return out;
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
  // 资源内容检阅详情(inc-183:mcp:read-resource 转活)。非空时对话框呈详情视图替代页签目录。
  const inspectResourceDetail = ref<McpResourceDetail | null>(null);
  // 检阅序号(竞态安全判定基准):ref 对对象值读出的是响应式代理,引用相等不可靠;关闭/切换即递增作废进行中检阅。
  let resourceInspectSeq = 0;
  // 提示词渲染详情(inc-184:mcp:get-prompt 转活)。非空时对话框呈参数表单与消息结果。
  const inspectPromptDetail = ref<McpPromptDetail | null>(null);
  // 渲染序号(竞态安全判定基准,与资源检阅同理):生成/关闭/切换即递增作废进行中生成。
  let promptRenderSeq = 0;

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
        ElMessage.success(data.isEdit ? i18n.global.t('mcpServers.updateSuccess') : i18n.global.t('mcpServers.addSuccess'));
        mcpDialogVisible.value = false;
        loadMcpServers();
      } else {
        ElMessage.error(result?.error || i18n.global.t('error.saveFailed'));
      }
    } catch (error) {
      console.error('保存 MCP Server 失败:', error);
      ElMessage.error(i18n.global.t('error.saveFailed'));
    }
  }

  async function handleDeleteServer(name: string): Promise<void> {
    try {
      await ElMessageBox.confirm(
        i18n.global.t('mcpServers.deleteConfirm', { name }),
        i18n.global.t('common.deleteConfirm'),
        {
          confirmButtonText: i18n.global.t('common.delete'),
          cancelButtonText: i18n.global.t('common.cancel'),
          type: 'warning'
        }
      );

      const result = await (window as any).electronAPI?.mcp?.remove(name);
      if (result?.success) {
        ElMessage.success(i18n.global.t('mcpServers.deleteSuccess'));
        loadMcpServers();
      }
    } catch {}
  }

  async function handleTestServer(name: string): Promise<void> {
    try {
      const result = await (window as any).electronAPI?.mcp?.test(name);
      if (result?.success) {
        ElMessage.success(i18n.global.t('mcpServers.testSuccess'));
      } else {
        ElMessage.error(i18n.global.t('error.testFailedWithReason', { reason: result?.error || i18n.global.t('error.unknown') }));
      }
      // inc-172: 测试后刷新运行态(测试探测可能改变实例状态;无论成败都如实重读)
      void loadMcpServerStatus();
    } catch (error) {
      console.error('测试 MCP Server 连接失败:', error);
      ElMessage.error(i18n.global.t('error.testFailed'));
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
      ElMessage.warning(i18n.global.t('mcpServers.runtimeUnsupported'));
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
        ElMessage.success(i18n.global.t('mcpServers.started', { key }));
      } else {
        ElMessage.error(i18n.global.t('mcpServers.startFailedDetail', { error: result?.error || i18n.global.t('error.unknown') }));
      }
    } catch (error) {
      console.error('启动 MCP Server 失败:', error);
      ElMessage.error(i18n.global.t('mcpServers.startFailed'));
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
        ElMessage.success(i18n.global.t('mcpServers.stopped', { name }));
      } else {
        ElMessage.error(i18n.global.t('mcpServers.stopFailedDetail', { error: result?.error || i18n.global.t('error.unknown') }));
      }
    } catch (error) {
      console.error('停止 MCP Server 失败:', error);
      ElMessage.error(i18n.global.t('mcpServers.stopFailed'));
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
        ElMessage.success(i18n.global.t('mcpServers.allStarted', { ready, total: result.data.length }));
      } else {
        ElMessage.error(i18n.global.t('mcpServers.allStartFailedDetail', { error: result?.error || i18n.global.t('error.unknown') }));
      }
    } catch (error) {
      console.error('全部启动 MCP Server 失败:', error);
      ElMessage.error(i18n.global.t('mcpServers.allStartFailed'));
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
        ElMessage.success(i18n.global.t('mcpServers.allStopped'));
      } else {
        ElMessage.error(i18n.global.t('mcpServers.allStopFailedDetail', { error: result?.error || i18n.global.t('error.unknown') }));
      }
    } catch (error) {
      console.error('全部停止 MCP Server 失败:', error);
      ElMessage.error(i18n.global.t('mcpServers.allStopFailed'));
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
      ElMessage.warning(i18n.global.t('mcpServers.inspectUnsupported'));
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
          ElMessage.error(i18n.global.t('mcpServers.readFailedDetail', { label, error: result?.error || i18n.global.t('error.unknown') }));
        }
      } catch (error) {
        console.error('加载 ' + label + ' 失败:', error);
        ElMessage.error(i18n.global.t('mcpServers.readFailed', { label }));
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
      }, i18n.global.t('mcpServers.toolsLabel')),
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
      }, i18n.global.t('mcpServers.promptsLabel')),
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
      }, i18n.global.t('mcpServers.resourcesLabel')),
    ]);
    mcpToolsLoading.value = false;
  }

  /**
   * 资源内容检阅(inc-183:mcp:read-resource 转活):读取并呈现某资源的内容。
   * 只读发现(读取资源内容不涉工具执行);响应为嵌套信封(IpcResponse.data 即 McpOperationResult),
   * 逐字段防御归一:文本超长按 RESOURCE_TEXT_LIMIT 截断并标注,二进制呈占位不内联,坏行过滤。
   * 竞态安全:以单调序号判定详情归属,关闭/切换后过期结果直接丢弃,不污染新详情;结算一律整体赋值新对象
   * (ref 对对象值读出的是响应式代理,直接变更原对象既绕过代理触发,引用比对亦不可靠)。
   */
  async function handleViewResource(serverName: string, resource: McpResourceItem): Promise<void> {
    const seq = ++resourceInspectSeq;
    let detail: McpResourceDetail = {
      serverName,
      uri: resource.uri,
      title: resource.name || resource.uri,
      loading: true,
      error: '',
      contents: [],
      truncated: false,
    };
    inspectResourceDetail.value = detail;
    const api = (window as any).electronAPI?.mcp;
    if (typeof api?.readResource !== 'function') {
      detail = { ...detail, loading: false, error: i18n.global.t('mcpServers.resourceContentUnsupported') };
      inspectResourceDetail.value = detail;
      return;
    }
    // 结算补丁:成功呈内容,失败呈显式错误;loading 在各结算分支统一收尾。
    let patch: Partial<McpResourceDetail> = { loading: false };
    try {
      const result = await api.readResource(serverName, resource.uri);
      if (resourceInspectSeq !== seq) return; // 已关闭或已切换详情,丢弃过期结果
      const op = result?.data; // McpOperationResult(嵌套信封)
      if (result?.success && op?.success && Array.isArray(op.data?.contents)) {
        let truncated = false;
        const contents: McpResourceContentItem[] = [];
        for (const c of op.data.contents) {
          if (!c || typeof c !== 'object') continue;
          const mimeType = typeof c.mimeType === 'string' ? c.mimeType : '';
          if (typeof c.text === 'string') {
            let text = c.text;
            if (text.length > RESOURCE_TEXT_LIMIT) {
              text = text.slice(0, RESOURCE_TEXT_LIMIT);
              truncated = true;
            }
            contents.push({ text, mimeType });
          } else if (typeof c.blob === 'string') {
            contents.push({ blob: c.blob, mimeType });
          }
        }
        patch = { loading: false, contents, truncated };
      } else {
        patch = { loading: false, error: i18n.global.t('mcpServers.resourceReadFailedDetail', { error: op?.error || result?.error || i18n.global.t('error.unknown') }) };
      }
    } catch (error) {
      if (resourceInspectSeq !== seq) return;
      console.error('读取资源内容失败:', error);
      patch = { loading: false, error: i18n.global.t('mcpServers.resourceReadFailed') };
    }
    detail = { ...detail, ...patch };
    inspectResourceDetail.value = detail;
  }

  /** 关闭资源内容检阅详情(回到能力目录页签);序号递增,使进行中的检阅作废。 */
  function closeResourceDetail(): void {
    resourceInspectSeq++;
    inspectResourceDetail.value = null;
  }

  /**
   * 提示词渲染(inc-184:mcp:get-prompt 转活):打开某提示词的参数表单与消息结果视图。
   * 只读发现(prompts/get 不涉工具执行);与资源检阅互斥,进入即作废进行中的资源检阅。
   */
  function handleRenderPrompt(serverName: string, prompt: McpPromptItem): void {
    closeResourceDetail();
    promptRenderSeq++;
    inspectPromptDetail.value = {
      serverName,
      name: prompt.name,
      description: prompt.description,
      arguments: prompt.arguments,
      loading: false,
      error: '',
      generated: false,
      messages: [],
    };
  }

  /**
   * 生成提示词消息(inc-184):按表单参数调 get-prompt 渲染。响应为嵌套信封(IpcResponse.data 即
   * McpOperationResult),逐字段防御归一在 normalizePromptMessages 完成。竞态安全:序号判定归属,
   * 关闭/切换/重复生成后过期结果直接丢弃;结算一律整体赋值新对象。
   */
  async function handleGeneratePrompt(serverName: string, args: Record<string, string>): Promise<void> {
    const current = inspectPromptDetail.value;
    if (!current) return;
    const seq = ++promptRenderSeq;
    inspectPromptDetail.value = { ...current, loading: true, error: '', generated: false, messages: [] };
    const api = (window as any).electronAPI?.mcp;
    if (typeof api?.getPrompt !== 'function') {
      inspectPromptDetail.value = { ...inspectPromptDetail.value!, loading: false, error: i18n.global.t('mcpServers.promptRenderUnsupported') };
      return;
    }
    // 结算补丁:成功呈消息,失败呈显式错误;loading 在各结算分支统一收尾。
    let patch: Partial<McpPromptDetail> = { loading: false };
    try {
      const result = await api.getPrompt(serverName, current.name, args);
      if (promptRenderSeq !== seq) return; // 已关闭或已重新生成,丢弃过期结果
      const op = result?.data; // McpOperationResult(嵌套信封)
      if (result?.success && op?.success && op.data && Array.isArray(op.data.messages)) {
        patch = {
          loading: false,
          generated: true,
          description: typeof op.data.description === 'string' ? op.data.description : '',
          messages: normalizePromptMessages(op.data.messages),
        };
      } else {
        patch = { loading: false, error: i18n.global.t('mcpServers.promptRenderFailedDetail', { error: op?.error || result?.error || i18n.global.t('error.unknown') }) };
      }
    } catch (error) {
      if (promptRenderSeq !== seq) return;
      console.error('渲染提示词失败:', error);
      patch = { loading: false, error: i18n.global.t('mcpServers.promptRenderFailed') };
    }
    inspectPromptDetail.value = { ...inspectPromptDetail.value!, ...patch };
  }

  /** 关闭提示词渲染详情(回到能力目录页签);序号递增,使进行中的生成作废。 */
  function closePromptDetail(): void {
    promptRenderSeq++;
    inspectPromptDetail.value = null;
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
    inspectResourceDetail,
    handleViewResource,
    closeResourceDetail,
    inspectPromptDetail,
    handleRenderPrompt,
    handleGeneratePrompt,
    closePromptDetail,
  };
}
