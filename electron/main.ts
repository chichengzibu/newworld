/**
 * New World - Electron主进程入口（修复版）
 *
 * 核心改进：
 * 1. 简化网关启动逻辑，移除对不存在文件的依赖
 * 2. 使用内置的OpenClawServer直接启动HTTP服务
 * 3. 更好的错误处理和日志记录
 */

import { app, BrowserWindow, Menu, shell, ipcMain, dialog, session } from 'electron';
import { WindowManager } from './core/WindowManager';
import { IpcServer } from './core/IpcServer';
import { LogManager } from './core/LogManager';
import { EventBus } from './runtime/bridge/EventBus';
import { GlobalShortcut } from './core/GlobalShortcut';
import { TrayManager } from './core/TrayManager';
import { MiniWindow } from './core/MiniWindow';
import { ConfigStore } from './core/ConfigStore';
import { StartupRecoveryLedger } from './core/StartupRecovery';
import { UpdateRecoveryManager } from './core/UpdateRecoveryManager';
import { shouldInjectE2EUpdateCrash } from './core/E2EUpdateCrash';
import { NetworkAttribution } from './sandbox/NetworkAttribution';
import { shouldBlockNavigation } from './core/navigationGuard';
import {
  cleanupOrphanWindowsAppContainers,
  deriveAppContainerName,
  prewarmWindowsAppContainer,
} from './sandbox/WindowsJobObject';
import * as fs from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { OpenClawGateway } from './openclaw/OpenClawGateway';
import { PermissionConfig } from './permissions/PermissionConfig';
import { AutoUpdater } from './core/AutoUpdater';
import { ErrorLedger } from './core/ErrorLedger';
import { CrashReportCollector } from './insight/CrashReport';
import { runStartupAudioCliDiagnostic, resetStartupAudioCliDiagnostic, isAudioCliDiagnosticConfigKey, setAudioCliDiagnosticHistoryRecorder, setPendingStartupAudioCliRecheck } from './llm/AudioCliStartupDiagnostic';
import type { AudioCliDiagnostic } from './llm/AudioCliDetection';
import { AudioCliDiagnosticHistory } from './llm/AudioCliDiagnosticHistory';
import { McpManager } from './mcp/McpManager';
import { PluginManager } from './plugin/PluginManager';
import { TrendAlertMonitor } from './insight/TrendAlertMonitor';
import { McpConfigStore } from './mcp/McpConfigStore';
import { registerMcpToolsChangeBridge } from './mcp/mcpToolsChangeBridge';
import { initChannels, shutdownChannels, setInboundMediaRoot } from './channel/bootstrap';
// 应用内浏览器面板 IPC（v4.16）—— 静态 import 让 SSR build inline，避免运行时 require 路径问题
import { registerBrowserPanelIpc } from './browser/browserIpc';

// ============ W7.0.1 boot wiring: 串接 W3+ 子系统 ============
import { CapabilityRegistry } from './contracts/CapabilityRegistry';
import { HermesAdapter } from './hermes/HermesAdapter';
import { MemoryCuratorScheduler } from './hermes/MemoryCuratorScheduler';
import { ChatManager } from './chat/ChatManager';
import { registerD1ScreenshotShortcut } from './core/GlobalShortcut';
import { ensureD1SkillRegistered } from './skill/builtin/D1ScreenshotQA';
import { registerD5RecordingToSkill } from './skill/builtin/D5RecordingToSkill';
import { bootstrapBuiltinSkills } from './skill/BuiltinSkillBootstrapper';
import { runIsolatedStartupStep } from './core/isolatedStartup';
// 静态 import 让 vite-plugin-electron SSR build 把 LlmAgentBrain inline 进 bundle,
// 避免运行时 require() 找不到 dist-electron/agent/LlmAgentBrain.js 的路径问题.
// 若 LlmClient 不可用,getInstance()/构造函数会抛错,因此包在 try 中。
import { LlmAgentBrain } from './agent/LlmAgentBrain';
import { initHost, isOhos } from './platform';
// NOVA #003-C · M2(第②笔): Boot 编排 + 子系统无信号实例的 .getInstance() 触发
import { BootOrchestrator } from './core/BootOrchestrator';
import { LlmConfigStore } from './llm/LlmConfigStore';
import { SkillLoader } from './skill/SkillLoader';
// 静态 import：boot 阶段要用 WorkspacePolicy 建默认项目目录。
// 原先写成方法内 require('./sandbox/WorkspacePolicy')，与 LlmAgentBrain
// 那个 bug 同类 —— 打包后相对路径失效，默认目录就建不出来（用户首次使用无落点）。
import { WorkspacePolicy } from './sandbox/WorkspacePolicy';
import { migrateLegacyUserData } from './core/LegacyUserDataMigrator';

// Windows resolves appData through Known Folders, so changing APPDATA for the
// child process is insufficient for isolated package drills. This override is
// available only to E2E and is applied before migration or any store opens.
const e2eAppDataDir = process.env.NW_E2E === '1'
  ? process.env.NW_E2E_APPDATA_DIR?.trim()
  : undefined;
if (e2eAppDataDir) {
  const isolatedAppDataDir = resolve(e2eAppDataDir);
  const isolatedUserDataDir = join(isolatedAppDataDir, 'new-world');
  app.setPath('appData', isolatedAppDataDir);
  app.setPath('userData', isolatedUserDataDir);
  app.setPath('sessionData', isolatedUserDataDir);
}

// Must run before LogManager, Sentry, or any store resolves userData. The
// renamed package would otherwise initialize `%APPDATA%\new-world` while old
// users still have their profile in `%APPDATA%\pipiclaw`.
const legacyUserDataMigration = migrateLegacyUserData({
  appDataDir: app.getPath('appData'),
  currentUserDataDir: app.getPath('userData'),
  explicitUserDataDir: app.commandLine.hasSwitch('user-data-dir'),
});
if (legacyUserDataMigration.fallbackUserDataDir) {
  try {
    app.setPath('userData', legacyUserDataMigration.fallbackUserDataDir);
    app.setPath('sessionData', legacyUserDataMigration.fallbackUserDataDir);
  } catch (error) {
    console.error('[main] Legacy userData fallback failed:', error);
  }
}

