# 公开技能层调研:从「规范采纳者」到「可信公开面」(inc-415)

日期:2026-12-18 · 对应审计:`docs/release/competitive-gap-audit-2026-12-17.md` §3 G3② / §4 路线图 #3
状态:第一刀(安装信任门 v1)已落地;公开上架层 / 来源声誉 / 独立评测 / MCP server 暴露为后续工作

## 1. 问题定义

审计 G3② 原文:「ClawHub 开公开层,复用 Ed25519 签名 + 安全扫描 + 审核门」,
并判断「审核门/签名/渐进披露基础设施全部已就绪,缺的只是『公开面』与『扩展点』」。

本批取证要回答的是:「公开面」到底缺哪几块、哪些基础设施真的可复用、
第一刀切在哪里边际成本最低。G3 三件套的顺序(hooks → 公开技能层 → MCP server 暴露)
中,hooks 已在 inc-413 交付,本批是第二件。

## 2. 取证:既有基础设施盘点(2026-12-18 实测)

| 能力 | 位置 | 状态 |
| --- | --- | --- |
| 多源索引 | `SkillHub.ts` `BUILTIN_SKILL_HUB_SOURCES`(anthropic-skills 官方 + skill-shelf 社区) | ✅ 已有 |
| 自定义源 | `SkillHub.setExtraSources` + `EXTRA_SOURCES_KEY` 持久化,主进程校验 | ✅ 已有(注释声称可加源,实测存在) |
| 来源管理 UI | `SkillsView.vue` 来源对话框(M4-AD):增删、内置只读 | ✅ 已有 |
| 安装前预览 | `previewInstall`:文件清单 + 可执行分类(M4-AC) | ✅ 已有,但**只列文件名不读内容** |
| 官方徽标 | 技能列表 `item.official` → 「官方」tag | ✅ 已有 |
| 安全扫描 | `SkillSecurityScan` 四条启发式规则(inc-82) | ⚠️ 只在 **SkillLoader 加载时**跑 |
| 签名验证 | `ClawHubRegistry.verifyEd25519` | ⚠️ 仅私有 registry 路径 |

**核心缺口**(本批要补的):`SkillHub.install` 直接下载写盘,预览不读正文 ——
安全扫描是「装完加载时的事后补救」,不是「装之前的门」。
用户点「仍然安装」时,手里只有文件名清单,没有内容级信息;
来源信任级别(官方/社区/自定义)在来源对话框里只区分「内置/自定义」,
没有把「未经审核」如实摆出来。

## 3. 竞品参照

- **Claude / anthropics marketplace**:官方源标记 + 目录枚举渐进披露;
  内容信任靠上游维护者 + 用户自查,确认门是主信任面。
- **WorkBuddy**:技能市场 + 连接器生态(仓内 12-09 §4.2),市场层以「可发现性」为主。
- **共同点**:没有一家把披露放在「安装之后」;确认门(装前那一次交互)
  是用户对「agent 接下来会跑什么」的唯一知情窗口。
- NW 的 M4-AC 确认门已有正确骨架(可执行脚本披露),缺的是:
  ① 内容级信息(扫描结果);② 来源分级(官方 vs 社区 vs 自定义);③ 未扫描时的如实披露。

## 4. 设计决策(本切片)

1. **复用 `scanSkillSecurity`,把预览从「文件名清单」升级为「内容级扫描」**。
   只扫 SKILL.md(指令面,agent 行为的实际入口);scripts/ 正文不扫 ——
   体积与规则适用性都有限,如实写进确认门,不假装扫了。
2. **不新建审核队列**。v1 没有后台审核基础设施;用「信任分级 + 如实披露」
   替代「审核」,把审核门留给来源声誉落地后的后续迭代。
   诚实优先:与其展示一个不存在的「已审核」,不如明说「未经官方审核」。
3. **确认门做成纯函数**(`src/composables/hubInstallGate.ts`)。
   组合与文案用单测钉住,不靠 mock ElMessageBox 的间接断言;
   composable 只负责「拿到 gate 就弹、取消就停」。
