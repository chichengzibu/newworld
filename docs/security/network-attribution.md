# 网络请求归因

## 一句话

开启后，审计日志里能回答「**这条请求是哪个命令发起的、连了哪个域名**」。
默认关闭。

## 它不是什么（先说清楚，避免误解）

**它不是网络管控，也不是隔离。**

| 能做到 | 做不到 |
|---|---|
| 记录走代理的请求 + 发起命令 | 阻止未授权的网络访问 |
| 事后审计「Agent 访问了什么」 | 覆盖全部流量（可被绕过） |
| 肉眼可见「有工具没走我们的 env」 | 解密 HTTPS 内容 |

### 为什么做不到"强制"

Codex 能做到「所有流量必须走代理」，是因为它在内核层起了 **network namespace**，
整个沙箱只有一个出口。

**我们只有应用层能力，没有 netns。** 只能靠环境变量 `HTTP_PROXY` / `HTTPS_PROXY`
去"诱导"工具走代理，而环境变量不是强制：

```bash
curl --noproxy '*' https://...    # 直接绕过
# raw socket 直连                  # 不读 env
# Go/Rust 自带 HTTP 栈             # 未必读 env
```

这是应用层能力的天花板，不是实现缺陷。

## 为什么仍然值得做

`curl`、`git`、`npm`、`pip`、`wget` 这些**最常被 Agent 调用的工具都读 `HTTP_PROXY`**。
覆盖率足够高，而成本接近零。

它解决的核心问题是：**出了事能不能查到"谁访问了什么"**。

## 实现方式

```
命令进程  --HTTP(S)_PROXY-->  本地代理(127.0.0.1:随机端口)  -->  真实目标
                                    |
                              写入 openclaw.audit.jsonl
                              (kind: 'network')
```

### 归因怎么对上命令

每个命令 spawn 前，`ProcessSandbox` 调 `NetworkAttribution.beginOp(opId, baseCmd)`：

1. 生成一个 token，存进 `tokenIndex`
2. 把 token 塞进代理 URL 的 userinfo：`http://<token>:@127.0.0.1:port`
3. 代理收到请求时从 `Proxy-Authorization` 解出 token → 反查 opId

这个 `opId` 与审计流里 `start` / `finish` 行**同键**，所以能直接关联。

### HTTPS 只记录 host:port，不解密

做 TLS 中间人需要本地签证书 + 让客户端信任，会引入证书管理、首次信任弹窗、
以及「我们能看到用户 HTTPS 明文」这类高风险面。

归因只需要回答「哪个命令连了哪个域名」，`host:port` 已经够了。

## 失败策略：fail-open（与安全模块相反）

| 模块 | 失败时 | 理由 |
|---|---|---|
| 审批 / 审计 | **fail-closed**（拒绝执行） | 它们是安全边界 |
| 网络归因 | **fail-open**（照常执行） | 它只是额外观测 |

代理起不来 → 不注入 env，命令照常跑，只记一条 warn。
**观测功能的失败成本必须接近零**，不能因为它挂了就让用户命令跑不了。

## 开关

```
IPC: sandbox:get-network-attribution / sandbox:set-network-attribution
配置键: nova.networkAttribution.enabled（默认 false）
生效时机: 重启后（代理在 boot 阶段起）
```

**默认关闭的原因**：注入代理本身是新的故障点。未启用时 `beginOp` 返回 `{}`，
env 完全不变化 —— 行为与加这个功能之前一致。

## 已知限制

1. **单命令记录上限 200 条**（防重试狂刷日志）
2. **未归因请求记为 `unattributed`** —— 这本身是有用信号，说明某个工具没走 env
3. **NO_PROXY 被清空** —— 否则 localhost 请求会被放行看不到
4. **不改 IA 层**：命令仍可绕过，这不是安全边界

## 与 Codex 的差距（如实记录）

| 能力 | Codex | 我们 |
|---|---|---|
| 强制所有流量走代理 | ✅ netns | ❌ 应用层做不到 |
| 请求归因到命令 | ✅ magic frame 握手 | ✅ token 反查 |
| HTTPS 内容 | ❌ 不解密 | ❌ 不解密 |
| 网络 namespace 隔离 | ✅ | ❌ |

**归因这一项我们追平了，隔离那一项差距仍然存在。**
