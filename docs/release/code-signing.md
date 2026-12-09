# 代码签名接入说明

## 现状

Windows 安装包**未签名**。用户首次运行会看到 SmartScreen「未知发布者」提示。

缓解措施：Release 附件里有 `SHA256SUMS.txt`，用户可自行核对文件完整性。  
这是无签名分发的最低诚信要求，但不是长期方案 —— 大多数普通用户看到红色警告就关掉了。

> **当前产品决策**：签名暂缓，先把内部 alpha、真实任务成功率、稳定性和社区反馈做起来。
> 待 GitHub star 与发布需求达到设定门槛后，再按本文清单恢复签名接入。

## 为什么 GitHub 不能直接给我们签名

**GitHub 本身不提供 Windows 代码签名服务。** 它只提供构建环境和 secret 存储。

真正能签名的路径有四条，2026 年 12 月的实际情况：

| 方案                      | 价格                          | 硬门槛                       | 证书上显示谁                        |
| ----------------------- | --------------------------- | ------------------------- | ----------------------------- |
| SignPath Foundation     | 免费                          | 见下方清单                     | **SignPath Foundation**（不是我们） |
| Certum 开源证书             | €329/年（GitHub ≥1k star 可免费） | 中国区可申请                    | 我们自己                          |
| Azure Artifact Signing  | $9.99/月                     | **个人仅限美国/加拿大**；组织限美/加/欧/英 | 我们自己                          |
| Microsoft Store（MSIX 包） | 免费                          | 必须用 MSIX 打包并过商店认证         | Microsoft                     |

**对我们的判断：**

- **Azure 不可用** —— 中国区个人申请不在支持范围内
- **Store 不适用** —— 我们是 NSIS exe，不是 MSIX；改成 MSIX 要重新处理安装目录只读、路径长度等问题，代价远大于收益
- **Certum 是长期最优** —— 证书显示我们自己的名字，1k star 可免费。但现在 star 数不够
- **SignPath 是当下唯一可行的免费路径** —— 但发布者显示为 SignPath Foundation

## SignPath Foundation 申请材料清单

按顺序准备，缺一项会被退回补材料（不算拒绝，但会拖 1-2 周）：

- [x] **仓库公开** —— 私有仓库不能走这套
- [ ] **OSI 认可的开源协议** —— MIT / Apache-2.0 / GPL 均可；不能有「商业版才有」的闭源组件
- [x] **至少一个已发布的 Release** —— 这一条现在满足了（4.5.0-alpha）
- [x] **构建必须由 CI 完成** —— 不能是本地打包再上传。我们已经是 GitHub Actions 构建 ✅
- [ ] **一个用户可打开的下载页** —— 且页面上必须写明「本项目使用 SignPath Foundation 进行代码签名」
- [ ] **隐私政策**（如果软件会把数据发到开发者服务器 —— 我们不上传，但建议仍写一份说明）
- [ ] **GitHub 与 SignPath 账号都开启 MFA** —— 硬性要求，团队所有成员
- [ ] **申请邮箱用真实可收信的地址** —— 不要用 GitHub 的 noreply 邮箱

申请表地址：`https://signpath.org/apply.html`

填表要点：

- 维护者类型选 **Individual**
- 构建系统选 **GitHub Actions**
- 项目介绍用英文写清「软件做什么、安装包从哪来」
- **不要编下载量**，没有媒体报道就照实写

## 通过之后要配的 secret

申请通过后，SignPath 后台会给你这些值，填到 GitHub repo 的 Settings → Secrets and variables → Actions：

| 类型       | 名称                      | 说明                             |
| -------- | ----------------------- | ------------------------------ |
| Secret   | `SIGNPATH_API_TOKEN`    | API 令牌，等同签名权限，**绝不能写进仓库**      |
| Secret   | `SIGNPATH_ORG_ID`       | 组织 ID                          |
| Secret   | `SIGNPATH_PROJECT_SLUG` | 项目 slug                        |
| Variable | `SIGNPATH_POLICY_SLUG`  | 签名策略，默认 `release-signing`，不配也行 |

还需要在 SignPath 后台创建一个 **artifact configuration**，slug 为 `windows-installer`，  
用于告诉它签哪个文件（我们的 workflow 里写死了这个 slug，要一致）。

## CI 已经接好了

`.github/workflows/release.yml` 里已经加了两步：

1. **Sign Windows installer (SignPath Foundation)** —— 提交签名请求
2. **Replace with signed installer (windows)** —— 用签名版覆盖未签名版

**关键设计**：第一步有 `if: env.SIGNPATH_API_TOKEN != ''` 条件。

意思是：**在 secret 没配之前，这一步自动跳过，构建行为与现在完全一致。**  
不会因为签名没就绪就把整个发布卡住。

配好 secret 之后，下一次打 tag 就会自动签名。

## 一个必须说清的事实

**签名不等于立刻没有 SmartScreen 警告。**

SmartScreen 看两件事：文件是否签名、**签名者有没有信誉**。

新证书的信誉是零，一样会警告。要靠持续用同一个身份签名、积累用户量，警告才逐渐消失。

所以：

- 签名解决的是「可验证来源」，不是「立刻消警告」
- **最忌讳中途换签名身份** —— 换了信誉重新开始
- Certum 证书有效期约 459 天（2026 年新规），续期时要问清能否保持同一 subject

## 当前建议

1. **当前阶段**：保持未签名 + SHA256 校验（已做），不把签名申请作为内部迭代阻塞项
2. **触发条件**：GitHub star 和社区分发规模达到门槛，或外部用户明确要求可验证发布者时，恢复证书评估
3. **中期**：若达到开源证书条件，优先选发布者为我们自己的方案，避免中途更换签名身份
4. **不推荐**：为消警告去买 EV 证书 —— 2024 年起 EV 不再跳过 SmartScreen，多花的钱只买到身份核验
