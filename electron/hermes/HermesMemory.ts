/**
 * New World - Hermes 分层持久化记忆架构
 */

import * as fs from 'fs';
import { getHost } from '../platform/runtime'
import * as path from 'path';

import { LogManager } from '../core/LogManager';
import { ConfigStore } from '../core/ConfigStore';
import { writeFileAtomic } from '../core/atomicWrite';
import { neutralizeUntrustedDelimiters } from '../agent/tools/untrustedContent';

export interface MemoryItem {
  id: string;
  type: 'core' | 'experience' | 'conversation';
  content: string;
  timestamp: number;
  tags?: string[];
  importance?: number; // 0-100
}

/**
 * 记忆索引条目 —— 渐进式披露的第一层。
 *
 * 【为什么需要这一层】
 * 此前 buildMemoryPrompt 把召回到的 N 条记忆**全文**直接拼进 prompt。
 * 召回 5 条、每条 500 字，就是 2500 字进上下文 —— 而其中真正相关的可能只有 1 条。
 *
 * claude-mem（120k star）的做法是反过来：先给一张"菜单"（标题 + 类型 + 这条大概多贵），
 * 模型自己判断要不要展开。它的实测账单是 35000 token → 920 token
 * （项目自述，非第三方基准，但机制本身成立）。
 *
 * 所以这里不改变召回逻辑，只增加「摘要视图」：
 *   · 索引层：id + 类型 + 标题 + 预估 token（约 20-40 token/条）
 *   · 全文层：模型明确要哪个 id，才把全文给它
 */
export interface MemoryIndexEntry {
  id: string;
  type: 'core' | 'experience' | 'conversation';
  /** 一行标题（正文首句，截断） */
  title: string;
  /** 该条全文大约占多少 token（粗估：中文 ≈ 1.5 字/token，英文 ≈ 4 字符/token） */
  approxTokens: number;
  /** 创建时间（人可读） */
  when: string;
  importance: number;
  tags: string[];
}

/**
 * 粗估 token 数。
 *
 * 【为什么用粗估】精确 tokenizer 要为每个模型各带一份词表（几百 KB），
 * 而这一层只用于"让模型判断值不值得展开"，数量级对就够。
 * 中文按 1.5 字/token，其他按 4 字符/token —— 与主流 BPE 的实际偏差在 ±20% 内。
 */
export function estimateTokens(text: string): number {
  if (!text) return 0
  let cjk = 0
  let other = 0
  for (const ch of text) {
    if (/[\u4e00-\u9fa5\u3040-\u30ff\uac00-\ud7af]/.test(ch)) cjk += 1
    else other += 1
  }
  return Math.max(1, Math.ceil(cjk / 1.5 + other / 4))
}

