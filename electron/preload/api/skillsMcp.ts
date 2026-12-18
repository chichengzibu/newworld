/**
 * 技能管理、MCP 配置、D5 录屏转技能（自 electron/preload.ts 拆出；P1-10 模块拆分）
 */

import { ipcRenderer } from 'electron';

import { IpcChannels } from '../channels';

import type { IpcCallback, IpcResponse } from '../types';

// ========== 技能管理 ==========
export const skills = {
      list: (): Promise<IpcResponse<any[]>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_LIST),

      toggle: (id: string, enabled: boolean): Promise<IpcResponse<boolean>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_TOGGLE, id, enabled),

      /** 【inc-83】高风险技能允许:被安全扫描标记高危的技能默认不可用,须用户显式允许 */
      setSecurityApproval: (id: string, approved: boolean): Promise<IpcResponse<boolean>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_SET_SECURITY_APPROVAL, id, approved),

      /** 【M4-B】效果判定列表(工具/技能的调用成败结论) */
      getEffectiveness: (): Promise<IpcResponse<any[]>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_GET_EFFECTIVENESS),

      /**
       * 【M4-E】跑一次技能效用对照实验(每个任务跑两遍:带/不带技能)。
       * **token 成本翻倍** —— 调用前须向用户说明。
       */
      runUtilityTrial: (payload: { skillId: string; tasks: Array<{ id: string; instruction: string; expectation?: any }>; enableJudge?: boolean; repeats?: number }): Promise<IpcResponse<any>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_RUN_UTILITY_TRIAL, payload),

      /**
       * 【M4-X】在开源技能库里搜索。
       * 索引是本地缓存的 → **断网也能搜**(只有下载安装需要网络)。
       */
      /** 【M4-AG】开跑前的样本量指引（要检出多大差异、约需多少个任务） */
      trialGuidance: (): Promise<IpcResponse<{ minTasks: number; byEffect: Array<{ delta: number; pairs: number }> }>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_TRIAL_GUIDANCE),

      hubSearch: (opts: { q?: string; sourceId?: string; category?: string; limit?: number }): Promise<IpcResponse<any[]>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_HUB_SEARCH, opts),

      /** 【M4-X】推荐可下载的技能(已装的不会重复推荐) */
      hubRecommend: (opts?: { limit?: number }): Promise<IpcResponse<{ items: any[]; index: any }>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_HUB_RECOMMEND, opts ?? {}),

      /** 【M4-X】刷新索引(联网抓取开源技能库) */
      hubRefresh: (): Promise<IpcResponse<any>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_HUB_REFRESH),

      /** 【M4-AD】自定义源:列出 / 添加 / 删除 */
      hubSourcesList: (): Promise<IpcResponse<{ builtin: any[]; custom: any[] }>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_HUB_SOURCES_LIST),
      hubSourcesAdd: (payload: { name: string; repo: string; branch?: string; indexUrl: string; kind?: string }): Promise<IpcResponse<any>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_HUB_SOURCES_ADD, payload),
      hubSourcesRemove: (id: string): Promise<IpcResponse<any>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_HUB_SOURCES_REMOVE, { id }),

      /** 【M4-AC/inc-415】安装前预览:文件清单 + 可执行脚本 + SKILL.md 内容扫描 + 来源信任 */
      hubPreview: (id: string): Promise<IpcResponse<{
        files: string[]
        executables: string[]
        /** null = 正文取不到未扫描,确认门须如实披露,不谎报干净 */
        security: { findings: Array<{ code: string; severity: 'danger' | 'warn'; message: string }>; hasDanger: boolean; hasWarn: boolean } | null
        official: boolean
        sourceName: string
      }>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_HUB_PREVIEW, { id }),

      /** 【M4-X】下载并安装一个技能 */
      hubInstall: (id: string): Promise<IpcResponse<any>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_HUB_INSTALL, { id }),

      /**
       * 【M4-V】查当前裁判能不能用(校准门禁)。
       * 界面用它决定"启用裁判对照"的勾选框能不能勾 —— 不通过时禁用并说明原因。
       */
      judgeTrust: (): Promise<IpcResponse<{ trusted: boolean; model: string; reason: string; basis?: string }>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_JUDGE_TRUST),

      /** 【M4-D】技能的边际效用(同类别任务下,带它 vs 不带它的成功率差) */
      getUtility: (): Promise<IpcResponse<any[]>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_GET_UTILITY),

      reload: (): Promise<IpcResponse<void>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_RELOAD),

      importFile: (filePath: string): Promise<IpcResponse<any>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_IMPORT_FILE, filePath),

      importUrl: (url: string): Promise<IpcResponse<any>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_IMPORT_URL, url),

      importZip: (zipPath: string): Promise<IpcResponse<any>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_IMPORT_ZIP, zipPath),

      importFolder: (sourcePath: string): Promise<IpcResponse<any>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_IMPORT_FOLDER, sourcePath),

      getDirectoryPreview: (dirPath: string): Promise<IpcResponse<any>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_GET_DIRECTORY_PREVIEW, dirPath),

      addCustomDir: (dirPath: string): Promise<IpcResponse<any>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_ADD_CUSTOM_DIR, dirPath),

      removeCustomDir: (dirPath: string): Promise<IpcResponse<any>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_REMOVE_CUSTOM_DIR, dirPath),

      getCustomDirs: (): Promise<IpcResponse<string[]>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_GET_CUSTOM_DIRS),

      getStorageInfo: (): Promise<IpcResponse<any>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_GET_STORAGE_INFO),

      mergeCandidates: (): Promise<IpcResponse<any[]>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_MERGE_CANDIDATES),

      performMerge: (skillId1: string, skillId2: string): Promise<IpcResponse<any>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_PERFORM_MERGE, skillId1, skillId2),

      remove: (skillId: string): Promise<IpcResponse<any>> =>
        ipcRenderer.invoke(IpcChannels.SKILLS_REMOVE, skillId)
};

