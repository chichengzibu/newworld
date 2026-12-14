# 调研报告: finding 确认面 —— acknowledgedCheckIds allowlist(inc-366)

## 一 问题与动机

过滤面家族(inc-359 三轴过滤 + inc-363 category 轴 + inc-364 会话持久化)解决了「视图临时」的问题, 但没有解决「已确认」的问题: 已被用户知悉或接受的 finding(candidates-detected 信息提示、placeholder-unset 用户确认无需处理等)没有「知悉并排除」的语义 —— 只能借 checkId 下拉临时隐藏, 且下拉语义是「只看某项」而非「排除某项」, 面板重开即复现, 确认态也没有管理面。

openclaw health-contract 明示 checkId = "Stable id for skip/only filters and CI allowlists" —— allowlist 是健康检查生态的一等公民(CI 消费层以 checkId 做白名单豁免)。本面在 UI 侧兑现该机制的等价物: acknowledged checkId 集(allowlist)+ 活动面板第四 AND 轴排除 + 持久化管理面。

## 二 取证

- 本地证据(行号为改动前基线):
  - persistedJson.ts L53-72: sanitizeJsonValue 原生支持数组(递归 sanitize); ConfigStore.set L311 直接 sanitizeJsonValue —— 单键即可存原生字符串数组, 无需像 args 那样 JSON.stringify;
  - useAudioCliSettings.ts: cliPanelFindings(inc-363 版三轴 AND 过滤)+ inc-364 持久化块(cliFilterLoaded 门 + nextTick 时序消解 + fail-open)—— 第四轴与持久化纪律循同模式;
  - AudioCliStartupDiagnostic.ts: isAudioCliDiagnosticConfigKey 谓词(inc-364 版: '*' 命中 / 前缀 / filter 子路径排除)—— ack 键需同视图态排除;
  - Settings.vue: 诊断面板模板(过滤行 / finding 行 / 空态)+ onMounted load 链。