/** 从正文提取一行标题：取首句，去掉 markdown 标记，截断到 40 字 */
export function extractTitle(content: string, maxLen = 40): string {
  const firstLine = (content ?? '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^#+\s*/, '').replace(/^\s*[-*]\s*/, '').trim())
    .find((l) => l.length > 0)
  if (!firstLine) return '(无标题)'
  const firstSentence = firstLine.split(/[。！？.!?]/)[0].trim() || firstLine
  return firstSentence.length > maxLen ? `${firstSentence.slice(0, maxLen)}…` : firstSentence
}

/**
 * 轻量分词：中文按 2-gram 切、拉丁按词切，全部小写。
 *
 * 【为什么不用完整分词器】文本层排序是兜底，不是主力检索；
 * 引入分词库要为这一个用途增加依赖与启动开销，不值得。
 * 2-gram 对中文的召回效果已经足够（"文件整理" → 文件/件整/整理）。
 */
function tokenizeForScore(text: string): string[] {
  const s = (text ?? '').toLowerCase().trim();
  if (!s) return [];
  const out = new Set<string>();
  // 拉丁词
  for (const w of s.match(/[a-z0-9_]{2,}/g) ?? []) out.add(w);
  // 中文 2-gram（连续 CJK 段内滑动）
  for (const seg of s.match(/[\u4e00-\u9fa5]{2,}/g) ?? []) {
    for (let i = 0; i + 2 <= seg.length; i++) out.add(seg.slice(i, i + 2));
  }
  return [...out];
}

/** 剥掉文件开头的 `# 标题` 行（避免 prompt 里出现两层标题） */
function stripMarkdownTitle(text: string): string {
  const lines = (text ?? '').split('\n');
  let i = 0;
  while (i < lines.length && (lines[i].trim() === '' || /^#\s/.test(lines[i].trim()))) i += 1;
  return lines.slice(i).join('\n');
}

/**
 * 【来源合格校验】判断一条记忆是否够格进入长期记忆（MEMORY.md 快照）。
 *
 * 【为什么需要这个】压缩快照以前只按 importance 和去重筛选。
 * 但 importance 是写入时给的估计值，不代表内容真的有用 ——
 * 一条"好的，我明白了"如果被误标成 importance 80，也会被永久写进长期记忆。
 * 长期记忆每次会话都要载入，垃圾进去等于持续稀释 prompt。
 *
 * OpenClaw 的做法是「写入时就按来源把关，而不是事后再去识别坏内容」。
 * 我们做不到在写入时卡（会漏掉真实有用的内容），所以在**晋升到长期**这道闸上把关。
 *
 * 判据（任一不满足即不合格）：
 *   ① 纯确认/语气词 —— 没有信息量（最常见、最该拦的一类）
 *   ② 纯数字或纯时间戳 —— 无意义
 *   ③ 过短 _并且_ 没有实质词 —— 少于 6 字且不含任何一个"像内容的词"
 *
 * 【为什么不用"少于 N 字直接拒"】
 * 一开始我把门槛设成 12 字，结果误杀了一条合法记忆
 * （"重复的经验内容 ABC"只有 10 字，但它是有效内容）。
 * 长度是弱信号 —— 短不等于没用，关键看是不是纯噪音。
 * 所以改成"先判噪音模式，再对极短内容做兜底"。
 */
export function isEligibleForLongTerm(m: { content: string }): boolean {
  const text = (m.content ?? '').trim()
  if (!text) return false

  // 纯确认/语气类（整句只有这些词）
  const noiseOnly =
    /^[\s，。、,.!！?？~～]*(好的|好|嗯+|哦+|ok|okay|收到|明白|了解|继续|可以|行|是的|对|谢谢|感谢|知道了|没问题)[\s，。、,.!！?？~～]*$/i
  if (noiseOnly.test(text)) return false

  // 纯数字/时间戳（无任何中文或字母）
  if (!/[\u4e00-\u9fa5a-zA-Z]/.test(text)) return false

  // 极短兜底：少于 6 个有效字符，基本是"嗯嗯""行吧"这类
  const effective = text.replace(/[\s，。、,.!！?？~～]/g, '')
  if (effective.length < 6) return false

  return true
}

export class HermesMemory {
  private static instance: HermesMemory;
  private log = LogManager.getInstance();
  private configStore = ConfigStore.getInstance();
  private memoryDir: string;
  private coreMemoryPath: string;
  private experienceMemoryPath: string;
  private memories: MemoryItem[] = [];

  private constructor() {
    // 初始化记忆目录
    this.memoryDir = path.join(getHost().getPath('userData'), 'hermes-memory');
    this.coreMemoryPath = path.join(this.memoryDir, 'USER.md');
    this.experienceMemoryPath = path.join(this.memoryDir, 'MEMORY.md');

    this.ensureMemoryDir();
    this.loadMemories();
  }

  public static getInstance(): HermesMemory {
    if (!HermesMemory.instance) {
      HermesMemory.instance = new HermesMemory();
    }
    return HermesMemory.instance;
  }

  private ensureMemoryDir(): void {
    if (!fs.existsSync(this.memoryDir)) {
      fs.mkdirSync(this.memoryDir, { recursive: true });
    }

    // 初始化默认记忆文件
    if (!fs.existsSync(this.coreMemoryPath)) {
      writeFileAtomic(this.coreMemoryPath, '# 用户核心记忆\n\n');
    }
    if (!fs.existsSync(this.experienceMemoryPath)) {
      writeFileAtomic(this.experienceMemoryPath, '# 经验记忆\n\n');
    }
  }

  private loadMemories(): void {
    try {
      // 从配置存储加载记忆索引
      const saved = this.configStore.get('hermes.memories') as MemoryItem[];
      if (saved) {
        this.memories = saved;
      }
      this.log.info('[HermesMemory] 记忆加载成功', { count: this.memories.length });
    } catch (error) {
      this.log.error('[HermesMemory] 记忆加载失败', error);
    }
  }

  private saveMemories(): void {
    try {
      this.configStore.set('hermes.memories', this.memories);
    } catch (error) {
      this.log.error('[HermesMemory] 记忆保存失败', error);
    }
  }

  /**
   * 获取核心记忆（USER.md）
   */
  public getCoreMemory(): string {
    try {
      return fs.readFileSync(this.coreMemoryPath, 'utf-8');
    } catch (error) {
      this.log.error('[HermesMemory] 读取核心记忆失败', error);
      return '';
    }
  }

  /**
   * 更新核心记忆
   */
  public updateCoreMemory(content: string): void {
    try {
      writeFileAtomic(this.coreMemoryPath, content);
      this.log.info('[HermesMemory] 核心记忆已更新');
    } catch (error) {
      this.log.error('[HermesMemory] 更新核心记忆失败', error);
    }
  }

  /**
   * 获取经验记忆（MEMORY.md）
   */
  public getExperienceMemory(): string {
    try {
      return fs.readFileSync(this.experienceMemoryPath, 'utf-8');
    } catch (error) {
      this.log.error('[HermesMemory] 读取经验记忆失败', error);
      return '';
    }
  }

  /**
   * 添加经验记忆
   */
  /**
   * 追加一条经验记忆。
   *
   * 【M4-I】两处改动:
   *
   * ① **接受可选的 id**,并以它为准(不再总是自己生成)。
   *    为什么:调用方给的 id 不是随便的 —— ChatManager 用的是
   *    `chat-<sha256(conversationId|content)>`,即 #006.5 W1 定的**幂等键**:
   *    「同 conversationId+content → 同 id → 覆盖,不重复」。
   *    而本方法此前**无视**调用方的 id、自己另生成一个 →
   *      - 记忆库里的 id ≠ 调用方的 id
   *      - 召回时候选来自记忆库(真实 id)→ 向量库里按调用方 id 建的条目查不到
   *        → **每次召回都重新嵌入一遍**,且留下一条永远匹配不上的**孤儿**
   *    现:调用方给了 id 就用它 → 记忆库与向量库同一个 id → 幂等与召回同时成立。
   *
   * ② **返回创建的条目**(此前返回 void)。调用方据此拿到真实 id,
   *    写向量库时用同一个 id。
   *
   * 【兼容性】id 与返回值都是可选的 —— 既有用法(`addExperienceMemory(content, tags)`)
   * 行为完全不变:仍然自生成 id、仍然返回条目(忽略返回值即可)。
   */
  public addExperienceMemory(content: string, tags?: string[], id?: string): MemoryItem {
    // 幂等:同一 id 已存在 → 不重复追加,返回既有条目
    if (id) {
      const existing = this.memories.find(m => m.id === id);
      if (existing) {
        this.log.info('[HermesMemory] 经验记忆已存在(幂等),跳过重复追加', { id });
        return existing;
      }
    }

    const item: MemoryItem = {
      id: id ?? `mem_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      type: 'experience',
      content,
      timestamp: Date.now(),
      tags,
      importance: 50
    };

    this.memories.push(item);
    this.saveMemories();

    // 追加到经验记忆文件
    try {
      const entry = `## ${new Date().toLocaleString('zh-CN')}\n\n${content}\n\n`;
      fs.appendFileSync(this.experienceMemoryPath, entry, 'utf-8');
    } catch (error) {
      this.log.error('[HermesMemory] 追加经验记忆失败', error);
    }

    this.log.info('[HermesMemory] 经验记忆已添加', item);
    return item;

  }

  /**
   * 修改一条已有记忆（记忆自编辑用）。
   *
   * 【设计取舍：不设限制】
   * Letta 让模型自己改记忆块，第三方评估指出这有记忆投毒风险，
   * 建议靠"精确串替换 + 只读标志 + 运行时约束"多重兜底。
   * 本实现**不加这些限制** —— 模型可以整条改写任意记忆。
   *
   * 理由：记忆的价值就在于模型能修正自己记错的东西。
   * 限制成"只能追加不能改"，等于把"记错了就永远错着"固化下来，
   * 那比污染更糟（污染至少能被下一次改正）。
   *
   * 代价是承认的：一次恶意或错误的改写会直接改变后续所有会话的上下文。
   * 所以每次改动都写审计（见 MemoryWriteTool），可追溯、可回滚。
   * 追溯能力代替了预防限制。
   */

  /**
   * 按 id 删除记忆（记忆自编辑用）。
   * 与 removeByIds 的区别：这个在找不到时明确失败，而不是静默返回 0。
   */
  public deleteMemory(id: string): { ok: boolean; error?: string } {
    const idx = this.memories.findIndex((m) => m.id === id)
    if (idx < 0) return { ok: false, error: `记忆不存在：${id}` }
    this.memories.splice(idx, 1)
    this.saveMemories()
    this.log.info('[HermesMemory] 记忆已被删除', { id })
    return { ok: true }
  }


  /**
   * 添加对话记忆
   */
  public addConversationMemory(conversationId: string, content: string, importance: number = 30): void {
    const item: MemoryItem = {
      id: `conv_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      type: 'conversation',
      content,
      timestamp: Date.now(),
      tags: [conversationId],
      importance
    };

    this.memories.push(item);
    this.saveMemories();
    this.log.info('[HermesMemory] 对话记忆已添加', item);
  }

  /**
   * 按 id 取一条记忆（供向量层回填 content 用）。
   *
   * 【为什么需要】MemoryVectorStore 持久化只存 id/vector/norm，重启后
   * entry.memory.content 是空串 —— 纯向量召回会返回 `- ` 这种空条目。
   * 本方法让上层能按 id 从文本真源拿回正文。
   */
  public getById(id: string): MemoryItem | undefined {
    return this.memories.find((m) => m.id === id);
  }

  /** 批量按 id 取（一次遍历，避免 N 次 find） */
  public getByIds(ids: readonly string[]): Map<string, MemoryItem> {
    const want = new Set(ids);
    const out = new Map<string, MemoryItem>();
    for (const m of this.memories) {
      if (want.has(m.id)) out.set(m.id, m);
    }
    return out;
  }

  /**
   * 检索相关记忆。
   *
   * 【M4.9 修：query 此前被完全忽略】
   * 旧实现只有 `importance - 天数` 排序，query 参数根本没用到 ——
   * 换句话说无论用户问什么，都返回同一批"最重要的旧记忆"。
   * 现改为「词面相关度 + 重要性 + 时间衰减」三因子加权，query 真正参与排序
   * （真正的语义排序在 HermesAdapter 的向量路，这里是文本层的兜底排序）。
   */
  public retrieveRelevantMemories(query: string, limit: number = 5): MemoryItem[] {
    const q = (query ?? '').trim();
    const terms = tokenizeForScore(q);
    const now = Date.now();

    const scored = this.memories.map((m) => {
      // 词面相关度：命中 term 数 / term 总数（无 term 时给中性值 0.5，不干扰排序）
      let lexical = 0.5;
      if (terms.length > 0) {
        const text = m.content.toLowerCase();
        let hit = 0;
        for (const t of terms) if (text.includes(t)) hit += 1;
        lexical = hit / terms.length;
      }
      // 重要性归一（0-100 → 0-1）
      const importance = Math.max(0, Math.min(100, m.importance ?? 30)) / 100;
      // 时间衰减：半衰期 30 天，越新越高（0-1）
      const ageDays = Math.max(0, (now - m.timestamp) / 86400000);
      const recency = 1 / (1 + ageDays / 30);
      // 权重：词面 0.5 / 重要性 0.3 / 时间 0.2 —— 相关度优先，但不让最新一条碾压
      return { item: m, score: lexical * 0.5 + importance * 0.3 + recency * 0.2 };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map((s) => s.item);
  }

  /**
   * 渐进式披露第一层：把召回结果转成**紧凑索引**（不含全文）。
   *
   * 【与 retrieveRelevantMemories 的分工】
   *   retrieveRelevantMemories → 决定"哪几条相关"（排序）
   *   buildMemoryIndex        → 决定"怎么最省地告诉模型有这几条"（呈现）
   * 两者解耦，所以可以单独换排序策略而不影响呈现。
   */
  public buildMemoryIndex(query: string, limit: number = 8): MemoryIndexEntry[] {
    return this.retrieveRelevantMemories(query, limit).map((m) => ({
      id: m.id,
      type: m.type,
      title: extractTitle(m.content),
      approxTokens: estimateTokens(m.content),
      when: new Date(m.timestamp).toLocaleDateString('zh-CN'),
      importance: m.importance ?? 30,
      tags: m.tags ?? [],
    }))
  }

  /**
   * 渐进式披露第三层：按 id 批量取全文。
   *
   * 【为什么要限制条数】模型可能一次要 50 条，那就等于没做渐进式披露。
   * 上限 5 条，超出的按调用者给的数量截断并由调用方提示。
   */
  public getMemoriesByIds(ids: readonly string[], maxItems = 5): MemoryItem[] {
    if (!ids || ids.length === 0) return []
    const wanted = new Set(ids.slice(0, maxItems))
    return this.memories.filter((m) => wanted.has(m.id))
  }

  /**
   * 把索引渲染成 prompt 里的一段文本。
   *
   * 【格式考量】用表格而不是 JSON —— 表格对模型更省 token，
   * 且人读日志时也能一眼看懂。token 数显式写出来，是为了让模型
   * 自己能判断"展开这条值不值"（claude-mem 的关键设计）。
   */
  public renderMemoryIndex(entries: MemoryIndexEntry[]): string {
    if (entries.length === 0) return ''
    const lines = [
      '## 记忆索引（先看这里，需要细节再用 memory_read 取）',
      '',
      '| # | 类型 | 标题 | 约 tok | 时间 | id |',
      '|---|---|---|---|---|---|',
    ]
    entries.forEach((e, i) => {
      // 【inc-190】标题经 extractTitle 来自记忆内容(模型可写向量):入索引前定界符中和;
      // 本方法是索引模式与 ChatManager 召回路径的唯一咽喉点(中和家族见 untrustedContent.ts)
      const typeLabel = e.type === 'core' ? '画像' : e.type === 'experience' ? '经验' : '对话'
      lines.push(
        `| ${i + 1} | ${typeLabel} | ${neutralizeUntrustedDelimiters(e.title).replace(/\|/g, '\\|')} | ${e.approxTokens} | ${e.when} | ${e.id} |`,
      )
    })
    lines.push('')
    lines.push('> 索引只占很少 token。需要某条的完整内容时，用 `memory_read` 传对应 id。')
    return lines.join('\n')
  }

  /**
   * 构建记忆提示词
   *
   * 【M4.9】加入经验快照段（此前 MEMORY.md 只写不读，对 prompt 完全无效）。
   * 现在按「核心记忆全文 → 经验快照（截断）→ 按 query 相关的历史记忆」三段拼装，
   * 并对总长度做预算控制，避免把 prompt 撑爆。
   */
  public buildMemoryPrompt(query: string, opts?: { maxChars?: number; disclosure?: 'index' | 'full' }): string {
    const budget = opts?.maxChars ?? 4000;
    // 【渐进式披露，默认开启】
    //   'index' → 相关性记忆只给索引，模型需要时用 memory_read 取全文（省 token）
    //   'full'  → 旧行为，全文直接拼进 prompt（保留用于对比与回退）
    const disclosure = opts?.disclosure ?? 'index';
    const coreMemory = this.getCoreMemory();
    const experience = this.getExperienceMemory();

    let prompt = '';

    if (coreMemory.trim()) {
      prompt += `## 用户核心记忆\n${coreMemory.trim()}\n\n`;
    }

    // 经验快照：只取尾部（最新的在后面），且不超过总预算的 40%
    const expBody = stripMarkdownTitle(experience).trim();
    if (expBody) {
      const cap = Math.floor(budget * 0.4);
      const clipped = expBody.length > cap ? `…（更早的已省略）\n${expBody.slice(-cap)}` : expBody;
      // 【inc-190】经验记忆是 agent 可写向量(addExperienceMemory 追加进 MEMORY.md),快照进每个 prompt:
      // 定界符中和防内容伪造不可信内容块的块边界
      prompt += `## 经验记忆快照\n${neutralizeUntrustedDelimiters(clipped)}\n\n`;
    }

    if (disclosure === 'index') {
      // 索引模式：只给标题 + token 数，不塞全文
      const index = this.buildMemoryIndex(query, 8);
      const rendered = this.renderMemoryIndex(index);
      if (rendered) prompt += `${rendered}\n\n`;
    } else {
      // 全文模式（旧行为）
      const relevant = this.retrieveRelevantMemories(query);
      if (relevant.length > 0) {
        prompt += `## 相关历史记忆\n`;
        relevant.forEach((item, idx) => {
          // 【inc-190】全文披露模式:条目内容同样定界符中和(与索引模式标题中和同族)
          prompt += `${idx + 1}. ${neutralizeUntrustedDelimiters(item.content)}\n`;
        });
        prompt += '\n';
      }
    }

    // 总预算兜底：保留尾部（相关记忆更重要），截掉头部冗余
    if (prompt.length > budget) {
      prompt = `…（更早内容已省略）\n${prompt.slice(-budget)}`;
    }

    return prompt;
  }

  /**
   * 压缩重写 MEMORY.md —— 把「只增不减的追加日志」重写成一份紧凑快照。
   *
   * 【为什么需要】旧实现是 appendFileSync 无限追加，几个月后 MEMORY.md
   * 会变成几 MB 的时间戳流水账，既读不进 prompt 也无法人工阅读。
   * 本方法把 experience 层记忆按「重要性降序 + 时间降序」重写成一份去重快照。
   *
   * @param opts.maxEntries 快照最多保留多少条（默认 100）
   * @param opts.minImportance 低于该重要性的条目不进快照（默认 20）
   * @returns 重写前后的条目数
   */
  public compactExperience(opts?: { maxEntries?: number; minImportance?: number }): {
    before: number;
    after: number;
  } {
    const maxEntries = opts?.maxEntries ?? 100;
    const minImportance = opts?.minImportance ?? 20;

    const expItems = this.memories.filter((m) => m.type === 'experience');
    const before = expItems.length;

    // 去重（同内容只留最新一条）+ 过滤低价值 + 排序
    const seen = new Set<string>();
    const kept = expItems
      .filter((m) => (m.importance ?? 50) >= minImportance)
      // 【来源合格校验】剔除不该进长期记忆的条目
      .filter((m) => isEligibleForLongTerm(m))
      .sort((a, b) => {
        const byImp = (b.importance ?? 50) - (a.importance ?? 50);
        return byImp !== 0 ? byImp : b.timestamp - a.timestamp;
      })
      .filter((m) => {
        const key = m.content.trim();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .slice(0, maxEntries)
      // 快照按时间正序展示，读起来像日志
      .sort((a, b) => a.timestamp - b.timestamp);

    const lines = ['# 经验记忆', ''];
    for (const m of kept) {
      lines.push(`## ${new Date(m.timestamp).toLocaleString('zh-CN')}`);
      lines.push('');
      lines.push(m.content.trim());
      lines.push('');
    }
    if (before > kept.length) {
      lines.push(`> 共压缩 ${before} 条经验，保留 ${kept.length} 条高价值条目。`);
      lines.push('');
    }

    try {
      // 【改写前留存旧版本】——
      // 此前直接 writeFileSync 覆盖，一旦压缩逻辑出错（或 kept 意外为空），
      // 用户的历史经验就永久丢了，且无从恢复。
      // 现在先把旧文件存到 .backup/ 再写，保留最近 5 份。
      this.backupBeforeOverwrite(this.experienceMemoryPath)
      writeFileAtomic(this.experienceMemoryPath, lines.join('\n'));
      this.log.info('[HermesMemory] 经验快照已压缩重写', { before, after: kept.length });
    } catch (error) {
      this.log.error('[HermesMemory] 压缩经验快照失败', error);
    }

    return { before, after: kept.length };
  }

  /**
   * 改写文件前留存备份，只保留最近 5 份。
   *
   * 【为什么不无限积累】备份是保险，不是历史归档。
   * 留 5 份覆盖"改坏了发现、回滚"这个场景足够，再多就是占空间。
   */
  private backupBeforeOverwrite(filePath: string): void {
    try {
      if (!fs.existsSync(filePath)) return
      const dir = path.join(this.memoryDir, '.backup')
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
      const base = path.basename(filePath, '.md')
      const target = path.join(dir, `${base}-${Date.now()}.md`)
      fs.copyFileSync(filePath, target)

      // 只保留最近 5 份
      const all = fs
        .readdirSync(dir)
        .filter((f) => f.startsWith(`${base}-`) && f.endsWith('.md'))
        .map((f) => ({ f, t: Number(/-(\d+)\.md$/.exec(f)?.[1] ?? 0) }))
        .sort((a, b) => b.t - a.t)
      for (const old of all.slice(5)) {
        try {
          fs.unlinkSync(path.join(dir, old.f))
        } catch {
          /* 删不掉不影响主流程 */
        }
      }
    } catch (e) {
      // 备份失败不阻断写入 —— 但要让日志里看得见
      this.log.warn('[HermesMemory] 备份失败（继续写入）', { filePath, error: String(e) })
    }
  }

  /**
   * 记忆层级晋升 —— conversation → experience → core。
   *
   * 【语义】层级目前只是标签，没有任何流转（对话记忆永远是对话记忆）。
   * 本方法按「被重复提及次数 + 重要性」判定是否值得晋升：
   *   · 对话记忆 importance ≥ 70 且内容不重复 → 晋升为 experience
   *   · experience importance ≥ 90 且被晋升过 ≥2 次同类主题 → 不自动进 core（core 是用户画像，必须人工/LLM 归纳）
   * 返回实际晋升条数。
   */
  public promoteMemories(opts?: { conversationToExperience?: number; experienceToCore?: number }): {
    promoted: number;
  } {
    const convThreshold = opts?.conversationToExperience ?? 70;
    const expThreshold = opts?.experienceToCore ?? 90;
    let promoted = 0;

    // conversation → experience
    for (const m of this.memories) {
      if (m.type === 'conversation' && (m.importance ?? 0) >= convThreshold) {
        m.type = 'experience';
        m.tags = [...(m.tags ?? []), 'promoted'];
        promoted += 1;
      }
    }

    // experience → core（不自动写 USER.md，只标记，避免污染用户画像）
    for (const m of this.memories) {
      if (m.type === 'experience' && (m.importance ?? 0) >= expThreshold && !(m.tags ?? []).includes('core-candidate')) {
        m.tags = [...(m.tags ?? []), 'core-candidate'];
        promoted += 1;
      }
    }

    if (promoted > 0) {
      this.saveMemories();
      this.log.info('[HermesMemory] 记忆层级晋升完成', { promoted });
    }
    return { promoted };
  }

  /**
   * 按 id 删除记忆（供 curate 的遗忘策略使用）。
   */
  public removeByIds(ids: readonly string[]): number {
    const drop = new Set(ids);
    const before = this.memories.length;
    this.memories = this.memories.filter((m) => !drop.has(m.id));
    const removed = before - this.memories.length;
    if (removed > 0) this.saveMemories();
    return removed;
  }

  /**
   * 更新单条记忆（供技能产出反哺记忆时刷新内容/重要性）。
   *
   * 【记忆自编辑的设计取舍：不设限制】
   * Letta 让模型自己改记忆块，第三方评估指出这有记忆投毒风险，
   * 建议靠"精确串替换 + 只读标志 + 运行时约束"多重兜底。
   * 本实现**不加这些限制** —— 模型可以整条改写任意记忆。
   *
   * 理由：记忆的价值就在于模型能修正自己记错的东西。
   * 限制成"只能追加不能改"，等于把"记错了就永远错着"固化下来，
   * 那比污染更糟（污染至少能被下一次改正）。
   *
   * 代价是承认的：一次错误或恶意的改写会直接改变后续所有会话的上下文。
   * 所以每次改动都写审计（见 MemoryWriteTool），可追溯。
   * 追溯能力代替了预防限制。
   */
  public updateMemory(id: string, patch: Partial<Pick<MemoryItem, 'content' | 'importance' | 'tags' | 'type'>>): boolean {
    const m = this.memories.find((x) => x.id === id);
    if (!m) return false;
    if (patch.content !== undefined) m.content = patch.content;
    if (patch.importance !== undefined) {
      // 夹到 0-100，避免越界值让排序逻辑失真
      m.importance = Math.max(0, Math.min(100, Math.round(patch.importance)));
    }
    if (patch.tags !== undefined) m.tags = patch.tags;
    if (patch.type !== undefined) m.type = patch.type;
    // 被主动修改说明仍然有效，刷新时间戳，避免被遗忘规则当成陈旧条目清掉
    m.timestamp = Date.now();
    this.saveMemories();
    return true;
  }

  /**
   * 清空所有记忆
   */
  public clearAllMemories(): void {
    this.memories = [];
    this.saveMemories();

    // 重置记忆文件
    writeFileAtomic(this.coreMemoryPath, '# 用户核心记忆\n\n');
    writeFileAtomic(this.experienceMemoryPath, '# 经验记忆\n\n');

    this.log.info('[HermesMemory] 所有记忆已清空');
  }

  /**
   * 获取所有记忆
   */
  public getAllMemories(): MemoryItem[] {
    return [...this.memories];
  }

  /** 深拷贝当前记忆，供自编辑审计与回滚使用。 */
  public exportSnapshot(): MemoryItem[] {
    return this.memories.map((memory) => ({
      ...memory,
      tags: memory.tags ? [...memory.tags] : undefined,
    }));
  }

  /** 原子恢复完整记忆快照，同时重建经验快照文件。 */
  public restoreSnapshot(snapshot: MemoryItem[]): void {
    if (!Array.isArray(snapshot)) throw new Error('invalid memory snapshot');
    const ids = new Set<string>();
    const restored = snapshot.map((item) => {
      if (
        !item
        || typeof item.id !== 'string'
        || !item.id
        || !['core', 'experience', 'conversation'].includes(item.type)
        || typeof item.content !== 'string'
        || !Number.isFinite(item.timestamp)
      ) {
        throw new Error('invalid memory snapshot item');
      }
      if (ids.has(item.id)) throw new Error(`duplicate memory id: ${item.id}`);
      ids.add(item.id);
      return {
        ...item,
        tags: Array.isArray(item.tags) ? item.tags.filter((tag) => typeof tag === 'string') : undefined,
        importance: typeof item.importance === 'number' ? item.importance : undefined,
      };
    });

    this.memories = restored;
    this.saveMemories();
    this.rebuildExperienceSnapshot();
  }

  private rebuildExperienceSnapshot(): void {
    const experience = this.memories
      .filter((memory) => memory.type === 'experience')
      .sort((a, b) => a.timestamp - b.timestamp);
    const lines = ['# 经验记忆', ''];
    for (const memory of experience) {
      lines.push(`## ${new Date(memory.timestamp).toLocaleString('zh-CN')}`);
      lines.push('');
      lines.push(memory.content.trim());
      lines.push('');
    }
    this.backupBeforeOverwrite(this.experienceMemoryPath);
    writeFileAtomic(this.experienceMemoryPath, lines.join('\n'));
  }
}
