# 调研报告: 防抖窗口内拉取语义面 —— 窗口拉取 singleflight 合并(inc-378)

## 一 问题与动机

runStartupAudioCliDiagnostic 已有缓存/在飞共享/代际守卫(inc-348/353), 但防抖窗口内
(reset 后、复核定时器触发前)没有可共享的在飞: IPC 拉取在窗口内到达时经 pull-or-run
立即补跑, 绕过防抖 —— 对突发中途配置跑检测, 且结果可能被代际守卫作废(浪费 CLI 检测
spawn)。inc-353 注释「渲染端重拉经 pull-or-run 在飞共享自然合并」在窗口内不成立。
本面: 待定防抖复核注册接缝 + 窗口感知拉取(singleflight 窗口合并); 接线注册复核
Promise, 窗口内拉取共享之。

## 二 取证

- 外部证据(GitHub api.github.com 代码搜索 + contents 接口, 2026-12-15, 令牌认证):
  - golang/groupcache singleflight/singleflight.go(sha=ff2c2ee4f3d625657bcd7fc13d14763dc36b0a54,
    归档 .tmp-build-logs/singleflight-inc378.go, 1682 bytes): 「Package singleflight
    provides a duplicate function call suppression mechanism」+ Do: 「making sure
    that only one execution is in-flight for a given key at a time. If a duplicate
    comes in, the duplicate caller waits for the original to complete and receives
    the same results.」—— 重复调用者等待原始调用并收同一结果, pull-join 直接先例。
  - microsoft/vscode src/vs/base/common/async.ts(sha=e388dc26b84f38085247f13d7671c7624603584b,
    归档 .tmp-build-logs/vscode-async-inc378.ts, 74541 bytes): L1190-1263
    RunOnceScheduler —— schedule()(cancel previous + 重置时)/cancel()/isScheduled()/
    flush() —— 待定调度器状态暴露先例(isScheduled 即窗口状态; flush 窗口压缩)。
  - k8s observedGeneration 收敛(inc-353 已归档语义): 代际守卫重试透传 —— 共享复核
    运行期间失效, 旧代际作废以最新世代重试, 共享 Promise 最终回最新世代结果(加入者
    收敛语义)。
- 本地证据(行号为改动前基线):
  - electron/llm/AudioCliStartupDiagnostic.ts: runStartupAudioCliDiagnostic L67-102
    (缓存/在飞共享/代际守卫); resetStartupAudioCliDiagnostic L116-121(代际递增, 清
    缓存); 无待定复核概念(仓内 pendingRecheck 零匹配)。
  - electron/main.ts L370-388: inc-353 防抖复核接线(reset + leading 窗口 + 300ms
    复核)—— 窗口期即拉取合并盲区。
  - electron/ipc/nova.ts L156-164: IPC 拉取 handler 直接 runStartupAudioCliDiagnostic
    (无窗口感知)。
  - tests/unit/audio-cli-startup-diagnostic.test.ts: 23 例(inc-348/353/354/356/369
    基线)。

## 三 行业交叉参照

- singleflight(groupcache): duplicate function call suppression —— 「duplicate caller
  waits for the original to complete and receives the same results」—— 窗口内拉取
  共享待定复核的设计依据。
- VS Code RunOnceScheduler: schedule/isScheduled/flush 待定调度器状态暴露 —— 窗口
  状态暴露先例; trailing 与 leading 防抖均为成熟惯例, 本轮不改 inc-353 leading
  共享窗口契约。
- k8s observedGeneration: 收敛语义 —— 加入者经代际守卫重试透传最终收最新世代结果。
- 学术侧无直接对应(pull-join 防抖语义属缓存踩踏防治/请求合并工程实践) —— 如实声明。

## 四 设计与实现

1. 模块接缝(AudioCliStartupDiagnostic.ts): pendingRecheck + setPendingStartupAudioCliRecheck(p|null)
   注册/清除(接线与测试隔离共用入口); 生命周期归接线所有(调度时注册, 定时器触发时
   清除; reset 不清除 —— 窗口幸存失效, JSDoc 显式标注)。
2. pullStartupAudioCliDiagnostic(opts): 缓存命中直接回; 窗口内有待定复核共享之;
   否则回退标准 pull-or-run 补跑。
3. 接线(main.ts): 复核定时器调度时构造 pending Promise(settle/fail)并注册; 预挂
   noop catch(无加入者时拒绝不打 unhandledRejection —— 加入者仍收原拒绝, 错误诚实
   上抛); 定时器触发先清 pending 再跑; run 成功/失败 settle/fail pending(日志行为
   不变)。
4. 消费端(nova.ts): IPC 拉取 handler 切 pullStartupAudioCliDiagnostic(data/信封契约
   不变, ranAt 维度不变)。
5. leading 窗口契约不变(窗口内多次变更共享一次复核); 零新 IPC 通道(315 不变);
   零 preload/渲染端改动。

## 五 偏离与如实声明

- VS Code RunOnceScheduler 为 trailing 防抖; 本仓窗口为 leading 调度 + 共享(inc-353
  契约)—— 两种防抖语义均为成熟惯例, 本轮不改契约只补窗口拉取语义。
- 待定复核生命周期归接线(非模块内定时器): 避免改动模块测试隔离面; reset 不清
  pending, 测试显式注册/清除接缝。
- 定时器已触发但 run 未完成的拉取: 无 pending, 由模块自身在飞共享接管(既有契约,
  不变)。
- pending 复核失败时加入者收原拒绝(诚实上抛); IPC 信封侧既有 catch 承载。
- noop catch 仅防 unhandledRejection: 加入者拒绝语义不受影响(诚实上抛)。
- 学术侧无直接对应 —— 如实声明。

## 六 测试

- tests/unit/audio-cli-startup-diagnostic.test.ts 新增 describe 7 例(缓存命中不加入
  待定 / 窗口内拉取共享待定复核且 runner 只跑一次 / 无 pending 回退 pull-or-run /
  pending 失败拒绝诚实上抛且清除后重试成功 / reset 不清 pending 窗口幸存失效 /
  代际守卫重试透传加入者收敛最新世代 / 清除 pending 后起新跑)。
- 既有 23 例回归全绿; config-store-change 8 例 + config-store-file-watch 8 例回归全绿。
- 定向 3 文件 46 例全绿。
- vue-tsc --noEmit 通过; eslint 改动 4 文件通过。
- 全量 Vitest 8115 passed, 0 failed, 36 skipped, 572 文件, 时长 591.27s。

## 七 Backlog 增量

- 防抖窗口内拉取语义面兑现(本面; inc-353 注释「自然合并」主张的窗口补齐闭环)。
  本轮不做(backlog 如实挂账): 派生态刷新通用接线面; provider 转写面时长限制面;
  echoTranscript 出站回显面; 归一产物复用面; 转写质量反馈面; 格式探测面; 理解缓存面;
  理解自动路由面; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest
  转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键
  路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证;
  永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源;
  媒体逐行增量推送通道; 大媒体流式预览; EventBus 历史面持久化可选面; fsync 可选面。