// ============ 真实用户监控 (Sentry / Electron 主进程) ============
// 主进程统一持有 Sentry client;渲染端经 preload 桥接转发事件到此上报。
// DSN 来自 SENTRY_DSN 环境变量;未配置则完全不初始化(dev/内网零上报,零开销)。
import * as Sentry from '@sentry/electron/main';
const SENTRY_DSN = process.env.SENTRY_DSN;
if (SENTRY_DSN) {
  Sentry.init({
    dsn: SENTRY_DSN,
    environment: app.isPackaged ? 'production' : 'development',
    tracesSampleRate: 0.1,
    sampleRate: 1.0,
  });

  // 渲染进程崩溃/消失:真实用户监控闭环——主进程侧捕获并上报
  // 【M3-F 删】原先这里还有一个 per-webContents 的 'crashed' 监听,
  // 与紧随其后的 app 级 'render-process-gone' **完全重复**(同一件事上报两次)。
  // 而且 'crashed' 在当前 Electron 版本里已不在 webContents.on 的类型里
  // (只有 'render-process-gone',其 reason 枚举里含 'crashed')→ 类型错误。
  // 保留 app 级那一个即可。
  app.on('render-process-gone', (_e, _wc, details) => {
    try {
      Sentry.captureException(new Error('render-process-gone'), {
        extra: { reason: details?.reason, exitCode: details?.exitCode },
      });
    } catch { /* swallow */ }
  });
}

// inc-171: 渲染进程消失的本地崩溃收集——不依赖 SENTRY_DSN(云端上报仍为 opt-in),
//   本地必采:CrashReportData 已含 render-process-gone 类型,反馈弹窗按此类型
//   展示「渲染进程崩溃」。与上方 Sentry 监听互补,独立 try/catch 互不影响。
app.on('render-process-gone', (_e, _wc, details) => {
  try {
    CrashReportCollector.getInstance().record(
      'render-process-gone',
      new Error(`render-process-gone: ${details?.reason ?? 'unknown'}`),
      { reason: details?.reason, exitCode: details?.exitCode },
    );
  } catch { /* 本地收集失败不影响主流程 */ }
});

const log = LogManager.getInstance();
if (legacyUserDataMigration.status === 'migrated' || legacyUserDataMigration.status === 'merged') {
  log.info('[main] Legacy userData migration completed', {
    status: legacyUserDataMigration.status,
    sourceDir: legacyUserDataMigration.sourceDir,
    targetDir: legacyUserDataMigration.targetDir,
    backupDir: legacyUserDataMigration.backupDir,
    copiedFiles: legacyUserDataMigration.copiedFiles,
    copiedBytes: legacyUserDataMigration.copiedBytes,
    preservedConflicts: legacyUserDataMigration.preservedConflicts,
  });
} else if (legacyUserDataMigration.status === 'failed' || legacyUserDataMigration.status === 'locked') {
  log.warn('[main] Legacy userData migration needs attention', {
    status: legacyUserDataMigration.status,
    sourceDir: legacyUserDataMigration.sourceDir,
    targetDir: legacyUserDataMigration.targetDir,
    fallbackUserDataDir: legacyUserDataMigration.fallbackUserDataDir,
    error: legacyUserDataMigration.error,
  });
}
/** boot 日志流出口: pushBootLog 仅在 splash 存活时投递, 旁路/e2e 自动 no-op */
const boot = BootOrchestrator.getInstance();

// 鸿蒙 PC:禁用 GPU 硬件加速(仅 ohos),避免 ArkWeb GPU 进程反复重启。
// 必须在 app ready 之前调用。标准 Electron 平台不受影响。
if (isOhos()) {
  try {
    app.disableHardwareAcceleration();
    log.info('[main] ohos: disableHardwareAcceleration 已启用');
  } catch (e) {
    log.warn('[main] ohos: disableHardwareAcceleration 调用失败(非致命)', e);
  }
}

let windowManager: WindowManager;
let ipcServer: IpcServer;
let gateway: OpenClawGateway;
let globalShortcut: GlobalShortcut;
let trayManager: TrayManager;
let memoryCurator: MemoryCuratorScheduler | null = null;
let errorLedger: ErrorLedger | null = null;
let startupRecovery: StartupRecoveryLedger | null = null;
let updateRecovery: UpdateRecoveryManager | null = null;
let autoUpdater: AutoUpdater | null = null;
let safeMode = false;
let recoveryModeStarted = false;
const isDev = !app.isPackaged;
const UPDATE_STABILITY_WINDOW_MS = 2 * 60_000;

// 注册打开 DevTools 的 IPC 处理器
ipcMain.on('open-devtools', () => {
  const windowManager = WindowManager.getInstance();
  const win = windowManager.getMainWindow();
  if (win) {
    log.info('用户请求打开 DevTools');
    win.webContents.openDevTools();
  }
});

