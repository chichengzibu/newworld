/**
 * P1-10 preload 拆分守卫:入口组合 + 模块边界。
 *
 * 拆分后 preload.ts 只负责组合与暴露。本测试钉死:
 * 1. 入口 electronAPI 组合字面量 = 41 个命名空间(inc-416 增 mcpExposure)(inc-162 零消费者审计移除 agent/llmConfig/webcontainer;inc-413 新增用户级生命周期 hooks 扩展点),顺序不变(防丢失/新增/错位);
 * 2. 每个命名空间从约定的 preload/api/* 模块导出,入口从该模块 import(防回流巨型入口);
 * 3. 通道常量表唯一来源是 preload/channels.ts;桥类型唯一来源是 preload/types.ts。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(__dirname, '../..')
const entrySrc = readFileSync(join(root, 'electron/preload.ts'), 'utf8')
const channelsSrc = readFileSync(join(root, 'electron/preload/channels.ts'), 'utf8')
const typesSrc = readFileSync(join(root, 'electron/preload/types.ts'), 'utf8')

const EXPECTED_NAMESPACES = [
  'dialog', 'window', 'app', 'errors',
  'config', 'connectorCalendar', 'connectorEmail', 'connectorWebDav', 'connectorGitHub', 'gitCredentials', 'backup',
  'gateway', 'models', 'permissions',
  'chat',
  'task', 'execution', 'file', 'conversation',
  'openclaw', 'hermes', 'skills', 'mcp', 'learning',
  'channel', 'sandbox',
  'insight',
  'plugin', 'hooks', 'mcpExposure', 'officeTemplate',
  'd5', 'channelConfig', 'channelWebhook', 'demo',
  'nova', 'autoUpdater', 'schedule', 'command', 'browser',
  'shortcut', // inc-142 追加: 全局快捷键事件(托盘「新建会话」+ Ctrl+Alt+N 默认加速键)
]

const MODULE_OF: Record<string, string> = {
  dialog: 'appShell', window: 'appShell', app: 'appShell', errors: 'appShell', shortcut: 'appShell',
  config: 'configBackup', connectorCalendar: 'configBackup', connectorEmail: 'configBackup', connectorWebDav: 'configBackup', connectorGitHub: 'configBackup', gitCredentials: 'configBackup', backup: 'configBackup',
  gateway: 'gatewayModels', models: 'gatewayModels', permissions: 'gatewayModels',
  chat: 'chat',
  task: 'tasks', execution: 'tasks', file: 'tasks', conversation: 'tasks',
  openclaw: 'agentRuntime', channel: 'agentRuntime', sandbox: 'agentRuntime', command: 'agentRuntime',
  hermes: 'memory', learning: 'memory',
  skills: 'skillsMcp', mcp: 'skillsMcp', d5: 'skillsMcp',
  insight: 'insight',
  plugin: 'pluginsOffice', officeTemplate: 'pluginsOffice',
  hooks: 'hooks', // inc-413 用户级生命周期 hooks 管理面(设置页 Hook 面板)
  mcpExposure: 'mcpExposure', // inc-416 MCP 暴露开关管理面(设置页 MCP 页签面板)
  channelConfig: 'imIntegration', channelWebhook: 'imIntegration', demo: 'imIntegration',
  nova: 'system', autoUpdater: 'system', schedule: 'system', browser: 'system',
}

const BRIDGE_TYPES = [
  'IpcCallback', 'GatewayStatus', 'GatewayLog', 'GatewayConfig', 'GatewayStartOptions',
  'ModelInfo', 'ProviderConfig', 'ModelTestResult', 'PermissionCategory', 'PermissionLevel',
  'PermissionTemplate', 'PermissionRule', 'PermissionSet', 'PermissionCheckRequest', 'PermissionCheckResult',
  'MessageRole', 'MessageStatus', 'ChatMessage', 'RecoverableRun', 'Conversation',
  'ConversationSearchHit', 'ChatSettings', 'IpcResponse', 'TaskStatus', 'StepStatus',
  'StepType', 'TaskStepParams', 'TaskStep', 'Task', 'TaskResult',
  'ExecutionMode', 'TaskLogStatus', 'TaskLogStep',
  'TaskLogEntry', 'TaskLogQuery', 'TaskLogStats', 'ToolDefinition',
]

function compositionKeys(src: string): string[] {
  const marker = 'const electronAPI = {'
  const start = src.indexOf(marker)
  if (start < 0) throw new Error('electronAPI composition literal not found in entry')
  const end = src.indexOf('\n};', start)
  if (end < 0) throw new Error('electronAPI composition literal close not found')
  const body = src.slice(start + marker.length, end)
  const keys: string[] = []
  for (const raw of body.split('\n')) {
    const line = raw.trim()
    if (line === '' || line.startsWith('//')) continue
    const m = line.match(/^(\w+),$/)
    if (!m) throw new Error('unexpected composition line: ' + JSON.stringify(raw))
    keys.push(m[1])
  }
  return keys
}

describe('P1-10 preload 模块拆分', () => {
  it('入口组合字面量恰为 41 个命名空间且保持原顺序', () => {
    expect(compositionKeys(entrySrc)).toEqual(EXPECTED_NAMESPACES)
  })

  it('每个命名空间从约定的 preload/api/* 模块导出并被入口引用', () => {
    for (const [ns, mod] of Object.entries(MODULE_OF)) {
      const modSrc = readFileSync(join(root, 'electron/preload/api', mod + '.ts'), 'utf8')
      expect(modSrc, mod + '.ts 缺少 ' + ns + ' 导出').toMatch(new RegExp('export const ' + ns + ' = \\{'))
      const importRe = new RegExp("import \\{[^}]*\\b" + ns + "\\b[^}]*\\} from '\\./preload/api/" + mod + "'")
      expect(entrySrc, '入口未从 api/' + mod + ' 导入 ' + ns).toMatch(importRe)
    }
  })

  it('入口不再承载实现(无 ipcRenderer/通道调用)', () => {
    expect(entrySrc).not.toMatch(/ipcRenderer/)
    expect(entrySrc).not.toMatch(/invoke\(/)
    expect(entrySrc).not.toMatch(/IpcChannels/)
  })

  it('通道常量表唯一来源是 channels.ts', () => {
    expect(channelsSrc).toMatch(/export const IpcChannels = \{/)
    expect(channelsSrc).toMatch(/\} as const;/)
  })

  it('types.ts 导出全部桥类型且入口不重复声明', () => {
    for (const t of BRIDGE_TYPES) {
      expect(typesSrc, 'types.ts 缺少导出 ' + t).toMatch(new RegExp('export (interface|type) ' + t + '\\b'))
    }
    expect(entrySrc).not.toMatch(/\bIpcResponse\b/)
  })
})