// ========== MCP 配置管理 ==========
export const mcp = {
    list: (): Promise<IpcResponse<any[]>> =>
      ipcRenderer.invoke(IpcChannels.MCP_LIST),

    add: (data: any): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.MCP_ADD, data),

    update: (data: any): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.MCP_UPDATE, data),

    remove: (name: string): Promise<IpcResponse<void>> =>
      ipcRenderer.invoke(IpcChannels.MCP_REMOVE, name),

    toggle: (name: string, enabled: boolean): Promise<IpcResponse<void>> =>
      ipcRenderer.invoke(IpcChannels.MCP_TOGGLE, name, enabled),

    test: (name: string): Promise<IpcResponse<void>> =>
      ipcRenderer.invoke(IpcChannels.MCP_TEST, name),

    // M1: 运行时
    startServer: (config: any): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.MCP_START_SERVER, config),

    stopServer: (name: string): Promise<IpcResponse<void>> =>
      ipcRenderer.invoke(IpcChannels.MCP_STOP_SERVER, name),

    startAllEnabled: (): Promise<IpcResponse<any[]>> =>
      ipcRenderer.invoke(IpcChannels.MCP_START_ALL_ENABLED),

    stopAll: (): Promise<IpcResponse<void>> =>
      ipcRenderer.invoke(IpcChannels.MCP_STOP_ALL),

    listServers: (): Promise<IpcResponse<any[]>> =>
      ipcRenderer.invoke(IpcChannels.MCP_LIST_SERVERS),

    listTools: (): Promise<IpcResponse<Array<{ name: string; description: string; inputSchema: any; server: string }>>> =>
      ipcRenderer.invoke(IpcChannels.MCP_LIST_TOOLS),

    listToolsByServer: (): Promise<IpcResponse<Record<string, Array<{ name: string; description: string; inputSchema: any }>>>> =>
      ipcRenderer.invoke(IpcChannels.MCP_LIST_TOOLS_BY_SERVER),

    invoke: (payload: {
      server?: string;
      toolName?: string;
      qualifiedName?: string;
      args?: Record<string, unknown>;
    }): Promise<IpcResponse<{
      success: boolean;
      result?: any;
      error?: string;
      errorCode?: number;
      durationMs: number;
    }>> => ipcRenderer.invoke(IpcChannels.MCP_INVOKE, payload),

    listResources: (): Promise<IpcResponse<any[]>> =>
      ipcRenderer.invoke(IpcChannels.MCP_LIST_RESOURCES),

    listResourcesByServer: (): Promise<IpcResponse<Record<string, any>>> =>
      ipcRenderer.invoke(IpcChannels.MCP_LIST_RESOURCES_BY_SERVER),

    readResource: (server: string, uri: string): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.MCP_READ_RESOURCE, server, uri),

    listPrompts: (): Promise<IpcResponse<any[]>> =>
      ipcRenderer.invoke(IpcChannels.MCP_LIST_PROMPTS),

    listPromptsByServer: (): Promise<IpcResponse<Record<string, any[]>>> =>
      ipcRenderer.invoke(IpcChannels.MCP_LIST_PROMPTS_BY_SERVER),

    getPrompt: (
      server: string,
      name: string,
      args?: Record<string, string>,
    ): Promise<IpcResponse<any>> =>
      ipcRenderer.invoke(IpcChannels.MCP_GET_PROMPT, server, name, args),

    onElicitationRequest: (callback: (req: {
      requestId: string
      server: string
      message: string
      requestedSchema: {
        type: 'object'
        properties: Record<string, {
          type: 'string' | 'number' | 'integer' | 'boolean'
          title?: string
          description?: string
          default?: string | number | boolean
          enum?: Array<string | number | boolean>
          format?: string
          minLength?: number
          maxLength?: number
          minimum?: number
          maximum?: number
        }>
        required?: string[]
      }
    }) => void) => {
      const handler: IpcCallback = (_e, req) => callback(req);
      ipcRenderer.on(IpcChannels.MCP_ELICITATION_REQUEST, handler);
      return () => ipcRenderer.removeListener(IpcChannels.MCP_ELICITATION_REQUEST, handler);
    },

    replyElicitation: (
      requestId: string,
      response: {
        action: 'accept' | 'decline' | 'cancel'
        content?: Record<string, string | number | boolean>
      },
    ): void => {
      ipcRenderer.send(IpcChannels.MCP_ELICITATION_REPLY, { requestId, response });
    },
};

// ========== W7.0.2: D5 录屏转技能 IPC ==========
export const d5 = {
    run: (input: { triggerPhrase: string; description?: string }): Promise<IpcResponse<{
      ok: boolean
      status?: 'draft-only'
      skillName?: string
      draftPath?: string
      executable?: false
      frameCount?: number
      analyzedFrameCount?: number
      durationMs?: number
      warning?: string
      error?: string
    }>> =>
      ipcRenderer.invoke(IpcChannels.D5_RUN, input)
};
