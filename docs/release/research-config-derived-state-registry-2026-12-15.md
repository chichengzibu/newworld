# 调研报告: 配置派生态刷新通用接线面 —— ConfigDerivedStateRegistry(inc-379)

## 一 问题与动机

inc-353 启动诊断配置变更失效面与 inc-378 待定防抖复核接缝均为 main.ts 手动接线
(onDidChange 监听 + leading 300ms 定时器 + pending 注册/清除 + noop catch 预挂),
约 40 行接线代码。仓内「配置变更 -> 缓存派生态陈旧 -> 失效 + 防抖刷新」语义的
消费者仅此一处, 当时抽象不值得; 但 backlog(inc-353 报告取证)已预期「其他缓存派生态
如转写配置/视觉配置可复用 onDidChange 接线」—— 转写配置/视觉配置当前每次调用读
ConfigStore 新值(无缓存), 一旦引入缓存(backlog: 归一产物复用面/理解缓存面)即重复
同一套失效 + 刷新接线。
本面: 建通用注册基座 ConfigDerivedStateRegistry, 并把启动诊断手动接线迁移为首个
注册者(以真实用户证明通用性, 避免投机抽象 —— 零生产用户的注册基座不可接受)。

## 二 取证

- 外部证据(GitHub api.github.com 代码搜索 + contents 接口, 2026-12-15, 令牌认证):
  - microsoft/vscode src/vs/platform/registry/common/platform.ts
    (sha=9beaaf7c25cbb340793fdf209d279abcfb2fa025,
    归档 .tmp-build-logs/vscode-registry-platform-inc379.ts, 1696 bytes):
    IRegistry.add —— Assert.ok(!this.data.has(id), 'There is already an extension
    with this id') —— 重复 id 注册拒绝先例; dispose() —— forEach value.dispose +
    clear —— dispose 卫生先例。
  - spring-projects/spring-cloud RefreshScope.java
    (sha=211da152e9e373415e6f945919365bbc18e5e209,
    归档 .tmp-build-logs/spring-refreshscope-inc379.java, 6186 bytes):
    L70 implements ApplicationContextAware, ApplicationListener<ContextRefreshedEvent>,
    Ordered; L112 onApplicationEvent -> start(event); L158 refresh(name):
    if (super.destroy(name)) —— 事件驱动缓存失效先例(派生态失效语义同构;
    注: RefreshScope 监听 ContextRefreshedEvent 而非 EnvironmentChangeEvent)。
  - microsoft/vscode RunOnceScheduler(vscode-async-inc378.ts, sha=e388dc2, inc-378
    已归档): schedule/isScheduled/flush 待定调度器状态暴露 —— 窗口状态先例。
  - golang/groupcache singleflight(singleflight-inc378.go, sha=ff2c2ee, inc-378 已
    归档): duplicate caller waits for the original and receives the same results ——
    窗口合并先例。
  - k8s observedGeneration 收敛(inc-353 已归档语义): 加入者经代际守卫重试透传收敛。
- 本地证据(行号为改动前基线 1174db3):
  - electron/main.ts L366-405: inc-353/378 手动接线块(onDidChange + startupRecheckTimer
    + pendingRecheck deferred + settle/fail 贯穿 + 日志行)。
  - electron/core/ConfigStore.ts: ConfigChangeRecord L31-35 / ConfigChangeSource L38 /
    onDidChange L411(返回退订函数)/ emitChange L418+(监听器异常隔离)。
  - electron/llm/AudioCliStartupDiagnostic.ts: reset L119-124(代际递增)/
    pendingRecheck 接缝 L126-137 / pullStartupAudioCliDiagnostic L149-155(窗口感知
    拉取)/ isAudioCliDiagnosticConfigKey 文末(键过滤)。
  - 仓内唯一 onDidChange 消费者 = main.ts 手动接线(无其他缓存派生态)。

## 三 行业交叉参照

- VS Code IRegistry: 重复 id Assert 拒绝 —— registerConfigDerivedState 重复名 throw
  设计依据; dispose 卫生 —— disposeConfigDerivedState 设计依据。
- Spring Cloud RefreshScope: 事件驱动缓存失效(super.destroy(name) +
  RefreshScopeRefreshedEvent)—— 命中即失效语义依据; 监听 ContextRefreshedEvent
  (非 EnvironmentChangeEvent), 事件类型不同而语义同构。
- VS Code RunOnceScheduler: schedule/isScheduled/flush —— 窗口状态(entry.timer 守卫)
  先例。
- groupcache singleflight: duplicate caller 合并 —— 窗口内拉取共享待定复核先例
  (inc-378 已兑现)。
- k8s observedGeneration: 加入者经代际守卫重试透传收敛(inc-353/378 已兑现, 本面沿用)。
- 学术侧无直接对应(派生态失效刷新属缓存失效/事件驱动工程实践)—— 如实声明。
## 四 设计与实现

1. 新模块 electron/core/ConfigDerivedStateRegistry.ts:
   - registerConfigDerivedState<T>(opts) -> unregister 闭包(幂等); 重复名 throw;
   - ConfigDerivedWindowState<T> { refresh: Promise<T> }; ConfigDerivedStateOptions:
     name / matches(ConfigChangeRecord) / invalidate / refresh + 可选 onWindowOpen /
     onWindowClose;
   - 懒订阅: 首注册订阅 ConfigStore.onDidChange; entries 空置退订(注册卫生);
   - dispatch: 遍历 entries; matches 异常 log.warn 隔离; 命中 -> invalidate(异常隔离)
     -> timer!==null 仅失效不新开窗口(leading 窗口) -> openWindow;
   - openWindow: deferred promise(settle/fail 闭包) + noop catch 预挂(防
     unhandledRejection, inc-378 纪律) + onWindowOpen 同步调用(带 window, 异常隔离)
     + setTimeout(DEBOUNCE_MS=300);
   - 定时器回调: timer=null + windowFail=null + onWindowClose(异常隔离) +
     Promise.resolve().then(refresh)(同步 throw 亦转拒绝) -> settle/fail 诚实上抛
     (registry 不记业务结果日志, 归消费者);
   - unregister/dispose: terminateWindow —— clearTimeout + 窗口以显式 cause 拒绝
     (derived state unregistered: name / derived state disposed), 加入者不挂起;
     maybeUnsubscribe。
2. main.ts 迁移: L366-405 手动接线块替换为 registerConfigDerivedState<AudioCliDiagnostic>
   注册(name='audio-cli-startup-diagnostic'; matches=isAudioCliDiagnosticConfigKey;
   invalidate=reset; refresh=run({source:'recheck'}); onWindowOpen=
   setPending(window.refresh)+日志行 catch; onWindowClose=setPending(null))。
   行为契约等价: per hit reset = invalidate per hit; leading 窗口 = entry.timer 守卫;
   onWindowClose 定时器触发清 pending = 旧行为; 窗口内拉取经 pendingRecheck 接缝共享
   (=旧); 失败后 pending 已清 -> 下次拉取新跑(=旧)。
3. 零新 IPC 通道(315 不变); 零 preload/渲染端改动; inc-377 fileWatch 接线不变
   (fileWatch 差异事件同走本注册者的失效 + 复核链)。

## 五 偏离与如实声明

- RefreshScope 监听 ContextRefreshedEvent(非 EnvironmentChangeEvent)—— 事件驱动
  失效语义同构但触发事件不同, 如实描述。
- registry 不记 refresh 拒绝日志: 业务结果归消费者(main.ts 接线承载日志行),
  registry 只防 unhandledRejection; 消费者未挂 catch 时拒绝被 registry noop 吸收
  (设计取舍, 迁移块已显式挂 catch)。
- leading 防抖窗口(inc-353 契约)与 VS Code RunOnceScheduler trailing 语义均为成熟
  惯例, 本轮不改契约。
- unregister 仅取消未触发的窗口; 在飞 refresh 自然完成并正常 settle(生命周期诚实)。
- 学术侧无直接对应 —— 如实声明。

## 六 测试

- 新增 tests/unit/config-derived-state-registry.test.ts 9 例: 命中即失效 + 窗口共享 /
  非命中不触发 / matches+invalidate 异常隔离 / 窗口 promise 诚实上抛 / 钩子时序 /
  unregister 取消待定窗口显式 cause / 重复名 throw / 懒订阅卫生 + 再注册复订阅 /
  组合例镜像 main.ts 接线(窗口内拉取加入待定复核并收敛)。
- 既有回归全绿: audio-cli-startup-diagnostic 30 例 + config-store-change 8 例 +
  config-store-file-watch 8 例。
- 定向 4 文件 55 例全绿。
- vue-tsc --noEmit 通过; eslint 改动 3 文件通过。
- 全量 Vitest 8124 passed, 0 failed, 36 skipped, 573 文件, 时长 597.37s。

## 七 Backlog 增量

- 派生态刷新通用接线面兑现(本面; inc-353 backlog「其他缓存派生态可复用 onDidChange
  接线」闭环基座, 转写配置/视觉配置缓存引入时直接复用)。本轮不做(backlog 如实挂账):
  provider 转写面时长限制面; echoTranscript 出站回显面; 归一产物复用面; 转写质量
  反馈面; 格式探测面; 理解缓存面; 理解自动路由面; 视频抽帧; 视觉张数尺寸配置化;
  读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染;
  TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对;
  listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展;
  断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送
  通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面。