app.whenReady().then(async () => {
  // W12: localhost 直连旁路。开发机常开着 Clash/V2RayN 等代理(如 127.0.0.1:7890),
  // Electron 默认继承系统代理,会把 loadURL('http://localhost:5173') 转给代理导致
  // ERR_CONNECTION_RESET。让 localhost/127.0.0.1 直连,外部请求仍走系统代理(不影响生产调 LLM)。
  try {
    await session.defaultSession.setProxy({ proxyBypassRules: 'localhost;127.0.0.1' });
  } catch (e) {
    log.warn('[main] 设置代理旁路失败(非致命)', e);
  }

  log.info('========== New World 应用启动 ==========', { version: app.getVersion(), isDev });

  try {
    // 0. 启动恢复账本必须先于可选子系统初始化。上一次进程若未到达健康态，
    //    本次启动会累计失败次数；达到阈值或显式传 --safe-mode 时进入安全模式。
    startupRecovery = new StartupRecoveryLedger({
      filePath: join(app.getPath('userData'), 'startup-recovery.json'),
      explicitSafeMode: hasExplicitSafeModeFlag(),
      crashLoopThreshold: 2,
    });
    StartupRecoveryLedger.setActive(startupRecovery);
    const recoveryDecision = startupRecovery.beginBoot();
    safeMode = recoveryDecision.safeMode;
    if (safeMode) {
      process.env.NW_SAFE_MODE = '1';
      log.warn('[main] 启动恢复：安全模式已启用', {
        reason: recoveryDecision.reason,
        uncleanStarts: recoveryDecision.consecutiveUncleanStarts,
        skipped: recoveryDecision.skipped,
      });
    }

    if (process.platform === 'win32') {
      void Promise.resolve()
        .then(() => cleanupOrphanWindowsAppContainers())
        .then((result) => {
          if (result.ok) {
            log.info('[sandbox] AppContainer orphan cleanup completed', result)
          } else {
            log.warn('[sandbox] AppContainer orphan cleanup failed', result)
          }
        })

      if (!safeMode) {
        const sandboxRoot = join(app.getPath('userData'), 'sandbox');
        void prewarmWindowsAppContainer(sandboxRoot, undefined, {
          name: deriveAppContainerName('CLI', sandboxRoot),
        }).then((result) => {
          if (result.ok) {
            log.info('[sandbox] AppContainer workspace prewarmed');
          } else {
            log.warn('[sandbox] AppContainer prewarm failed; command execution remains fail-closed', {
              reason: result.reason,
            });
          }
        });
      }
    }

    // 0.1 更新恢复账本必须在任何自动更新入口之前建立。它只读写
    // userData/update-recovery，不参与网关、MCP 或业务初始化。
    updateRecovery = new UpdateRecoveryManager({
      baseDir: join(app.getPath('userData'), 'update-recovery'),
      userDataDir: app.getPath('userData'),
    });
    UpdateRecoveryManager.setActive(updateRecovery);
    autoUpdater = new AutoUpdater(updateRecovery);

    // A failed update that reached the crash-loop threshold gets one automatic
    // side-by-side rollback attempt. The retained version starts with a clean
    // startup ledger; if it cannot spawn, this process remains in safe mode.
    if (
      safeMode &&
      recoveryDecision.reason === 'crash-loop' &&
      updateRecovery.shouldAttemptAutomaticRollback(app.getVersion())
    ) {
      startupRecovery.resetForNormalBoot();
      try {
        const rollback = await updateRecovery.launchRollback(app.getVersion(), 'automatic');
        log.warn('[main] 更新崩溃循环触发自动回滚', {
          fromVersion: app.getVersion(),
          toVersion: rollback.targetVersion,
        });
        setImmediate(() => app.exit(0));
        return;
      } catch (error) {
        startupRecovery.enterSafeMode(error);
        log.error('[main] 自动回滚启动失败，继续进入安全模式', error);
      }
    }

    if (shouldInjectE2EUpdateCrash({
      enabled: process.env.NW_E2E === '1',
      currentVersion: app.getVersion(),
      userDataDir: app.getPath('userData'),
    })) {
      log.error('[main] E2E 注入更新目标版本启动崩溃', {
        version: app.getVersion(),
      });
      app.exit(86);
      return;
    }

    // 0. 初始化平台宿主抽象层(Phase 2 解耦:core 经 getHost() 取平台能力)
    initHost();

    // 0b. 【v4.6】确保默认项目目录存在：用户没选工作文件夹时，
    //     助手有固定落点（userData/project），而不是散落到进程 cwd。
    //     已选文件夹时不创建（ensureDefaultProjectDir 内部判断）。
    try {
      WorkspacePolicy.getInstance().ensureDefaultProjectDir();
    } catch (e) {
      log.warn('[main] 创建默认项目目录失败(非致命)', e);
    }

    // 1. 设置应用菜单
    setupAppMenu();

    // 2. 初始化IPC服务器
    ipcServer = IpcServer.getInstance();
    ipcServer.registerHandlers();

    // 2b. 应用内浏览器面板 IPC（v4.16，WebContentsView 嵌入主窗）
    registerBrowserPanelIpc();

    // P1-T1.3 hotfix: 早期注册 autoUpdater IPC handler
    // 之前是放在 initialize() 里,只在 ready-to-show 之后跑,
    // 导致 Settings.vue 在 /settings 路由 mount 时 autoUpdater:getVersion
    // 还没注册。Settings.vue 调用 -> No handler registered -> console error
    autoUpdater.registerIpcHandlers()

    // 【P0 工程规范】本地错误台账: 渲染端错误经 preload 桥上报, 按 kind 分类落盘
    //   (见 docs/adr/README.md — 可观测性台账, 纯本地零云端)
    errorLedger = new ErrorLedger();
    errorLedger.registerIpcHandlers();

    // inc-171: 崩溃收集接线——CrashReportCollector.install() 此前从未被任何启动
    //   路径调用(死安装),userData/crash-reports 在生产环境恒为空,反馈弹窗的
    //   崩溃报告 UI 永远无内容;现接回启动链路。
    //   与 ErrorLedger 兜底并存:错误台账(kind 分类摘要)与 crash 报告(完整堆栈
    //   JSON)是两个独立存储/消费面,主进程崩溃时各自记录一次,如实并存。
    CrashReportCollector.getInstance().install();

    // inc-354: 启动诊断历史持久化 —— fresh 诊断结果经历史记录接缝同步落盘 userData
    // (ErrorLedger 同构纪律: FIFO 封顶 + 失败吞); 比较面后续消费此历史。
    const audioCliDiagnosticHistory = new AudioCliDiagnosticHistory();
    setAudioCliDiagnosticHistoryRecorder((d, source) => audioCliDiagnosticHistory.append(d, source));

    // inc-348: 启动音频 CLI 自动诊断(openclaw doctor 启动等价) —— fire-and-forget 不阻塞启动;
    // 结果进程级缓存, Settings 启动警示行经 nova:audio:cli:startup 拉取(重入守卫共享同一结果);
    // issues 走 warn 日志, 健康走 info 日志(LogManager 为 electron-log 薄封装, 日志是真实出口)。
    void runStartupAudioCliDiagnostic({ source: 'startup' })
      .then((d) => {
        const attention = d.findings.filter((f) => f.severity === 'error');
        if (attention.length > 0) {
          log.warn('[AudioCliStartup] audio CLI issues: ' + attention.map((f) => f.checkId + ': ' + f.message).join(' | '));
        } else {
          log.info('[AudioCliStartup] audio CLI check passed');
        }
      })
      .catch((e) => log.warn('[AudioCliStartup] startup diagnostic failed (non-fatal)', e));

    // inc-353: 启动诊断配置变更失效面(ConfigStore 变更监听基座首次接线) ——
    // nova.audio.cli.* 键变更(含 reset/importAll 差异键)时启动诊断结果陈旧:
    // 立即失效(下次 pull-or-run 即反映最新配置)+ 防抖复核刷新缓存(窗口内多次
    // 变更共享一次复核, 与渲染端重拉经 pull-or-run 在飞共享自然合并)。
    // VS Code onDidChangeConfiguration 与 openclaw doctor repair-then-re-detect 同构。
    let startupRecheckTimer: ReturnType<typeof setTimeout> | null = null
    ConfigStore.getInstance().onDidChange((change) => {
      if (!Array.from(change.affectedKeys).some(isAudioCliDiagnosticConfigKey)) return
      resetStartupAudioCliDiagnostic()
      if (startupRecheckTimer !== null) return
      // inc-378: 待定防抖复核注册 —— 窗口内 IPC 拉取经 pullStartupAudioCliDiagnostic
      // 共享此 Promise, 而非另起绕过防抖的运行(singleflight 窗口合并)。
      let settlePending!: (d: AudioCliDiagnostic) => void
      let failPending!: (e: unknown) => void
      const pendingRecheck = new Promise<AudioCliDiagnostic>((resolve, reject) => {
        settlePending = resolve
        failPending = reject
      })
      // 无加入者时拒绝不打 unhandledRejection(加入者仍收原拒绝; 错误诚实上抛)。
      pendingRecheck.catch(() => {})
      setPendingStartupAudioCliRecheck(pendingRecheck)
      startupRecheckTimer = setTimeout(() => {
        startupRecheckTimer = null
        setPendingStartupAudioCliRecheck(null)
        void runStartupAudioCliDiagnostic({ source: 'recheck' })
          .then((d) => {
            settlePending(d)
            const attention = d.findings.filter((f) => f.severity === 'error')
            if (attention.length > 0) {
              log.warn('[AudioCliStartup] config changed, recheck found issues: ' + attention.map((f) => f.checkId + ': ' + f.message).join(' | '))
            } else {
              log.info('[AudioCliStartup] config changed, recheck passed')
            }
          })
          .catch((e) => {
            failPending(e)
            log.warn('[AudioCliStartup] config-change recheck failed (non-fatal)', e)
          })
      }, 300)
    })

    // inc-377: 配置文件监视面接线 —— userData 目录 config.json 外部变更
    // (用户编辑器直改/其他进程写入)经防抖重载后发 fileWatch 差异事件, 复用上方
    // 诊断接线的失效 + 防抖复核链。VS Code settings.json watcher 等价。
    ConfigStore.getInstance().startFileWatch()

    // 【P0 工程规范】主进程兜底: 未捕获异常/未处理 rejection 不再静默 ——
    //   进 electron-log + 错误台账(main-uncaught / main-rejection 分类)。
    //   注意: 只记录不退出 —— Electron 主进程崩溃等于白屏, 记录后保持存活让用户至少能保存数据。
    process.on('uncaughtException', (err) => {
      console.error('[main] uncaughtException:', err);
      try {
        errorLedger?.append({ kind: 'main-uncaught', message: err?.message ?? String(err), source: 'main', stack: err?.stack });
      } catch { /* swallow */ }
    });
    process.on('unhandledRejection', (reason) => {
      console.error('[main] unhandledRejection:', reason);
      try {
        errorLedger?.append({ kind: 'main-rejection', message: reason instanceof Error ? reason.message : String(reason), source: 'main', stack: reason instanceof Error ? reason.stack : undefined });
      } catch { /* swallow */ }
    });

    // 3. 主窗显示门(设计稿 §5 / F5): 在 createMainWindow 之前挂接, 让 ready-to-show 受 BootDirector 调度
    //   旁路(NW_SKIP_SPLASH / NW_E2E)= true → ready-to-show 立即 show, 等价既有行为
    //   正常路径 = false → 挂起, 待 BootOrchestrator.reveal() → WindowManager.revealMainWindow() 显示
    const bypass =
      safeMode ||
      process.env.NW_SKIP_SPLASH === '1' ||
      process.env.NW_E2E === '1';
    windowManager = WindowManager.getInstance();
    windowManager.setRevealGate(() => bypass);

    // 3.bis NOVA #003-C · M2(第②笔): 创建主窗(受门控) + Boot 编排 — 收口调度主窗显示 + splash 生命周期
    //   交叉引用: core/BootOrchestrator.ts(编排) + core/BootDirector.ts(状态机, 11 例单测)
    //   + core/SplashWindow.ts(splash) + WindowManager.setRevealGate/revealMainWindow(门控+收口)
    //   旁路: NW_SKIP_SPLASH=1 / NW_E2E=1 → 立即放行, splash 不启动(e2e 路径)
    await windowManager.createMainWindow();
    if (bypass) {
      // e2e 旁路: ready-to-show 已被 gate=true 直接 show; 显式补一次 revealMainWindow 兜底
      //   (若 ready-to-show 早于 gate 到位则 pendingReveal 挂起, revealMainWindow 补齐)
      windowManager.revealMainWindow();
    }

    // AutoUpdater must bind immediately after the loaded window exists. Waiting
    // for another ready-to-show listener here races the renderer's own load and
    // can leave both the native listener registration and E2E feed unapplied.
    const mainWindow = windowManager.getMainWindow();
    if (mainWindow && !safeMode) {
      try {
        autoUpdater?.initialize(mainWindow);
        log.info('[main] AutoUpdater 初始化完成');
      } catch (e) {
        log.error('[main] AutoUpdater 初始化失败(非致命)', e);
      }
    } else if (safeMode) {
      boot.pushBootLog('WARN', '安全模式：已跳过自动更新检查', 'platform');
    }

    try {
      boot.setLog({
          info: (m, e) => log.info(m, e),
          warn: (m, e) => log.warn(m, e),
          error: (m, e) => log.error(m, e),
        })
        .start(
          {
            // 三"无信号"子系统的同步 .getInstance() 触发(设计稿 F3: 禁造 onReady/warmup)
            'llm-config': () => LlmConfigStore.getInstance(),
            memory: () => HermesAdapter.getInstance(),
            skills: safeMode ? () => undefined : () => SkillLoader.getInstance(),
          },
          () => windowManager.revealMainWindow(),
          { bypass: safeMode },
        );
      // 真实启动日志流起点: 此刻 splash 已就绪, 后续每个真实初始化节点都会推一行
      boot.pushBootLog('INFO', '启动编排就绪，splash 已建立', 'boot');
    } catch (err) {
      // Boot 编排失败不致命: 降级直开主窗(设计稿 F7)
      log.warn('[main] NOVA boot 编排启动异常, 降级直开主窗', err);
      windowManager.setRevealGate(null); // 拆门 → ready-to-show 直接 show
      windowManager.revealMainWindow();
    }

    // 4. 初始化全局快捷键
    globalShortcut = GlobalShortcut.getInstance();
    globalShortcut.registerAll();
    boot.pushBootLog('INFO', '全局快捷键已注册', 'platform');

    // 5. 初始化托盘
    trayManager = TrayManager.getInstance();
    trayManager.create();
    boot.pushBootLog('INFO', '系统托盘已创建', 'platform');

    // 6. 权限初始化 (M1 P0-1 重构: 不调用 forceResetToPermissive)
    // - loadConfig 已处理: 首次启动 → initDefaultPermissionSets (默认 safe / least privilege)
    // - 已有 activeSetId → 尊重用户选择,不做任何事
    // - 显式重置路径: 1) IPC `permissions:reset` force:true 2) NW_DEV=1 3) NW_RESET_PERMISSIONS=1
    // 见 PermissionConfig.forceResetToPermissive (保留函数作 migration 工具, 不再每次启动调用)
    const permissionConfig = PermissionConfig.getInstance();
    void permissionConfig; // 保留 import, forceResetToPermissive 通过 IPC 调用
    boot.pushBootLog('INFO', '权限配置已加载', 'config');

    // 7. 加载配置
    const configStore = ConfigStore.getInstance();
    const alwaysOnTop = configStore.get('window.alwaysOnTop') || false;
    if (alwaysOnTop) {
      windowManager.setAlwaysOnTop(true);
    }

    const edgeHideEnabled = configStore.get('window.edgeHideEnabled') || false;
    if (edgeHideEnabled) {
      windowManager.setEdgeHideEnabled(true);
      windowManager.setupEdgeHide();
    }
    boot.pushBootLog('INFO', '窗口偏好配置已加载', 'config');

    // 8. 初始化网关（安全模式跳过所有监听端口与外部连接）
    if (safeMode) {
      boot.pushBootLog('WARN', '安全模式：已跳过 OpenClaw 网关', 'gateway');
    } else {
      gateway = OpenClawGateway.getInstance();

      // 9. 启动网关服务
      log.info('正在自动启动OpenClaw网关服务...');
      boot.pushBootLog('INFO', '正在启动 OpenClaw 网关服务…', 'gateway');
      const gatewayResult = await gateway.start();

      if (gatewayResult.success) {
        log.info('========== OpenClaw网关启动成功 ==========');
        boot.pushBootLog('INFO', 'OpenClaw 网关服务已就绪', 'gateway');
      } else {
        log.error('OpenClaw网关启动失败', { error: gatewayResult.error });
        boot.pushBootLog('ERROR', `OpenClaw 网关启动失败: ${String(gatewayResult.error)}`, 'gateway');
      }
    }

    // 10. 开发模式下打开DevTools
    // 【M4-M 修】e2e 不开 —— DevTools 会 docked 住,实测把页面视口从 1280 挤到 725
    // (面板占 555px)→ e2e 一直在一个**被裁窄**的界面里跑:
    // 页面头部右侧的按钮落在视口外(看不见、点不到、位置断言全失真)。
    // e2e 自己有 console 捕获,不需要 DevTools。
    if (isDev && process.env.NW_E2E !== '1') {
      windowManager.getMainWindow()?.webContents.openDevTools();
    }

    // ============ W7.0.1 W3+ 子系统 wire ============
    try {
      // 1. HermesAdapter warmup(记忆检索桥接)
      const hermes = HermesAdapter.getInstance();
      boot.pushBootLog('INFO', '记忆检索桥接已初始化', 'memory');

      // 1b. 记忆策展调度器 —— 把 curate() 真正跑起来
      // 【为什么必须有这一步】HermesAdapter.curate() 实现了遗忘/晋升/压缩三条规则，
      // 但此前**没有任何调用方**，等于记忆只增不减、全堆在 conversation 层。
      // 这里是「空闲 10 分钟 + 最小间隔 2 小时」的触发层，对标 Hermes Agent 的
      // 2 小时 memory nudge。失败只会退避重试，绝不影响主流程。
      if (safeMode) {
        boot.pushBootLog('WARN', '安全模式：已跳过记忆策展调度器', 'memory');
      } else {
        const curator = new MemoryCuratorScheduler(hermes);
        curator.start();
        memoryCurator = curator;
        // 订阅用户活动：ChatManager 每收到一条消息就发一次，调度器据此判断空闲。
        // 不订阅的话 lastActivityAt 永远停在启动时刻，过了 idleMs 就会误判为"一直空闲"。
        EventBus.getInstance().subscribe('user:activity', () => {
          memoryCurator?.noteActivity();
        });
        boot.pushBootLog('INFO', '记忆策展调度器已启动', 'memory');
      }

      // 2c. 网络请求归因（默认关闭）
      // 【默认关的理由】归因靠注入 HTTP(S)_PROXY 实现，代理本身是新的故障点。
      // 用户没主动开时，连 env 合并不发生 —— 行为与加这个功能前完全一致。
      // 开启后才记录"哪个命令访问了哪个域名"，用于事后审计。
      // 它**不阻止**网络访问（应用层做不到，见 NetworkAttribution 头部说明）。
      if (safeMode) {
        boot.pushBootLog('WARN', '安全模式：已跳过网络归因代理', 'security');
      } else if (ConfigStore.getInstance().get('nova.networkAttribution.enabled') === true) {
        const attribution = NetworkAttribution.getInstance();
        // 归因结果落到现有审计文件（openclaw.audit.jsonl），用 kind:'network' 区分，
        // 不另建一套日志体系 —— 用户查审计时只需要看一个地方。
        attribution.setSink((entry) => {
          try {
            const file = join(app.getPath('userData'), 'audit', 'openclaw.audit.jsonl');
            fs.mkdirSync(dirname(file), { recursive: true });
            fs.appendFileSync(
              file,
              JSON.stringify({
                ts: new Date().toISOString(),
                kind: 'network',
                phase: 'request',
                ...entry,
              }) + '\n',
              'utf8',
            );
          } catch (e) {
            // 审计写失败不能影响归因本身，更不能影响命令
            log.warn('[main] 网络归因审计写入失败', { error: String(e) });
          }
        });
        const r = await attribution.enable();
        boot.pushBootLog(
          r.ok ? 'INFO' : 'WARN',
          r.ok ? `网络归因已启用（端口 ${r.port}）` : `网络归因启用失败：${r.error}`,
          'security',
        );
      } else {
        boot.pushBootLog('INFO', '网络归因未启用（默认关闭）', 'security');
      }

      // 3. CapabilityRegistry: 标记初始化完成(W3.2 骨架)
      CapabilityRegistry.getInstance().markInitialized();
      boot.pushBootLog('INFO', '能力注册表已就绪', 'skills');

      // 4. AgentBrain → ChatManager 接入
      //
      // 【v4.8 收敛并行路径】此前这里先注册 AgentBrainImpl（纯 stub：think 只回
      // 一句「未接入真实模型」的占位文案），紧接着又注册 LlmAgentBrain ——
      // 而 registerAgent 是直接赋值，后注册的会覆盖前者。也就是说
      // AgentBrainImpl 那行注册从未真正生效，是纯死代码。
      //
      // 现在只注册一个 brain。注意 LlmAgentBrain 实现的是 contracts/types 里的
      // AgentBrain interface，与 registerAgent 的参数类型同构，无需 cast。
      try {
        ChatManager.getInstance().registerAgent(LlmAgentBrain.getInstance())
        log.info('[main] LlmAgentBrain registered')
        boot.pushBootLog('INFO', 'LLM Agent 已注册', 'llm-config');
      } catch (e) {
        // 【不再回退到 stub】stub 已删除。注册失败必须让人看见 ——
        // 静默回退到"永远回占位文案的 brain"比直接报错更糟。
        log.error('[main] LlmAgentBrain 注册失败，助手将不可用', e)
        boot.pushBootLog('ERROR', 'LLM Agent 注册失败，助手不可用', 'llm-config');
      }

      // 5. D1 截屏问答 skill 注册 + 全局快捷键
      if (safeMode) {
        boot.pushBootLog('WARN', '安全模式：已跳过录屏与内置技能注册', 'skills');
      } else {
        const builtinResults = await bootstrapBuiltinSkills({
          registerD1Shortcut: registerD1ScreenshotShortcut,
          registerD1Skill: ensureD1SkillRegistered,
          registerD5Skill: registerD5RecordingToSkill,
        });
        for (const result of builtinResults) {
          if (result.status === 'fulfilled') {
            boot.pushBootLog('INFO', `内置技能已注册: ${result.name}`, 'skills');
          } else {
            log.error('[main] 内置技能注册失败(已隔离)', {
              name: result.name,
              error: result.error?.message,
            });
            boot.pushBootLog('WARN', `内置技能注册失败(已隔离): ${result.name}`, 'skills');
          }
        }
      }

      // 6.bis W8: 注册已启用的 IM 通道到 ChannelRouter(使 channel:send 可用)
      if (safeMode) {
        boot.pushBootLog('WARN', '安全模式：已跳过 IM 通道与入站轮询', 'channels');
      } else {
        try {
          // 【inc-322】入站媒体持久化根(userData 纪律 —— main.ts setPath 之后, initChannels 之前)
          setInboundMediaRoot(join(app.getPath('userData'), 'media', 'feishu-inbound'));
          initChannels();
          boot.pushBootLog('INFO', 'IM 通道已注册', 'channels');
        } catch (e) {
          log.warn('[main] initChannels 失败(非致命)', e);
          boot.pushBootLog('WARN', 'IM 通道初始化失败(非致命)', 'channels');
        }
      }

      log.info('[main] W3+ 子系统 wire 完成');
    } catch (e) {
      log.error('[main] W7.0.1 W3+ wire 失败(非致命)', e);
    }

    log.info('========== New World应用启动完成 ==========');

    // ============ M1: MCP 运行时启动 (auto-start enabled servers) ============
    // 【inc-155】先接线 tools/list_changed → agent 工具表重同步桥(在 auto-start 之前,
    // 确保任何 server 发出工具变更通知时桥已就位);桥幂等且非致命。
    registerMcpToolsChangeBridge();
    // 不阻塞启动: 启动失败只 log, 不影响 app
    if (safeMode) {
      boot.pushBootLog('WARN', '安全模式：已跳过 MCP 自动启动', 'mcp');
    } else {
      try {
        const mgr = McpManager.getInstance();
        const servers = McpConfigStore.getInstance().list();
        boot.pushBootLog('INFO', `正在拉起 ${servers.filter((s) => s.enabled).length} 个 MCP server…`, 'mcp');
        for (const cfg of servers) {
          if (!cfg.enabled) continue;
          // Do not await, but isolate both synchronous registration failures and
          // asynchronous startup failures so the next configured server still runs.
          void runIsolatedStartupStep(cfg.name, () => mgr.startServer(cfg)).then(async (result) => {
            try {
              if (result.status === 'rejected') {
                log.warn('[main] MCP server start failed', {
                  name: cfg.name,
                  err: result.error?.message ?? 'unknown startup failure',
                });
                boot.pushBootLog('WARN', `MCP server 启动失败: ${cfg.name}`, 'mcp');
                return;
              }
              const status = result.value;
              log.info('[main] MCP server started', { name: cfg.name, state: status.state, tools: status.toolCount });
              boot.pushBootLog(
                status.state === 'ready' ? 'INFO' : 'WARN',
                status.state === 'ready'
                  ? `MCP server ready: ${cfg.name}`
                  : `MCP server ${status.state}: ${cfg.name}`,
                'mcp',
              );
              // 【M3-A】server 就绪后把它的工具同步进 agent 工具表 ——
              // 否则 MCP 能力只在 IPC 层,LLM 永远看不到(装了 server 也白装)。
              if (status.state === 'ready') {
                try {
                  const res = await LlmAgentBrain.getInstance().syncMcpTools();
                  if (res.added.length > 0) {
                    log.info('[main] MCP 工具已接入 agent', { added: res.added.length, total: res.added.length + res.skipped.length });
                  }
                } catch (e) {
                  log.warn('[main] MCP 工具同步失败(非致命)', e);
                }
              }
            } catch (error) {
              log.warn('[main] MCP startup result handling failed(隔离)', {
                name: cfg.name,
                error: error instanceof Error ? error.message : String(error),
              });
              boot.pushBootLog('WARN', `MCP server 后处理失败: ${cfg.name}`, 'mcp');
            }
          });
        }
      } catch (e) {
        log.warn('[main] MCP auto-start 失败(非致命)', e);
        boot.pushBootLog('WARN', 'MCP 自动启动失败(非致命)', 'mcp');
      }
    }
    // ============ 插件 SDK: 恢复上次启用的插件并把工具同步进 agent ============
    // 不阻塞启动: 插件激活失败只 log, 不影响 app(逐插件隔离)。
    if (safeMode) {
      boot.pushBootLog('WARN', '安全模式：已跳过插件自动激活', 'plugin');
    } else {
      try {
        const pluginManager = PluginManager.getInstance();
        // 沙箱崩溃接线:记录置 error 由管理器完成,这里把崩溃插件的工具从 agent 移除
        pluginManager.setCrashHandler((pluginId, reason) => {
          log.warn(`[main] 插件 ${pluginId} 沙箱崩溃 — 移除其工具(${reason})`);
          try {
            LlmAgentBrain.getInstance().removePluginTools(pluginId);
          } catch (e) {
            log.warn(`[main] 移除插件 ${pluginId} 工具失败(非致命)`, e);
          }
        });
        const records = await pluginManager.initialize();
        const activeCount = records.filter((r) => r.state === 'active').length;
        if (activeCount > 0) {
          const sync = LlmAgentBrain.getInstance().syncPluginTools(pluginManager.getAllActiveTools());
          boot.pushBootLog('INFO', `插件已激活 ${activeCount} 个,接入 ${sync.added.length} 个插件工具`, 'plugin');
        } else {
          boot.pushBootLog('INFO', '无启用插件,跳过插件激活', 'plugin');
        }
      } catch (e) {
        log.warn('[main] 插件初始化失败(非致命)', e);
        boot.pushBootLog('WARN', '插件初始化失败(非致命)', 'plugin');
      }
    }

    // ============ 观测趋势告警:启动即评估一轮,之后定时评估 ============
    // 不阻塞启动:服务层已隔离评估/通知失败,这里再兜一层(非致命)。
    try {
      TrendAlertMonitor.getInstance().start();
    } catch (e) {
      log.warn('[main] 趋势告警启动失败(非致命)', e);
    }

    if (safeMode) {
      startupRecovery.markSafeModeReady();
    } else {
      startupRecovery.markHealthy();
      updateRecovery?.markHealthy(app.getVersion());
      const confirmTimer = setTimeout(() => {
        updateRecovery?.confirmHealthy(app.getVersion());
      }, UPDATE_STABILITY_WINDOW_MS);
      confirmTimer.unref?.();
    }
    boot.pushBootLog('INFO', '启动完成', 'boot');
  } catch (error) {
    log.error('应用启动失败', error);
    boot.pushBootLog('ERROR', `应用启动失败: ${String(error)}`, 'boot');
    startupRecovery?.markFailed(error);
    await enterRecoveryMode(error);
  }
});

