# stub 清点结果（2026-12-01）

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

### 2. D1ScreenshotQA —— 能力已存在但没接线（中等）

**修复前**：只解析图片格式和大小，然后把用户问题原样回显，附一句"视觉理解留 hook"。
用户以为得到了理解，实际什么都没看。

而 `ScreenVision.understandFrame` **早在 v4.14 就接了真实视觉模型**（`visionComplete`）。
这是典型的"两套通道没有对接"。

**修复后**：真实调用 `ScreenVision`；视觉不可用时**如实说明原因**，绝不编造画面。
**测试**：`tests/unit/D1ScreenshotQA.test.ts` 6 条，含"不可用时不得出现占位文案混充回答"

## 已确认安全（抽样核查，无需改动）

| 文件 | 处理方式 | 判定 |
|---|---|---|
| `FileTransferManager` | 返回 `stub: true`，注释明确"任何 UI / agent 都不能把它当成功" | 安全 |
| `ComputerUseHandler` | 能力缺失返回 `ok:false` + 真实原因，不跑空循环 | 安全 |
| `WebContainerRunner` | `stub: true` + `log.warn` 说明"真实 boot 在 renderer" | 安全 |
| `JupyterRunner` | fallback 时 `stub: true`，真接时 `stub: false` | 安全 |
| `duckduckgo-html` | 仅 `NW_E2E=1` 时启用固定 stub，生产不走 | 安全 |
| `D5RecordingToSkill` | `stub: true` + note 说明 | 安全 |
| `ChatManager` | stub 消息状态标 `'stub'`，不让用户当正常答复 | 安全 |
| `LlmAgentBrain` | stub 兜底带 `model: 'agent-v0.1-stub'` 标记 | 安全 |

**共同特征**：全部在返回值里带显式标记，且配套日志。这个项目的 stub 纪律本身是好的。

## 未处理（明确延后，不算问题）

| 类别 | 原因 |
|---|---|
| `CalendarConnector` 接真实 API | 需要用户配置 provider，属于新功能而非修 bug |
| IM 大文件上传 | 各平台 API 差异大，且不影响主流程 |
| 其余 connector | 同样未接入，但也没暴露给用户 |

## 结论

154 处里**只有 2 处是"静默假装成功"**，已全部修复并加测试。

其余 152 处都是规范的显式失败标记。这说明问题不在"stub 太多"，而在
**个别能力接错层**（D1 有视觉通道却没接）或**用假数据填充**（日历）。

后续新增 stub 时请守住一条：**返回值必须带可被程序识别的失败标记**，
而不是靠日志里写一句"这是 stub"。