- 外部证据(GitHub contents 接口 + 代码搜索, 2026-12-14, 令牌认证):
  - openclaw/openclaw docs/cli/policy/findings.md(sha=59fddda, 18932 bytes, 归档 .tmp-build-logs/openclaw-findings-doc-inc366.md): findings 信封 checkId/severity/message/source/path/ocPath/target/requirement/fixHint 与我方 AudioCliFindingView 同构; Exit codes 节为 CI 消费语义;
  - 该文档内 "allowlist" 均指策略批准列表(policy/mcp-unapproved-server、policy/models-unapproved-provider 等, L26-81)—— 与 UI 侧 finding 确认面属不同概念; UI 侧 ack/suppress 机制未见于契约文档, 属 CI 消费层(代码搜索 repo:openclaw/openclaw allowlist checkId 93 命中, 集中于 src/security/audit*.ts 与 extensions/*/src/security-audit.ts)—— 契约级锚点成立(checkId 稳定身份键 + allowlist 生态位), 机制细节如实按契约级锚点声明;
  - openclaw health-contract(sha=0573032, 归档与 inc-362 一致): L40 checkId stable id 锚点。

## 三 行业交叉参照

- SonarQube issue resolution workflow(Accepted / False Positive / Won't Fix): 本方 acknowledge 可逆(unacknowledge), 汇总行诚实披露计数(已知 N / 当前隐藏 M), 不静默吞除 —— 「已接受但仍可查询」纪律等价。
- ESLint disable directives: per-item 确认 + reportUnusedDisableDirectives 防滥用; 本方以 checkId 为身份键(粒度粗于 per-line disable, 与 openclaw checkId 契约同构), 管理面常显保证已确认项始终可查询可撤销(等价其「可查询」半; 「未用指令清理」半未引入 —— 已确认项不随诊断变化失效, 见五)。
- openclaw CI allowlist: checkId 白名单豁免属 CI 消费层机制; 本方 UI 侧等价 = acknowledged 集 + 面板排除 + 汇总披露。
- inc-364 同纪律: 纯渲染端视图态不触发诊断复核(谓词排除, 防语义误触)。
- 学术侧无直接对应: issue triage / acknowledgment 属工程实践(如实声明)。
## 四 设计与实现

1. 键位: 单键 nova.audio.cli.acknowledgedCheckIds, 值原生字符串数组(sanitizeJsonValue 原生支持, 无需 JSON.stringify)。
2. 谓词精化: 新增 AUDIO_CLI_ACKNOWLEDGED_KEY 导出常量; isAudioCliDiagnosticConfigKey 排除该键(与 filter 子路径同视图态纪律, 变更不触发启动诊断缓存失效与防抖复核)。
3. 第四 AND 轴: cliPanelFindings filter 追加 !acked.includes(f.checkId)(inc-359 纪律: 仅作用活动面板; 历史展开与导出信封不受影响)。
4. 确认状态块: cliAcknowledgedCheckIds(ref)+ cliAcknowledgedExpanded(纯视图态不持久化)+ acknowledgeCliFinding(去重重赋值)/ unacknowledgeCliFinding(filter 重赋值)/ clearCliAcknowledgedFindings + cliAcknowledgedHiddenCount(severity/checkId/category 三轴命中范围内被确认条数, 诚实披露面)。
5. 持久化块: watch deep 写回 + cliAcknowledgedLoaded 门 + nextTick 时序消解(循 inc-364 模式)+ fail-open; load 恢复防御: Array.isArray 守卫(非数组保持默认空集)+ 元素级 typeof string 过滤 + Set 去重。
6. 管理面: 常显(v-if=acknowledgedCheckIds.length>0, 休眠确认 —— 当前诊断无该 finding 时 —— 亦可管理): 汇总行(cliFindingAckSummary count/hidden 具名插值)+ 管理/收起切换(aria-expanded)+ 逐条取消确认 + 全部清除; finding 行逐行确认按钮(fixHint 行后)。
7. i18n 六新键 zh/en 对称(cliFindingAcknowledge / Unacknowledge / Manage / Collapse / ClearAll / AckSummary); 空态口径 cliFindingFilteredEmpty 家族级覆盖 ack 轴, 汇总行精确披露。
8. 无新 IPC 通道(CONFIG_GET/CONFIG_SET 既有, 312 不变); BUILTIN_TOOLS 42 不变; 无新诊断产出点(diagnoseAudioCli 不读 ack)。

## 五 偏离与如实声明

- 契约级锚点: openclaw UI 侧 ack 机制细节未见于契约文档(属 CI 消费层)—— 本面以 checkId 稳定身份键 + allowlist 生态位为契约级锚点, 如实声明。
- 身份键粒度: placeholder-unset / config-value-unused 双变体共享 checkId —— 确认其一即确认同 checkId 全部 findings(allowlist 身份键语义, 文档声明); 不做更细的 per-finding-instance 粒度(与 openclaw checkId 契约同构)。
- 空态口径家族级覆盖: cliFindingFilteredEmpty(「全部问题已被过滤隐藏」)覆盖 ack 轴而不新增文案; ack 汇总行精确披露计数 —— 诚实。
- 休眠确认列表直显 checkId 串不标记(列表是管理面不是诊断面); 确认态不写回诊断历史(inc-355/358 纪律: 历史与导出信封原串)。
- 无「确认过期」机制: acknowledged 项不随诊断变化自动复现(SonarQube Accepted 亦无过期语义); unacknowledge 是撤销路径 —— 声明。
- Settings.vue 无组件级测试: 本仓纪律不为单面破例; composable 层 10 新例覆盖加载/写回/门/第四轴/fail-open 全链路。
- 学术侧无直接对应(issue triage 属工程实践)—— 如实声明。

## 六 测试

- audio-cli-startup-diagnostic.test.ts 谓词断言扩展(acknowledgedCheckIds 键排除, 断言扩展非新例)。
- use-audio-cli-settings.test.ts 新 describe 10 例(加载恢复防御 + 去重 / 无持久化值默认 / 损坏值非数组 + 混合元素 / acknowledge 写回去重 / unacknowledge 与 clear 写回 / 面板第四轴 + hiddenCount 披露 / 确认轴与既有轴 AND 叠加 / load 前不写回门 / load 赋值不触发写回 / 读失败 fail-open)。
- detection 测试无改动(诊断不变 —— ack 渲染端, diagnoseAudioCli 不读 ack)。
- i18n parity 与 i18n-key-audit 自动覆盖六新键对称性与存在性({count}/{hidden} 具名插值无裸双花括号)。
- 定向 5 文件 155 例全绿。
- vue-tsc --noEmit 通过; eslint 改动 7 文件通过。
- 全量 Vitest 8026 passed, 0 failed, 36 skipped, 565 文件, 时长 609.57s。

## 七 Backlog 增量

- finding 确认面兑现(本面, finding CI 白名单面 openclaw CI allowlist 等价的 UI 侧)。本轮不做(backlog 如实挂账): args 空元素检查面(空串/纯空白 argv 元素原样传入 CLI 的点名); docsUrl 字段面; severity 启动行为面(需产品决策); 启动诊断时间戳显示面; 过滤面历史应用评估; 导出信封 version 字段面(联动导入面); 诊断历史导入面; 导出路径记忆面; 安全模式请求取消面; RecoveryBanner i18n 化面(其他英文硬编码文案簇的中文 化迁移); 变更基座批次化面; config.json 文件监视面; 防抖窗口内拉取语义面; 派生态刷新通用接线面。