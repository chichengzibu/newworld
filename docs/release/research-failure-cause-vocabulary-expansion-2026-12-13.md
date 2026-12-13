# 调研: 失败原因分类词表扩充(inc-269)

日期: 2026-12-13. 主题: FailureCauseClassifier 词表扩充 —— openclaw FAILOVER_REASONS 冻结枚举 + 上游 classify-core.ts 谓词规则表对齐.

## 一、问题与动机

- inc-265 起失败原因分类器为 7 类(auth / rate-limit / cooldown / overloaded / timeout / network / model-config), 可映射面窄于 openclaw 冻结枚举.
- 常见 provider 失败 —— 欠费(402) / TLS 证书错误 / 请求格式错误(400) / 上游 5xx / 上下文超长 —— 均落 unknown → text 级指纹回落, 无法享受「同类失败共享签名」治理收益.
- openclaw 上游 classify-core.ts 为谓词 → 原因规则表: 408/499 与 500..599 带归 server_error, 402 文本归 billing, TLS 经独立判定归 tls_certificate, context_overflow 特化 —— 本轮对齐可映射面.

## 二、活体取证(本轮 api.github.com / raw main / rfc-editor 实取)

1. packages/gateway-protocol/src/failover-reasons.ts(345B, 归档 .tmp-build-logs/inc269-openclaw-failover-reasons.ts, 与 inc265 归档逐字节一致):
   - FAILOVER_REASONS 冻结枚举 17 项: auth / auth_permanent / format / rate_limit / overloaded / billing / server_error / route_unavailable / timeout / tls_certificate / context_overflow / model_not_found / session_expired / empty_response / no_error_details / unclassified / unknown.
2. openclaw 上游 agents/failover classify-core.ts(19157B, 归档 inc269-openclaw-classify-core.ts):
   - 谓词 → 原因规则表; status 为 408 / 499 或 500..599 带归 server_error;
   - 402 文本归 billing, billing-vs-rate_limit HTTP 策略(前导 429 包装时 billing 优先);
   - TLS 经 inspectTlsCertificateError 独立判定 → tls_certificate; context_overflow 为特化种类.
3. openclaw 上游 agents/failover signal.ts(2229B, 归档 inc269-openclaw-failover-signal.ts, 与 inc265 归档逐字节一致):
   - FailoverSignal = { status?, retryAfterMs?, code?, errorType?, message?, provider?, details? } —— 结构化分类信号(偏离声明见五).
4. openclaw 上游 gateway/openai-compat-errors.ts(6140B, 归档 inc269-openai-compat-errors.ts):
   - OpenAI 兼容错误归一化(server_error/upstream_error 解析) —— 5xx 带语义与 RFC 一致.
5. RFC 9110(rfc-editor.org/rfc/rfc9110.txt, 502906B 实取):
   - 15.5.2 402 Payment Required(保留码, 语义为 provider 计费) / 15.5.3 429 / 15.6 5xx —— 业界标准语义交叉参照.

## 三、行业交叉参照

- HTTP 语义: 402 计费 / 429 限流 / 5xx 服务端失败为 RFC 9110 标准语义; 本轮词表扩充使分类面与标准语义一致.
- openclaw classify-core.ts 谓词规则表与本项目有序 CAUSE_RULES 同型(有序首命中), 差异仅在输入(结构化信号 vs 错误文本).
- 消费者审计(本轮全仓扫描): FailureCauseClassifier 消费者仅 FailureNoticeGuard(failureNoticeSignature) + 本文件单测; FailureCauseCategory 无穷举 switch → 类别增量为安全 additive 扩展, 零下游适配面.

## 四、设计与实现

- 新增 5 类: billing / tls-certificate / format / server-error / context-overflow, 可映射面共 12 类 + unknown.
- 新顺序: billing > auth > rate-limit > cooldown > overloaded > server-error > tls-certificate > format > context-overflow > timeout > network > model-config.
  - billing 居首: 402/quota 语义先于一切 auth/rate-limit 歧义(OpenAI 以 429 insufficient_quota 表达计费, openclaw billing-vs-rate_limit 策略同向);
  - server-error 先于 timeout: gateway timeout 属 504 服务端失败而非本地超时;
  - format / context-overflow 位于 server-error 之后: 400 类请求侧语义与上下文特化各归其位.
- 数字子串防御: 新词表数字关键词采 http 402 / status 500 / 500 error 等限定形态, 规避 5000ms 类子串误配; insufficient_quota(OpenAI code 形态)与 insufficient balance(余额语义)分立.
- 中英双语词表: billing(欠费/余额不足/额度不足/额度用尽/账户余额), tls-certificate(证书), format(格式错误/请求格式/参数错误), server-error(服务器内部错误/网关错误), context-overflow(上下文超长/上下文溢出/超出上下文/上下文超限).
- 签名自动继承: cause:<新类别> 跨文案稳定 —— guard 侧零改动即享治理收益.
- 零新增 IPC 通道, 零新增事件面, BUILTIN_TOOLS 仍 42.

## 五、偏离与如实声明

- openclaw 以结构化 FailoverSignal{status, code, errorType} 分类; 本项目失败仅存错误文本, 有序关键词启发式为 text-only 输入下唯一可行面(inc-265 偏离声明延续).
- 不可映射枚举声明: auth_permanent / session_expired(文本启发式无法可靠区分瞬时与永久, session expired 留 auth); route_unavailable(语义模糊, 无独立文本模式); empty_response / no_error_details / unclassified(无详情标记类, 非文本可匹配).
- openclaw TLS 经 inspectTlsCertificateError 结构化判定; 本项目仅文本匹配(certificate/tls/ssl/self signed 等) —— 误报面大于上游, 如实声明.
- cooldown / network 为本项目自有类别(ChannelSendGuard 内部拒绝 / 连接族), openclaw 冻结枚举无直接对应(inc-265 已声明).

## 六、测试

- failure-cause-classifier 13 → 19 例: 新增 5 类别测试(billing/tls-certificate/format/server-error/context-overflow, 各含中英文案) + 1 新类别签名测试(cause:<新类别> 跨文案稳定).
- 顺序优先级测试 4 → 10 断言(新增: insufficient_quota 429 → billing / http 500 internal server error → server-error / self signed certificate → tls-certificate / context window exceeded → context-overflow / 504 gateway timeout → server-error / bad request invalid json → format).
- 钉住回归: FCC-1 原 9 例 + FCC-2 原 4 例全部原样; 定向 guard 38 + store 18 + IFN 15 + classifier 19 = 90 passed 绿.
- 过程修复如实记录: 分类器全量重写时 overloaded 词「服务器繁忙」误写为「服务器忙」(忙字位置错), 定向测试即暴露, 修正后复验绿; 其余新词表经码点级审计与期望表零偏差.

## 七、全量

- 全量: 6807 passed / 0 failed / 36 skipped(6843 例; 512 文件: 510 passed + 2 既有环境门控 skip, 516.74s; 较 inc-268 基线 6801/0/36 位移恰为 +6 例净增 —— failure-cause-classifier 6, 零回归; 文件数 512 不变)。
