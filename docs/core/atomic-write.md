# 原子写入

## 问题

`fs.writeFileSync(path, data)` 是**就地覆盖**：先截断文件，再写新内容。

如果进程在"截断完成、新内容写了一半"这个瞬间被杀（用户关窗口、任务管理器结束进程、断电、蓝屏），文件就变成半截 —— **而且原内容已经没了**。

对整文件重写的场景这是真实风险：

| 文件 | 何时被整篇重写 |
|---|---|
| `MEMORY.md` | 每 2 小时 `curate()` 触发压缩 |
| `SKILL.md` | 每次技能修订 |
| 记忆向量缓存 | 每次持久化 |

`MEMORY.md` 尤其致命 —— 它是用户几个月积累的经验，写坏了不可恢复。

## 做法

```
写 <file>.<pid>.tmp → fsync → rename 到目标路径
```

`rename` 在同一文件系统上是原子的（POSIX `rename(2)` 与 Windows `MoveFileEx` + `MOVEFILE_REPLACE_EXISTING` 都保证）。读者要么看到完整旧内容，要么看到完整新内容，不存在中间态。

## 顺带修正的一处旧缺陷

`MemoryVectorStore.persistNow()` 此前是：

```ts
if (fs.existsSync(file)) fs.unlinkSync(file)   // ← 危险
fs.renameSync(tmp, file)
```

这个"先删后改名"是**错的** —— 在 `unlink` 和 `rename` 之间文件**不存在**。此刻崩溃等于数据全丢，比就地覆盖更糟。

实测（Windows 10 19045 / Node 22）：

```
renameSync(tmp, existingFile) → 成功，内容被替换
```

**Windows 和 Linux 都可以直接 rename 覆盖已存在文件**，不需要先删。所以正确写法就是直接 rename。

这条已经固化成测试断言，防止有人"为了跨平台兼容"再加回 `unlink`。

## 为什么不做目录 fsync

POSIX 上严格讲还需要 fsync 父目录才能保证 rename 落盘。但：

- Node 没有稳定的跨平台"打开目录 fd"API
- Windows 上**根本不能**对目录 fsync（会直接报错）

权衡：文件级 `fsync` 已经挡住了"内容半截"这个主要风险。目录项丢失只影响"最后一次重命名是否可见"，退化后最坏回到上一个**完整**版本 —— 仍不是损坏。

所以不做，并在注释里写明原因，而不是假装做了。

## 临时文件残留

进程崩溃可能留下 `<file>.<pid>.tmp`。提供 `cleanupStaleTempFiles()` 在启动时清理一次：

- 跳过当前进程 pid 的临时文件（可能正在用）
- 只清目标文件前缀匹配的（不误删别人的）

## 用法

```ts
// 数据是唯一副本 → 必须用这个并处理异常
writeFileAtomic('MEMORY.md', content)

// 可选数据 / 不能中断主流程 → 用 Safe 版
const r = writeFileAtomicSafe('cache.json', json)
if (!r.ok) log.warn('缓存写入失败', r.error)
```

**不要对唯一副本用 Safe 版** —— 静默失败会让用户以为存下来了，实际没有。

## 已替换的写入点

| 文件 | 位置 |
|---|---|
| `HermesMemory` | 初始化 USER.md / MEMORY.md、`updateCoreMemory`、`compactExperience` |
| `SkillEvolver` | `revise`、`rollback` |
| `MemoryVectorStore` | `persistNow`（同时修了 unlink 缺陷）|

**没有改** `appendFileSync`（`addExperienceMemory`）：追加写入不是整文件覆盖，崩溃最多留下一条不完整记录，不会毁掉全文。风险量级差一个数量级，不值得为它引入复杂度。
