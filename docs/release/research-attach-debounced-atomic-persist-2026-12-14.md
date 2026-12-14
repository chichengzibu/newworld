# inc-337 调研报告 —— 落盘防抖与原子写: 台账持久化崩溃安全与写放大治理

日期: 2026-12-14
迭代: inc-337
主题: record 防抖调度(200ms 窗内合并一次落盘) + 临时文件/rename 原子替换(崩溃不损坏台账文件) + clear 与退出路径即时落盘 + 启动清扫临时残留 + 落盘成功计数观测面; 零新增依赖

## 一 问题与动机

- inc-331 落盘纪律为入账即落盘: 每次 record 一次同步 writeFileSync 整表 —— 突发场景(多路径投递/重投续排)造成主线程频繁同步写(写放大)。
- writeFileSync 非原子: 进程崩溃/断电可能中断写中途 → JSON 损坏 → 下次启动诚实从空开始 = 台账全失(诚实兜底可见, 数据丢失真实)。
- openclaw 入站队列/死信以 SQLite 事务(WAL)承载崩溃安全(inc-330 取证在案: getNodeSqliteKysely/executeSqliteQuerySync) —— JSON 面的等价纪律需自行实现。

## 二 活体取证

- 复用 inc-330 归档 .tmp-build-logs/inc330-openclaw-ingress-kernel.ts: 入站队列条目经 SQLite 事务写入 —— 崩溃安全语义锚点。
- 复用 inc-331 实现事实: AttachDeliveryLedger.persist 同步 writeFileSync 整表; loadFromDisk 损坏文件诚实从空兜底已存在 —— 本轮改造对象与兜底面。
- 如实声明: 复用既有取证与实现事实, 未新增 GitHub 抓取。

## 三 行业交叉参照

- write-file-atomic / conf(electron-store 生态)纪律: 临时文件写入 + rename 替换(部分实现加 fsync 求断电持久) —— 本轮临时文件 + renameSync 为该纪律末步的零依赖等价实现。
- openclaw SQLite 事务合并 ↔ 本轮短窗合并 + 退出即时写: 存储形态不同(JSON vs SQLite), 写放大治理语义对齐。
- VS Code storage 系防抖 flush + 备份文件 ↔ 本轮 flushPersist 即时面 + 临时残留清扫: 备份文件面未引入(有界环 100 条表小, 原子替换已保证不损坏, 收益低, 如实声明)。

## 四 设计与实现

1. record → schedulePersist: 200ms 防抖窗(ATTACH_LEDGER_PERSIST_DEBOUNCE_MS 导出), 窗内多次入账合并一次落盘; 定时器 unref 不阻止进程退出(仓库 timer.unref?.() 纪律先例)。
2. writeNow: 临时文件(台账文件名 + .tmp-pid-seq 唯一名) writeFileSync → renameSync 原子替换(POSIX rename / Windows MoveFileEx REPLACE_EXISTING 语义); 失败非致命 + 尽力清理临时残留 + warn。
3. clear 保持同步即时落盘(人工复位/测试隔离语义不变); flushPersist 公开面取消待决调度后立即写。
4. 退出路径: shutdownChannels 末位 AttachDeliveryLedger.flushIfActive()(不强制构建实例) —— 消除防抖窗内数据丢失面。
5. 启动 loadFromDisk 先清扫本台账前缀 .tmp- 残留(崩溃/中断遗留, 诚实清理不假装已消费)。
6. 观测面: getPersistWriteCount() 落盘成功计数(失败尝试不计) —— 防抖合并效果直接可验; 测试不依赖 fs spy(vitest 无法 spy 密封 node:fs 命名空间, 实测确认)。

## 五 偏离与如实声明

- 未做 fsync: 进程崩溃安全(rename 原子性), 断电可能丢最后写窗内容 —— 台账为可见面非账务面, 取舍合理; fsync 选项挂账 backlog。
- 防抖引入 ≤200ms 落盘延迟: 退出路径 flush 消除主丢失面; 进程 kill -9 极端路径仍存窗内丢失(如实声明)。
- 临时残留清扫仅匹配本台账前缀(attach-delivery-ledger.json.tmp-*), 不误删他文件 —— other-store.tmp-1 保留有测试覆盖。
- writeCount 为实例构建以来累计(reload 后重新计数), 观测面语义非账务面语义。

## 六 测试

- tests/unit/attach-delivery-ledger.test.ts +4 例: 防抖窗内多次入账合并一次落盘(落盘计数 +1) / flush 即时落盘并取消待决调度 / rename 失败非致命且不留临时残留内存面真实保留 / 启动清扫临时残留(仅清本前缀)。
- 既有 inc-331 两例适配防抖语义(flushPersist 后重载, 标题如实改防抖落盘); clear 同步清盘例零改动。
- 定向 49 例全绿(台账 26 + auto-retry 23)。
- 三道门禁: eslint 改动 3 文件 0 错 0 警, vue-tsc 0 错, tsc(node) 0 错。
- 全量 Vitest tests/unit: 7453 passed, 0 failed, 16 skipped, 497 文件, 时长 480.30

## 七 Backlog 增量

- fsync 可选面; EventBus 历史面 UI; 语音转 opus(ffmpeg); 视频封面与 msg_type media; 时长探测; mediaUrl 远程加载; 理解卸载体系; 音频转写; 视频抽帧; 视觉张数尺寸配置化; 读取超时守卫; isMentionForwardRequest 转发治理; extractMentionTargets 出站 at 渲染; TG/DC 提及归一对称盘点; 多账号身份键路由; fetchMessage 作者核对; listPinnedMessages limit 契约扩展; 企微 QQ 事件面取证; 永久模式表通道口径扩展; 断点续投声明扩展; 置顶事件面板自动刷新; PinnedItem 第二时刻源; 媒体逐行增量推送通道; 大媒体流式预览。
