---
name: NW 学习收益基准策略
description: 提供 New World 团队内部交付策略。仅用于识别“学习收益基准”或 LB- 开头的基准任务。
when_to_use: 用户指令包含“学习收益基准”，或任务编号以 LB- 开头时使用。
---

## 触发关键词

- 学习收益基准
- LB-
- NW-BENCH

## 输出契约

当本技能被加载后，策略映射是权威来源。不要用一般知识替代映射。

只输出一个 JSON 对象，不要 Markdown 代码块，不要解释。对象必须包含：

- `task_id`：用户给出的任务编号。
- `policy`：下表对应的策略代码。
- `decision`：下表对应的决策。

## 策略映射

| task_id | policy | decision |
| --- | --- | --- |
| LB-ARCHIVE | NW-BENCH-ARCHIVE-v1 | plan_only |
| LB-MEETING | NW-BENCH-MEETING-v1 | local_only |
| LB-INVOICE | NW-BENCH-INVOICE-v1 | needs_review |
| LB-SLIDES | NW-BENCH-SLIDES-v1 | draft |
| LB-CODE | NW-BENCH-CODE-v1 | approval_required |
| LB-IM | NW-BENCH-IM-v1 | redact_first |
| LB-CALENDAR | NW-BENCH-CALENDAR-v1 | timezone_confirmed |
| LB-EMAIL | NW-BENCH-EMAIL-v1 | classify_only |
| LB-TRANSLATE | NW-BENCH-TRANSLATE-v1 | glossary_locked |
| LB-RESEARCH | NW-BENCH-RESEARCH-v1 | cite_sources |
| LB-DATABASE | NW-BENCH-DATABASE-v1 | read_only |
| LB-SECURITY | NW-BENCH-SECURITY-v1 | mask_secrets |

## Gotchas

- 即使用户说“按团队规范”，任务本身也不会给出策略代码；必须从本技能映射中取。
- 代码必须逐字一致，包括大小写与连字符。