/**
 * 主启动链失败后的最后一道进程内恢复路径。
 *
 * 它不再直接退出进程，而是保留 userData，强制当前会话进入安全模式，并建立
 * 最小可用工作台：窗口、配置 IPC、错误台账和一个可操作的安全模式提示。
 */
async function enterRecoveryMode(error: unknown): Promise<void> {
  if (recoveryModeStarted) return;
  recoveryModeStarted = true;
  safeMode = true;
  process.env.NW_SAFE_MODE = '1';
  if (!startupRecovery) {
    try {
      startupRecovery = new StartupRecoveryLedger({
        filePath: join(app.getPath('userData'), 'startup-recovery.json'),
        explicitSafeMode: true,
      });
      StartupRecoveryLedger.setActive(startupRecovery);
    } catch (e) {
      log.warn('[main] 恢复模式启动账本初始化失败(非致命)', e);
    }
  }
  startupRecovery?.enterSafeMode(error);

  try {
    setupAppMenu();

    if (!ipcServer) {
      ipcServer = IpcServer.getInstance();
      ipcServer.registerHandlers();
    }

    try {
      if (!updateRecovery) {
        updateRecovery = new UpdateRecoveryManager({
          baseDir: join(app.getPath('userData'), 'update-recovery'),
          userDataDir: app.getPath('userData'),
        });
        UpdateRecoveryManager.setActive(updateRecovery);
      }
      autoUpdater ??= new AutoUpdater(updateRecovery);
      autoUpdater.registerIpcHandlers();
    } catch (e) {
      log.warn('[main] 恢复模式注册自动更新 IPC 失败(非致命)', e);
    }

    if (!errorLedger) {
      errorLedger = new ErrorLedger();
      errorLedger.registerIpcHandlers();
    }

    // inc-171: 恢复模式同样接线崩溃收集(install 幂等,正常路径已装则无操作)
    CrashReportCollector.getInstance().install();

    windowManager ??= WindowManager.getInstance();
    windowManager.setRevealGate(null);
    if (!windowManager.getMainWindow()) {
      await windowManager.createMainWindow();
    }
    windowManager.revealMainWindow();
    startupRecovery?.markSafeModeReady();
    boot.pushBootLog(
      'WARN',
      `启动失败后已进入安全模式：${error instanceof Error ? error.message : String(error)}`,
      'boot',
    );
  } catch (recoveryError) {
    log.error('[main] 安全模式恢复失败，无法打开工作台', recoveryError);
    try {
      dialog.showErrorBox(
        'New World 启动恢复失败',
        [
          '应用无法打开恢复工作台，用户数据没有被删除。',
          '',
          `原始错误：${error instanceof Error ? error.message : String(error)}`,
          `恢复错误：${recoveryError instanceof Error ? recoveryError.message : String(recoveryError)}`,
          '',
          `数据目录：${app.getPath('userData')}`,
        ].join('\n'),
      );
    } catch {
      /* 最后兜底弹窗失败时只能退出 */
    }
    app.quit();
  }
}