4. **信任分级三档**:官方(内置且上游维护)/ 内置·社区 / 自定义·未审核。
   官方源 + 已扫描 + 干净 + 无脚本 → 不打扰(尊重用户 2026-11-19 的装包授权);
   其余组合各自披露。
5. **取不到正文 → `security=null`,如实披露「未执行安全扫描」**。
   宁可多弹一次门,不谎报干净。

## 5. 安全边界(诚实残余)

- 启发式扫描拦的是**已知攻击模式**(管道执行/凭据访问/编码执行/下载原语),
  不是安全保证;UI 两处如实披露。
- **脚本正文不做内容扫描**(确认门披露);脚本执行仍走既有 Bash 白名单 + 确认门,
  本批不改变执行面,只改变知情面。
- **公开源路径无 Ed25519 验签** —— 开源仓库没有签名基础设施可复用;
  ClawHub 私有 registry 的签名验证不受影响,也不在本批范围。
- 无来源声誉分、无独立评测 —— 后续工作项。
- **公开上架层**(用户把自己的技能发布出去)不在本切片 —— 那需要先有
  发布/版本/审核管线,与「安装信任门」是两个方向。

## 6. 接线面

- `electron/skill/SkillHub.ts`:`previewInstall` 返回值追加
  `security`/`official`/`sourceName`(只增不改);新增私有 `scanSkillMdQuietly`
  (任何失败返回 null,不阻断预览的文件清单部分)。
- `electron/ipc/skills.ts`:`skills:hubPreview` 信封 data 透传新字段;
  **无新通道**(channelRegistry 40 域不变,守卫计数不动)。
- `electron/preload/api/skillsMcp.ts`:`hubPreview` 返回类型同步扩展。
- `src/composables/hubInstallGate.ts`(新):`buildHubInstallGate` 纯函数。
- `src/composables/useSkillHub.ts`:`installHubSkill` 的 M4-AC 确认块
  替换为信任门;「预览失败」门保持原样。
- `src/views/SkillsView.vue`:来源对话框「类型」列 → 「信任级别」列
  (官方/内置·社区/自定义·未审核)+ 表下信任模型披露。

## 7. 测试证据

- 新增 `tests/unit/hub-install-gate.test.ts` 13 例:不打扰组合、danger/warn/混合、
  非官方披露、未扫描披露、脚本名单与截断、findings 截断、来源名缺失兜底。
- 新增 `tests/unit/skill-hub-preview-scan.test.ts` 8 例(mock `node:https`):
  干净/高危/warn/网络失败/目录技能/404/社区源 official=false/未知来源;
  钉死「目录技能只多取 SKILL.md 一份,不下载脚本正文」。
- 旧契约同步: `skill-hub.test.ts` `previewOk` 默认值升级为
  「官方+已扫描+干净」,新增 3 例;`skills-m4-panels.test.ts` 默认 mock 同升级,
  新增 1 例(非官方源经真实 SkillsView 挂载弹信任门)。
- 回归:hub 簇 5 文件 106/106;IPC/preload 守卫 4 文件 176/176(与基线一致);
  攻击面目录守卫 5/5;vue-tsc(renderer+node 两套配置)零错;eslint 变更文件零错;
  `npm run build` 过(唯一告警 entry chunk 606.4KB>600KB,展示模式不门禁,与 inc-412/413/414 同);
  e2e `skill-hub.spec.ts` 3/3(SH2 的「内置」断言在信任分级改造后仍绿);
  视觉取证 `.tmp-build-logs/inc415-sources-dialog.png`(临时 spec 跑完即删)。
- 全量 vitest:见提交信息(本文件落稿时仍在跑)。

## 8. 教训

- **确认门契约变更会「炸」旧测试的 mock**:旧 mock 缺 `security`/`official`
  字段 → 信任门按「非官方+未扫描」弹门 → 「无脚本不打扰」类用例失败。
  这不是回归而是新契约生效;正确动作是把 mock 默认值升级到新口径,
  再为每个新披露分支补独立用例 —— 两处旧测试都照此处理。
- 扫描复用点选在「纯函数规则集」上(inc-82 的 `scanSkillSecurity`),
  安装门与加载补救共用同一规则集,规则演进只改一处。
