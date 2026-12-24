/**
 * IPC channel registry 守卫(insight 域 v1 + learning 域 inc-121 起增量多域登记,
 * 共 41 域(inc-416 增 mcpExposure 域),inc-162,P1-10)。
 *
 * 盯的是三方一致性:registry 常量 ↔ handler 注册 ↔ preload 通道字面量。
 * schema 键集穷尽由 channelRegistry.ts 内的编译期断言负责(tsc 覆盖
 * electron/**),这里只做运行时核对;测试文件本身不在 tsc 范围内,
 * 故类型级断言不放这里。
 *
 * 【多域】domains 表是守卫的唯一登记处:后续域迁移进 registry 时
 * 追加一行,四组核对项自动生效,无需复制粘贴测试体。多前缀域
 * (如 demo)用 prefixes 字段登记全部 wire 前缀,核对按前缀逐一执行;
 * 交叠子域前缀(如 task: 前缀下的 task:log:* 归 task-log 域)用
 * excludePrefixes 字段在双向核对收集 preload 通道集时排除;
 * 多文件承载域(如 connector 的 config/mail 两文件)用 srcs 字段登记,
 * 核对逐文件执行。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { insightChannels, learningChannels, routingChannels, crashChannels, gatewayChannels, novaChannels, openclawChannels, hermesChannels, officeTemplateChannels, executionChannels, channelConfigChannels, gitChannels, pluginChannels, hookChannels, mcpExposureChannels, scheduleChannels, channelWebhookChannels, modelChannels, modelsChannels, windowChannels, fileChannels, permissionsChannels, appChannels, configChannels, dialogChannels, backupChannels, demoChannels, channelChannels, imPermissionChannels, sandboxChannels, taskChannels, taskLogChannels, connectorChannels, errorChannels, autoUpdaterChannels, conversationChannels, skillsChannels, mcpChannels, chatChannels, browserChannels, shortcutChannels } from '../../electron/ipc/channelRegistry'

const root = resolve(__dirname, '../..')
const preloadSrc = readFileSync(join(root, 'electron/preload/channels.ts'), 'utf8')

const domains = [
  {
    name: 'insight',
    mapName: 'insightChannels',
    channels: insightChannels,
    expectedCount: 14,
    src: readFileSync(join(root, 'electron/ipc/insight.ts'), 'utf8'),
  },
  {
    name: 'learning',
    mapName: 'learningChannels',
    channels: learningChannels,
    expectedCount: 10,
    src: readFileSync(join(root, 'electron/ipc/learning.ts'), 'utf8'),
  },
  {
    name: 'routing',
    mapName: 'routingChannels',
    channels: routingChannels,
    expectedCount: 3,
    src: readFileSync(join(root, 'electron/ipc/routing.ts'), 'utf8'),
  },
  {
    name: 'crash',
    mapName: 'crashChannels',
    channels: crashChannels,
    expectedCount: 4,
    src: readFileSync(join(root, 'electron/ipc/crash.ts'), 'utf8'),
  },
  {
    name: 'gateway',
    mapName: 'gatewayChannels',
    channels: gatewayChannels,
    expectedCount: 8,
    src: readFileSync(join(root, 'electron/ipc/gateway.ts'), 'utf8'),
  },
  {
    name: 'nova',
    mapName: 'novaChannels',
    channels: novaChannels,
    // inc-358 诊断历史导出面追加 1 通道(nova:audio:cli:history:export, 设置页导出按钮): 9->10。
    // inc-370 诊断历史导入面追加 1 通道(nova:audio:cli:history:import, 设置页导入按钮): 10->11。
    // inc-439 独立搜索页退役移除 nova:search: 11->10。
    expectedCount: 10,
    src: readFileSync(join(root, 'electron/ipc/nova.ts'), 'utf8'),
    // 不遵循 :on* 命名约定的事件通道显式排除:
    // nova:boot-event 是 main→splash 的 boot 日志流推送(ipcRenderer.on 订阅),
    // 不走 ipcMain.handle,不属 registry 的请求通道范围
    eventChannels: ['nova:boot-event'],
  },
  {
    name: 'openclaw',
    mapName: 'openclawChannels',
    channels: openclawChannels,
    // inc-162 零消费者审计:移除 batch-execute/check-permission/get-audit-logs/health-check 四个渲染端桥,5→1
    expectedCount: 1,
    src: readFileSync(join(root, 'electron/ipc/openclaw.ts'), 'utf8'),
  },
  {
    name: 'hermes',
    mapName: 'hermesChannels',
    channels: hermesChannels,
    expectedCount: 8,
    src: readFileSync(join(root, 'electron/ipc/hermes.ts'), 'utf8'),
  },
  {
    name: 'officeTemplate',
    mapName: 'officeTemplateChannels',
    channels: officeTemplateChannels,
    expectedCount: 5,
    src: readFileSync(join(root, 'electron/ipc/officeTemplate.ts'), 'utf8'),
  },
  {
    name: 'execution',
    mapName: 'executionChannels',
    channels: executionChannels,
    expectedCount: 2,
    src: readFileSync(join(root, 'electron/ipc/execution.ts'), 'utf8'),
  },
  {
    name: 'channel-config',
    mapName: 'channelConfigChannels',
    channels: channelConfigChannels,
    expectedCount: 4,
    src: readFileSync(join(root, 'electron/ipc/channel-config.ts'), 'utf8'),
  },
  {
    name: 'git',
    mapName: 'gitChannels',
    channels: gitChannels,
    expectedCount: 4,
    src: readFileSync(join(root, 'electron/ipc/git.ts'), 'utf8'),
  },
  {
    name: 'plugin',
    mapName: 'pluginChannels',
    channels: pluginChannels,
    expectedCount: 6,
    src: readFileSync(join(root, 'electron/ipc/plugin.ts'), 'utf8'),
  },
  {
    // hooks 域:用户级生命周期 hooks(inc-413,electron/ipc/hooks.ts 承载,6 个请求通道;
    // 全部经 ipcMain.handle,无事件通道)
    name: 'hooks',
    mapName: 'hookChannels',
    channels: hookChannels,
    expectedCount: 6,
    src: readFileSync(join(root, 'electron/ipc/hooks.ts'), 'utf8'),
  },
  {
    name: 'mcpExposure',
    mapName: 'mcpExposureChannels',
    channels: mcpExposureChannels,
    expectedCount: 2,
    src: readFileSync(join(root, 'electron/ipc/mcpExposure.ts'), 'utf8'),
  },
  {
    name: 'schedule',
    mapName: 'scheduleChannels',
    channels: scheduleChannels,
      // inc-429 新增 schedule:notifications:list(调度通知意图环形缓冲读取面,e2e 探针 + 渲染端浮面/回放同源): 6->7。
      // schedule:notification / schedule:fail-count 事件通道(主进程 webContents.send 广播)不遵循 :on* 约定,
      // 不入 registry,经 eventChannels 显式登记(fail-count 为保真修正的角标/横幅计数广播,独立于推送开关)。
      expectedCount: 7,
      eventChannels: ['schedule:notification', 'schedule:fail-count'],
    src: readFileSync(join(root, 'electron/ipc/schedule.ts'), 'utf8'),
  },
  {
    // im-webhook.ts 承载 channel-webhook 域(wire 前缀与文件名不同,守卫以 wire 前缀为准)
    name: 'channel-webhook',
    mapName: 'channelWebhookChannels',
    channels: channelWebhookChannels,
    expectedCount: 6,
    src: readFileSync(join(root, 'electron/ipc/im-webhook.ts'), 'utf8'),
  },
  {
    // model-usage.ts 承载 model 域;与 models 域(wire 名差一个 s 字符)勿混淆
    name: 'model',
    mapName: 'modelChannels',
    channels: modelChannels,
    expectedCount: 6,
    src: readFileSync(join(root, 'electron/ipc/model-usage.ts'), 'utf8'),
  },
  {
    name: 'models',
    mapName: 'modelsChannels',
    channels: modelsChannels,
    expectedCount: 10,
    src: readFileSync(join(root, 'electron/ipc/models.ts'), 'utf8'),
  },
  {
    // window 域的事件通道 window:onMaximizeChange 按 :on* 约定自动排除,无需 eventChannels 登记
    name: 'window',
    mapName: 'windowChannels',
    channels: windowChannels,
    expectedCount: 10,
    src: readFileSync(join(root, 'electron/ipc/window.ts'), 'utf8'),
  },
  {
    name: 'file',
    mapName: 'fileChannels',
    channels: fileChannels,
    expectedCount: 10,
    src: readFileSync(join(root, 'electron/ipc/file.ts'), 'utf8'),
  },
  {
    name: 'permissions',
    mapName: 'permissionsChannels',
    channels: permissionsChannels,
    expectedCount: 11,
    src: readFileSync(join(root, 'electron/ipc/permissions.ts'), 'utf8'),
  },
  {
    name: 'app',
    mapName: 'appChannels',
    channels: appChannels,
    // inc-372 安全模式请求取消面追加 1 通道(app:recovery:cancel-safe-mode, 设置页取消按钮): 7->8。
    expectedCount: 8,
    // app 与 config 域同文件承载(app-config.ts),各自登记、各自核对
    src: readFileSync(join(root, 'electron/ipc/app-config.ts'), 'utf8'),
  },
  {
    name: 'config',
    mapName: 'configChannels',
    channels: configChannels,
    // inc-374 对话框记忆清除面追加 1 通道(config:clearDialogMemory, 设置页清除按钮): 3->4。
    expectedCount: 4,
    src: readFileSync(join(root, 'electron/ipc/app-config.ts'), 'utf8'),
  },
  {
    name: 'dialog',
    mapName: 'dialogChannels',
    channels: dialogChannels,
    expectedCount: 3,
    // dialog 与 backup 域同文件承载(dialog-backup.ts),各自登记、各自核对
    src: readFileSync(join(root, 'electron/ipc/dialog-backup.ts'), 'utf8'),
  },
  {
    name: 'backup',
    mapName: 'backupChannels',
    channels: backupChannels,
    expectedCount: 7,
    src: readFileSync(join(root, 'electron/ipc/dialog-backup.ts'), 'utf8'),
  },
  {
    // demo 是多前缀域:wire 名横跨 d5:/d5-demo:/d1-demo:/d2-prime-demo:/d3-demo:/a5-demo: 六种前缀
    name: 'demo',
    mapName: 'demoChannels',
    channels: demoChannels,
    expectedCount: 6,
    prefixes: ['d5', 'd5-demo', 'd1-demo', 'd2-prime-demo', 'd3-demo', 'a5-demo'],
    src: readFileSync(join(root, 'electron/ipc/demo.ts'), 'utf8'),
  },
  {
    // channel.ts 同文件承载 im-permission 域(permission: 单数),两域各自登记、各自核对
    name: 'channel',
    mapName: 'channelChannels',
    channels: channelChannels,
    expectedCount: 24,
    src: readFileSync(join(root, 'electron/ipc/channel.ts'), 'utf8'),
  },
  {
    // im-permission:wire 前缀是 permission:(单数),与 permissions 域(复数,permissions.ts)是两套东西
    name: 'im-permission',
    mapName: 'imPermissionChannels',
    channels: imPermissionChannels,
    expectedCount: 5,
    prefixes: ['permission'],
    src: readFileSync(join(root, 'electron/ipc/channel.ts'), 'utf8'),
  },
  {
    // sandbox 域:4 通道原经 preload api/agentRuntime.ts 内联字面量调用,
    // inc-131 补 channels.ts 的 SANDBOX_* 常量并改引常量
    name: 'sandbox',
    mapName: 'sandboxChannels',
    channels: sandboxChannels,
    expectedCount: 4,
    src: readFileSync(join(root, 'electron/ipc/sandbox.ts'), 'utf8'),
  },
  {
    // task.ts 承载任务执行域;task:log:* 子域由 task-log.ts 承载,
    // wire 前缀 task: 与 task:log: 交叠,双向核对用 excludePrefixes 排除后者
    name: 'task',
    mapName: 'taskChannels',
    channels: taskChannels,
    // inc-159 收口决策队列 #3:移除 executeTool/confirm-preview 两个损坏死通道,7→5
    // inc-162 零消费者审计:移除 execute(主侧活路径取代)/trace(no-op),5→3
    expectedCount: 3,
    excludePrefixes: ['task:log'],
    src: readFileSync(join(root, 'electron/ipc/task.ts'), 'utf8'),
  },
  {
    // task-log:wire 前缀是 task:log:(域名的连字符与 wire 名的冒号不同形,
    // 同 im-permission 之于 permission: 的先例),核对按 prefixes 登记的前缀执行
    name: 'task-log',
    mapName: 'taskLogChannels',
    channels: taskLogChannels,
    expectedCount: 8,
    prefixes: ['task:log'],
    src: readFileSync(join(root, 'electron/ipc/task-log.ts'), 'utf8'),
  },
  {
    // connector 是多文件承载域:connector-config.ts(配置面 16 通道)与
    // connector-mail.ts(查看面 4 通道)同承载 connector: 前缀,守卫用 srcs 逐文件核对
    name: 'connector',
    mapName: 'connectorChannels',
    channels: connectorChannels,
    expectedCount: 20,
    srcs: [
      readFileSync(join(root, 'electron/ipc/connector-config.ts'), 'utf8'),
      readFileSync(join(root, 'electron/ipc/connector-mail.ts'), 'utf8'),
    ],
  },
  {
    // error 域:本地错误台账,electron/core/ErrorLedger.ts 承载
    name: 'error',
    mapName: 'errorChannels',
    channels: errorChannels,
    expectedCount: 2,
    src: readFileSync(join(root, 'electron/core/ErrorLedger.ts'), 'utf8'),
  },
  {
    // autoUpdater 域:electron/core/AutoUpdater.ts 承载;3 个 :on* 事件通道按约定自动排除
    name: 'autoUpdater',
    mapName: 'autoUpdaterChannels',
    channels: autoUpdaterChannels,
    expectedCount: 4,
    src: readFileSync(join(root, 'electron/core/AutoUpdater.ts'), 'utf8'),
  },
  {
    // conversation 域是 IpcServer.ts 的遗留残留通道(其余域已拆到 electron/ipc/* 域文件),
    // 1 通道登记核对(inc-162:同批的 agent/llm/webcontainer 三域已移除)
    name: 'conversation',
    mapName: 'conversationChannels',
    channels: conversationChannels,
    expectedCount: 1,
    src: readFileSync(join(root, 'electron/core/IpcServer.ts'), 'utf8'),
  },
  {
    // skills 域:拆分中最大的单域(electron/ipc/skills.ts,31 个请求通道);
    // skills:new-proposal 是 main→渲染端的技能提案事件推送
    // (SelfLearner/ChatManager 直接 webContents.send),不走 ipcMain.handle,
    // 不遵循 :on* 约定,经 eventChannels 显式排除
    name: 'skills',
    mapName: 'skillsChannels',
    channels: skillsChannels,
    expectedCount: 31,
    src: readFileSync(join(root, 'electron/ipc/skills.ts'), 'utf8'),
    eventChannels: ['skills:new-proposal'],
  },
  {
    // mcp 域:MCP 服务管理(electron/ipc/mcp.ts,20 个请求通道);
    // mcp:elicit-request / mcp:elicit-reply 是 elicitation 事件通道
    // (main↔renderer:webContents.send 推送 / ipcRenderer.send +
    // ipcMain.on,承载在 McpElicitationBroker),不走 ipcMain.handle,
    // 也不遵循 :on* 约定,经 eventChannels 显式排除
    name: 'mcp',
    mapName: 'mcpChannels',
    channels: mcpChannels,
    expectedCount: 20,
    src: readFileSync(join(root, 'electron/ipc/mcp.ts'), 'utf8'),
    eventChannels: ['mcp:elicit-request', 'mcp:elicit-reply'],
  },
  {
    // chat 域:会话与消息(electron/ipc/chat.ts,19 个请求通道;inc-430 增 chat:checkpoints:list);
    // chat:screenshot:captured / chat:streamUpdate / chat:usage 是
    // main→渲染端事件推送且不遵循 :on* 约定,经 eventChannels 显式排除
    // (chat:on* 命名的按约定自动排除)
    name: 'chat',
    mapName: 'chatChannels',
    channels: chatChannels,
    expectedCount: 19,
    src: readFileSync(join(root, 'electron/ipc/chat.ts'), 'utf8'),
    eventChannels: ['chat:screenshot:captured', 'chat:streamUpdate', 'chat:usage'],
  },
  {
    // browser 域:内置浏览器面板(electron/browser/browserIpc.ts 承载,6 个请求
    // 通道;原本地 CH.* 常量表与 channels.ts 的 BROWSER_PANEL_* 重复,收拢后
    // registry 为唯一真源);browser:panel:show/hide/navigated 是 main→渲染端
    // 事件推送且不遵循 :on* 约定,经 eventChannels 显式排除
    name: 'browser',
    mapName: 'browserChannels',
    channels: browserChannels,
    expectedCount: 6,
    prefixes: ['browser:panel'],
    src: readFileSync(join(root, 'electron/browser/browserIpc.ts'), 'utf8'),
    eventChannels: ['browser:panel:show', 'browser:panel:hide', 'browser:panel:navigated'],
  },
  {
    // shortcut 域:全局快捷键配置(electron/ipc/shortcut.ts 承载,2 个请求通道;
    // inc-157 接线渲染端 useShortcutConfig 的 shortcut.get/set 调用);
    // shortcut:newConversation 是 main→渲染端事件推送且不遵循 :on* 约定,
    // 经 eventChannels 显式排除(inc-142 已修复其零效果缺陷)
    name: 'shortcut',
    mapName: 'shortcutChannels',
    channels: shortcutChannels,
    expectedCount: 2,
    src: readFileSync(join(root, 'electron/ipc/shortcut.ts'), 'utf8'),
    eventChannels: ['shortcut:newConversation'],
  },
]

describe('IPC channel registry(多域三方一致性)', () => {
  for (const domain of domains) {
    describe(`${domain.name} 域(${domain.mapName})`, () => {
      it(`通道值唯一、共 ${domain.expectedCount} 个且都在登记的 wire 前缀下`, () => {
        const values = Object.values(domain.channels)
        const prefixes = domain.prefixes ?? [domain.name]
        expect(new Set(values).size).toBe(values.length)
        expect(values).toHaveLength(domain.expectedCount)
        expect(values.every((channel) => prefixes.some((p) => channel.startsWith(`${p}:`)))).toBe(true)
      })

      it('每个通道都在 preload IpcChannels 里有对应字面量', () => {
        for (const channel of Object.values(domain.channels)) {
          expect(preloadSrc, `preload 缺少通道 ${channel}`).toContain(`'${channel}'`)
        }
      })

      it(`${domain.name} 域 handler 全部走 registry 常量,无残留字符串字面量`, () => {
        const referenced = new Set<string>()
        const refRe = new RegExp(`${domain.mapName}\\.(\\w+)`, 'g')
        for (const src of domain.srcs ?? [domain.src]) {
          let m: RegExpExecArray | null
          while ((m = refRe.exec(src)) !== null) referenced.add(m[1])
        }
        expect(referenced).toEqual(new Set(Object.keys(domain.channels)))

        // 注册处不再有该域前缀的字符串字面量(多前缀域按前缀逐一核对;多文件承载域逐文件核对;注释里的提及不算)
        for (const p of domain.prefixes ?? [domain.name]) {
          const handleRe = new RegExp(`ipcMain\\.handle\\(\\s*['"]${p}:`, 'g')
          for (const src of domain.srcs ?? [domain.src]) {
            expect(src.match(handleRe) ?? [], `${p}: 残留字符串字面量`).toHaveLength(0)
          }
        }
      })

      it(`registry 通道集与 preload 的 ${domain.name} 请求通道集双向一致`, () => {
        // 只认「常量定义行」里的字面量,避免注释/文案误报;不依赖块内顺序;
        // 常量名字符集含数字(D5_RUN 等);多前缀域按 prefixes 逐一收集。
        // `:on*` 是 main→renderer 事件通道(webContents.send / ipcRenderer.on,
        // 如 gateway:onStatusChange),不在 registry 的请求通道(ipcMain.handle)
        // 范围内,按本仓库既有命名约定排除;不遵循 :on* 约定的事件通道(如
        // nova:boot-event)经域登记的 eventChannels 清单显式排除,且要求其确实
        // 存在于 preload(防陈旧条目);事件通道是否入 registry 另行设计。
        const prefixes = domain.prefixes ?? [domain.name]
        const listedEvents = domain.eventChannels ?? []
        const excludedPrefixes = domain.excludePrefixes ?? []
        const preloadChannels = new Set<string>()
        for (const p of prefixes) {
          const lineRe = new RegExp(`^\\s*[A-Z0-9_]+:\\s*'(${p}:[^']+)'`, 'gm')
          const eventRe = new RegExp(`^${p}:on`)
          let m: RegExpExecArray | null
          while ((m = lineRe.exec(preloadSrc)) !== null) {
            if (eventRe.test(m[1])) continue
            if (listedEvents.includes(m[1])) continue
            // 交叠子域前缀排除:task:log:* 归 task-log 域,不计入 task 域通道集
            if (excludedPrefixes.some((ep) => m[1].startsWith(`${ep}:`))) continue
            preloadChannels.add(m[1])
          }
        }
        expect(preloadChannels.size).toBeGreaterThan(0)
        for (const ev of listedEvents) {
          expect(preloadSrc, `preload 缺少事件通道 ${ev}`).toContain(`'${ev}'`)
        }

        const registryChannels = new Set<string>(Object.values(domain.channels))
        expect(preloadChannels).toEqual(registryChannels)
      })
    })
  }
})