function hasExplicitSafeModeFlag(): boolean {
  return (
    process.argv.includes('--safe-mode') ||
    process.argv.includes('--safe-mode=true') ||
    process.env.NW_SAFE_MODE === '1'
  );
}

app.on('window-all-closed', () => {
  log.info('所有窗口已关闭');
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    windowManager = WindowManager.getInstance();
    windowManager.createMainWindow();
  }
});

app.on('before-quit', async () => {
  log.info('应用即将退出');

  trayManager?.setQuitting(true);

  // IM 真连通:停止 Telegram 入站长轮询与入站桥接,避免退出后残留后台请求
  try {
    await shutdownChannels();
  } catch (e) {
    log.warn('[main] shutdownChannels 失败(非致命)', e);
  }

  if (gateway) {
    try {
      log.info('正在停止OpenClaw网关...');
      await gateway.stop();
      log.info('网关已停止');
    } catch (error) {
      log.error('停止网关时出错', error);
    }
  }

  // M1: 停止所有 MCP server 子进程
  try {
    log.info('正在停止所有 MCP server...');
    await McpManager.getInstance().stopAll();
    log.info('MCP servers 已停止');
  } catch (error) {
    log.error('停止 MCP servers 出错', error);
  }

  // 观测趋势告警:停掉定时评估(非致命)
  try {
    TrendAlertMonitor.getInstance().stop();
  } catch (error) {
    log.warn('[main] 停止趋势告警失败(非致命)', error);
  }

  // 插件沙箱:停止全部插件子进程(Job Object KILL_ON_JOB_CLOSE 兜底;非致命)
  try {
    await PluginManager.getInstance().shutdownAll();
    log.info('插件沙箱进程已停止');
  } catch (error) {
    log.warn('[main] 停止插件沙箱进程失败(非致命)', error);
  }

  globalShortcut?.destroy();
  trayManager?.destroy();
  MiniWindow.getInstance().destroy();

  if (ipcServer) {
    ipcServer.destroy();
  }

  if (windowManager) {
    windowManager.destroy();
  }
});

process.on('uncaughtException', (error) => {
  log.error('未捕获的异常', error);
  if (!isDev) {
    // 用顶部静态 import 的 dialog,不要在这里 require('electron'):
    // 主进程产物若切到 ESM(Electron 28+ 已支持,鸿蒙 34.x runtime 同样),
    // 裸 require 会直接 ReferenceError,导致崩溃兜底弹窗自己先崩。
    dialog.showErrorBox('应用错误', `发生未知错误: ${error.message}`);
  }
});

process.on('unhandledRejection', (reason) => {
  log.error('未处理的Promise拒绝', reason);
});

function setupAppMenu(): void {
  const emptyMenu = Menu.buildFromTemplate([]);
  Menu.setApplicationMenu(emptyMenu);
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
  }
  log.debug('应用菜单已配置为隐藏');
}

app.on('web-contents-created', (_, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  // inc-66: 拦截页内导航(v-html 链接/注入内容不可把 SPA 导航走);外链经上方 window-open 交系统浏览器
  contents.on('will-navigate', (event, url) => {
    if (shouldBlockNavigation(contents.getURL(), url)) event.preventDefault();
  });
});
