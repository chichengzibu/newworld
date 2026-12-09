# stub 清点结果（2026-12-01；2026-12-05 追加审计）

## 为什么要清点

`electron/` 下有 **154 处** stub / 占位标记。数量本身不是问题 —— 未完成的功能标成
stub 是诚实做法。真正的问题是**哪一类会误导用户**：

- **显式失败**（`ok:false` / `stub:true` + 原因）→ 安全，用户能分辨
- **静默假装成功**（`ok:true` + 伪造数据）→ 危险，用户无从分辨

本次只修第二类。

## 已修复（2 处真实问题）

### 1. CalendarConnector —— 返回编造的日程（严重）

**修复前**：所有 verb 都 `ok: true` + 硬编码数据

```ts
case 'list_today':
  return { ok: true, data: [
    { title: '今日会议', start: '10:00', end: '11:00' },
    { title: '午休', start: '12:00', end: '13:00' },
    { title: '项目复盘', start: '15:00', end: '16:00' },
  ]}
```

**为什么严重**：`D3RemoteCommand` 会调它。用户问"今天有什么安排"，会得到三条
**不存在的日程**，界面没有任何提示。`ok:true` 还会让上层模型把它当真实结果继续推理。

**修复后**：`ok: false` + "日历未接入，请在设置中配置日历服务后重试"
**测试**：`tests/unit/calendar-connector.test.ts` 7 条，含"代码里不得再出现假日程"的回归护栏

### 2. D1ScreenshotQA —— 视觉链路与快捷键入口（已收口）

**修复前**：只解析图片格式和大小，然后把用户问题原样回显，附一句"视觉理解留 hook"。
用户以为得到了理解，实际什么都没看。

而 `ScreenVision.understandFrame` **早在 v4.14 就接了真实视觉模型**（`visionComplete`）。
这是典型的"两套通道没有对接"。

**修复后**：真实调用 `ScreenVision`；视觉不可用时**如实说明原因**，绝不编造画面。全局快捷键进一步改为把完整截图送入聊天输入区，用户补充问题后走 `chat:screenshot:ask`，结果写入正常会话；不再发送截断预览，也不把截图原图持久化进历史。
**测试**：`tests/unit/D1ScreenshotQA.test.ts` 覆盖真实理解、不可用失败关闭、完整截图 IPC 载荷和截屏失败；`tests/unit/ChatManager.test.ts` 覆盖截图问答会话落盘、原图不落盘和非法 data URL 拒绝；`tests/e2e/screenshot-qna.spec.ts` 从设置页触发快捷键事件，验证完整截图进入聊天、真实问答 IPC、失败提示和失败时不生成附件，定向 2/2 passed。

## 已确认安全（抽样核查，无需改动）

| 文件 | 处理方式 | 判定 |
|---|---|---|
| `FileTransferManager` | 返回 `stub: true`，注释明确"任何 UI / agent 都不能把它当成功" | 安全 |
| `ComputerUseHandler` / `computer_use` | 视觉不可用时返回 `ok:false`；真实桌面执行必须逐动作审批。审批前绑定前台窗口句柄、PID、标题哈希和冻结计划，helper 执行前复核目标，窗口变化时不发送并返回可识别错误；输入文本不落审计。当前只支持 Windows x64、单显示器、前台窗口单步动作 | 安全，能力受限 |
| `WebContainerRunner` | `ok:false` / `stub:true`，spawn 不再返回伪造 `exitCode:0`；D2 不生成假预览 | 安全 |
| `JupyterRunner` | fallback 时 `stub: true`，真接时 `stub: false` | 安全 |
| `duckduckgo-html` | 仅 `NW_E2E=1` 时启用固定 stub，生产不走 | 安全 |
| `D5RecordingToSkill` | 抽样关键帧真调视觉模型；全部失败即拒绝生成；内容全部拼装后只签名一次，只产出 `draft-only / executable=false` 的 `SKILL.md`，不注册假 handler；invoke/schedule 都要求权限令牌 | 安全 |
| `ChatManager` | stub 消息状态标 `'stub'`，不让用户当正常答复 | 安全 |
| `LlmAgentBrain` | stub 兜底带 `model: 'agent-v0.1-stub'` 标记 | 安全 |

**共同特征**：全部在返回值里带显式标记，且配套日志。这个项目的 stub 纪律本身是好的。

## 未处理（明确延后，不算问题）

| 类别 | 原因 |
|---|---|
| `CalendarConnector` 接真实 API | 需要用户配置 provider，属于新功能而非修 bug |
| IM 大文件上传 | 各平台 API 差异大，且不影响主流程 |
| 其余 connector | 同样未接入，但也没暴露给用户 |

## 2026-12-05 追加修复

- **D5 假技能注册**：此前虽然返回值带 `stub:true`，但生成的技能被注册成可执行 handler，用户会看到一个“能调用”的占位技能。现在只落盘草稿，不注册执行器。
- **SkillRuntime 成功判定**：handler resolve 后还会检查对象中的 `ok:false` / `stub:true`，避免调用方把显式失败包成成功调用。
- **SkillRuntime 调度权限**：`schedule()` 与 `invoke()` 现在执行同一套 `permissionToken` 检查，敏感技能不能绕过直接调用门禁进入调度队列。
- **D2-Prime 假预览**：WebContainer stub 不再返回成功 boot/mount，D2 不再在运行时未就绪时分配端口或宣称有预览 URL。
- **D3 假整体成功**：查询失败和消息发送结果分开记录，任一关键步骤失败都会使整体结果失败。
- **D5 签名与正文一致性**：AutoCreator 不再在最终上下文拼装前提前签名和记版本，D5 在真实观察与上下文全部写入后只签名一次；遗留 `W6 stub` 文案已移除，并增加真实文件落盘回归。
- **D1 失败返回值**：无图、视觉不可用或视觉调用异常不再返回 `ok:true`，调用方可以结构化识别“没有完成理解”。
- **演示 IPC 外层成功**：D1/D2/D3/D5/A5 的 `ok:false` 统一透传为 `success:false`，不再出现“操作失败但 IPC 说成功”。
- **技能 ZIP 资源边界**：压缩大小、条目数、单文件、总解压、路径越界和符号链接在写入前检查；失败会清理临时解包和半成品目录。
- **签名与版本持久化**：签名记录和版本历史跨重启恢复；未来 schema 或写盘失败时拒绝覆盖，避免产生重启后不可验证的“成功签名”。
- **代理重定向**：预览代理逐跳校验回环 origin，不再允许初始地址校验后被自动重定向带出边界。

## 结论

初始抽样中确认了 2 处静默假装成功；2026-12-05 追加审计又关闭了 D5 假注册、SkillRuntime 误判成功、D2 假预览、D3 假整体成功、D1 视觉失败假成功和演示 IPC 外层假成功。

其余 152 处都是规范的显式失败标记。这说明问题不在"stub 太多"，而在
**个别能力接错层**（D1 有视觉通道却没接）或**用假数据填充**（日历）。

后续新增 stub 时请守住一条：**返回值必须带可被程序识别的失败标记**，
而不是靠日志里写一句"这是 stub"。
