/**
 * New World - 本地 CLI 转写回退配置 composable(inc-344 入站语音理解面 / inc-345 预归一门控)
 *
 * 自 useAudioSettings 机械镜像: CLI 可执行文件 + 参数模板(JSON 字符串数组)
 * + 16-bit WAV 预归一门控(inc-345, whisper.cpp 兼容面)。
 * 只存三键到通用 ConfigStore(nova.audio.cli.command / nova.audio.cli.args /
 * nova.audio.cli.wavRequired); 参数模板在保存前校验(非空时须为 JSON 字符串数组,
 * 否则错误提示不保存)。主进程 getAudioCliEntry 再次如实校验(解析失败按未配置)
 * —— 双层防御同口径。消息文案经 t 注入 —— i18n 同口径。
 * inc-355 诊断历史对比面: 历史读取(按需按钮) + 时间线(最新在前) + 相邻条目
 * 差分(SonarQube 分析间语义: checkId 身份键 added/removed)。
 * inc-356 来源标签: 历史条目携带触发来源(startup/recheck/pull, k8s Event Source 等价)。
 * inc-357 行展开面: 历史行展开当次完整 findings(与活动面板 message+fixHint 呈现合流, 披露模式 aria-expanded)。
 * inc-358 导出面: 历史块一键导出诊断历史为自描述信封 JSON(dialog.saveFile 分离模式, k8s EventList metadata 对标)。
 * inc-359 过滤面: severity 复选框(带分面计数) + checkId 下拉(全部/去重), 仅作用活动面板; 过滤空态诚实不伪报健康。
 * inc-361 本地化映射面: finding message/fixHint 经 checkId 身份键 -> i18n 模板映射(具名插值承载 command/token/path/candidates 动态数据); 未知 checkId 原串降级回退(未来检查项前向兼容)。
 * inc-362 category 显示面: finding.category 操作者优先级显示名映射(fix-now/recommended/historical 身份键 -> i18n, 未知值原串回退), 两渲染环消息行前缀标签; 差分行摘要串不携带(可读性优先)。
 * inc-363 category 过滤面: 操作者优先级过滤轴(单选下拉 全部/去重, 选项显示名循 inc-362 映射); cliPanelFindings AND 语义扩展; 仅作用活动面板(inc-359 纪律)。
 * inc-364 过滤配置会话持久化面: 三轴过滤态 ConfigStore 五键持久化 + 启动恢复逐键防御
 * + watch 写回 nextTick 消解 + fail-open; 谓词精化排除 filter 子路径防误触诊断复核。
 * inc-365 warning 级检查面映射: args-invalid-format + config-value-unused 两新 checkId 入 message/fixHint
 * 本地化 switch(config-value-unused 以 path 区分双变体循 findingPlaceholderToken 先例; 未知 checkId 原串回退不变)。
 * inc-366 finding 确认面(acknowledgedCheckIds allowlist): 单键持久化字符串数组 + 活动面板第四 AND 轴排除
 * + 常显管理面 + 谓词排除防诊断复核误触; 历史与导出不受影响。
 * inc-367 args 空元素检查面映射: args-empty-element message 经 candidates-detected 切片先例渲染
 * (count 具名插值, 不符形态回退原串) + fixHint 静态键。
 * inc-368 docsUrl 字段面: AudioCliFindingView.docsUrl 可选镜像(主进程 checkId → 调研报告映射);
 * IPC 数据原样流经无需逐字段拷贝; 渲染端 v-if 前向兼容(旧条目无该字段)。
 * inc-369 启动诊断时间戳面: cliStartupDiagnosticAt 缓存提交时刻 ref(信封 ranAt 形状防御贯穿;
 * 旧信封无字段为 null; 来源标签伴随新鲜度呈现, openclaw ScanResult.checkedAt 等价)。
 * inc-370 导入面: 历史块一键导入诊断历史信封(dialog.openFile 分离模式循导出面;
 * filePaths 数组形状归一; 成功后重拉历史刷新时间线)。
 * inc-371 导出/导入路径记忆面: 最近一次成功交换路径 ConfigStore 双键记忆(fail-open),
 * 对话框预填目录段(unabara lastExportPath/lastImportPath 对称先例; 避免默认覆写旧文件)。
 */
import { computed, nextTick, ref, watch } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { diffFindingsByCheckId } from '../utils/audioCliHistoryDiff';
import { deriveDialogDirectory } from '../utils/dialogPathMemory';

export interface UseAudioCliSettingsOptions {
  /** i18n 翻译函数(与 Settings.vue 同一 t 实例)。 */
  t: (key: string, named?: Record<string, unknown>) => string;
}

/** finding 严重度(镜像主进程 AudioCliFindingSeverity; warning 预留, 本轮仅产出 error/info)。 */
export type AudioCliFindingSeverityView = 'info' | 'warning' | 'error';

/** 结构化 finding 视图(镜像主进程 AudioCliFinding 形状; 渲染端不 import electron 类型)。 */
export interface AudioCliFindingView {
  checkId: string;
  severity: AudioCliFindingSeverityView;
  message: string;
  path: string | null;
  fixHint: string;
  category: 'fix-now' | 'recommended' | 'historical';
  /** [inc-368] docs 链接(镜像主进程 AudioCliFinding.docsUrl; 旧条目无该字段为 undefined, 前向兼容) */
  docsUrl?: string;
}

/** inc-347 音频 CLI 诊断结果视图(镜像主进程 AudioCliDiagnostic 形状; 渲染端不 import electron 类型, 循 voice.ts 本地接口惯例)。 */
export interface AudioCliDiagnosticView {
  configured: boolean;
  command: string | null;
  commandFound: boolean;
  commandPath: string | null;
  wavRequired: boolean;
  ffmpegFound: boolean;
  findings: AudioCliFindingView[];
}

/** inc-356 触发来源视图(镜像主进程 AudioCliDiagnosticHistorySource; 渲染端不 import electron 类型)。 */
export type AudioCliDiagnosticHistorySourceView = 'startup' | 'recheck' | 'pull';

/** inc-355 诊断历史条目视图(镜像主进程 AudioCliDiagnosticHistoryEntry 形状)。 */
export interface AudioCliDiagnosticHistoryEntryView {
  /** ms 时间戳 */
  recordedAt: number;
  diagnostic: AudioCliDiagnosticView;
  /** inc-356: 触发来源; inc-354 前旧条目无此字段。 */
  source?: AudioCliDiagnosticHistorySourceView;
}

/** inc-355 对比行: 一条历史 + 与上一次运行的差分(相邻条目比较, SonarQube 语义)。 */
export interface AudioCliHistoryRow {
  recordedAt: number;
  diagnostic: AudioCliDiagnosticView;
  /** inc-356: 触发来源(旧条目无此字段, UI 回退历史记录标签)。 */
  source?: AudioCliDiagnosticHistorySourceView;
  /** 与上一次运行的差分(最旧条为 null: 无可比前次) */
  delta: { added: AudioCliFindingView[]; removed: AudioCliFindingView[] } | null;
}

/** inc-347 nova 诊断通道投影(d.ts nova 属渐进迁移兜底 unknown; 渲染端经本地接口转型访问, 循 voice.ts IpcVoiceApi 惯例)。 */
interface IpcNovaAudioCliApi {
  diagnoseAudioCli?: () => Promise<{ success: boolean; data?: AudioCliDiagnosticView; error?: string }>;
  // inc-369: ranAt 为信封级伴随字段(缓存提交时刻, epoch ms); data 契约不变, 旧信封无字段前向兼容。
  getAudioCliStartupDiagnostic?: () => Promise<{ success: boolean; data?: AudioCliDiagnosticView; error?: string; ranAt?: number | null }>;
  getAudioCliDiagnosticHistory?: () => Promise<{ success: boolean; data?: AudioCliDiagnosticHistoryEntryView[]; error?: string }>;
  exportAudioCliDiagnosticHistory?: (req: { path: string }) => Promise<{ success: boolean; data?: { path: string; entryCount: number }; error?: string }>;
  importAudioCliDiagnosticHistory?: (req: { path: string }) => Promise<{ success: boolean; data?: { imported: number; skipped: number }; error?: string }>;
}

export function useAudioCliSettings(options: UseAudioCliSettingsOptions) {
  const { t } = options;

  // ===== inc-344 本地 CLI 转写回退配置 / inc-345 预归一门控 =====
  const cliCommand = ref<string>('');
  const cliArgs = ref<string>('');
  const cliWavRequired = ref<boolean>(false);
  // [inc-350] 语言提示 + 初始提示词面(whisper --language / --prompt 配置面; 主进程读取时归一)
  const cliLanguage = ref<string>('');
  const cliPrompt = ref<string>('');
  // [inc-396] CLI 专用 VAD 旋钮面(与共享设置解耦; 'auto'/空 = 跟随共享分段模式与灵敏度)
  const cliVadSegmentMode = ref<string>('auto');
  const cliVadNoiseDb = ref<number | undefined>(undefined);
  const cliVadMinSilenceSeconds = ref<number | undefined>(undefined);

  async function loadAudioCliSettings() {
    try {
      const [c, a, w, l, p, vsm, vnd, vms] = await Promise.all([
        window.electronAPI?.config?.get?.('nova.audio.cli.command'),
        window.electronAPI?.config?.get?.('nova.audio.cli.args'),
        window.electronAPI?.config?.get?.('nova.audio.cli.wavRequired'),
        window.electronAPI?.config?.get?.('nova.audio.cli.language'),
        window.electronAPI?.config?.get?.('nova.audio.cli.prompt'),
        window.electronAPI?.config?.get?.('nova.audio.cli.vadSegmentMode'),
        window.electronAPI?.config?.get?.('nova.audio.cli.vadNoiseDb'),
        window.electronAPI?.config?.get?.('nova.audio.cli.vadMinSilenceSeconds'),
      ]);
      cliCommand.value = typeof c?.data === 'string' ? c.data : '';
      cliArgs.value = typeof a?.data === 'string' ? a.data : '';
      cliWavRequired.value = typeof w?.data === 'boolean' ? w.data : false;
      cliLanguage.value = typeof l?.data === 'string' ? l.data : '';
      cliPrompt.value = typeof p?.data === 'string' ? p.data : '';
      // [inc-396] CLI 专用 VAD 旋钮归一(与主进程 audioCliSettings 同区间纪律)
      cliVadSegmentMode.value = vsm?.data === 'vad' || vsm?.data === 'time' ? vsm.data : 'auto';
      cliVadNoiseDb.value = typeof vnd?.data === 'number' && Number.isFinite(vnd.data) && vnd.data >= -90 && vnd.data <= -5 ? vnd.data : undefined;
      cliVadMinSilenceSeconds.value = typeof vms?.data === 'number' && Number.isFinite(vms.data) && vms.data > 0 && vms.data <= 10 ? vms.data : undefined;
    } catch {
      // 读不到就用空(CLI 回退不执行, 事实行兜底), 不阻塞设置页
    }
  }

  async function saveAudioCliSettings() {
    const command = cliCommand.value.trim();
    const argsRaw = cliArgs.value.trim();
    if (argsRaw) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(argsRaw);
      } catch {
        ElMessage.error(t('models.cliArgsInvalid'));
        return;
      }
      if (!Array.isArray(parsed) || !parsed.every((x) => typeof x === 'string')) {
        ElMessage.error(t('models.cliArgsInvalid'));
        return;
      }
    }
    try {
      await Promise.all([
        window.electronAPI?.config?.set?.('nova.audio.cli.command', command),
        window.electronAPI?.config?.set?.('nova.audio.cli.args', argsRaw),
        window.electronAPI?.config?.set?.('nova.audio.cli.wavRequired', cliWavRequired.value === true),
        window.electronAPI?.config?.set?.('nova.audio.cli.language', cliLanguage.value.trim()),
        window.electronAPI?.config?.set?.('nova.audio.cli.prompt', cliPrompt.value.trim()),
        // [inc-396] CLI 专用 VAD 旋钮保存('auto' → '' = 跟随共享; 空旋钮 → 0 = 未设标记, 与主进程同约定)
        window.electronAPI?.config?.set?.('nova.audio.cli.vadSegmentMode', cliVadSegmentMode.value === 'vad' || cliVadSegmentMode.value === 'time' ? cliVadSegmentMode.value : ''),
        window.electronAPI?.config?.set?.('nova.audio.cli.vadNoiseDb', cliVadNoiseDb.value ?? 0),
        window.electronAPI?.config?.set?.('nova.audio.cli.vadMinSilenceSeconds', cliVadMinSilenceSeconds.value ?? 0),
      ]);
      ElMessage.success(t('models.cliSaved'));
      // inc-353: 配置变更失效面 —— 主进程经 ConfigStore 监听已失效启动诊断缓存
      // 并防抖复核; 渲染端同步清空本地启动结果并重拉(pull-or-run 与复核
      // 在飞共享), 面板单一结果面不再呈现陈旧启动结果。
      cliStartupDiagnostic.value = null
      cliStartupDiagnosticAt.value = null
      void loadAudioCliStartupDiagnostic()
    } catch (e) {
      ElMessage.error(t('models.cliSaveFail', { error: String(e) }));
    }
  }

  // ===== inc-347 音频 CLI 诊断(doctor 等价) =====
  const cliDiagnostic = ref<AudioCliDiagnosticView | null>(null);
  const cliDiagnosing = ref(false);

  async function runAudioCliDiagnostic() {
    cliDiagnosing.value = true;
    cliDiagnostic.value = null;
    try {
      const w = window as unknown as { electronAPI?: { nova?: IpcNovaAudioCliApi } };
      const res = await w.electronAPI?.nova?.diagnoseAudioCli?.();
      if (res?.success && res.data) {
        cliDiagnostic.value = res.data;
      } else {
        ElMessage.error(res?.error ?? t('models.cliDiagFail'));
      }
    } catch (e) {
      ElMessage.error(t('models.cliDiagFail', { error: String(e) }));
    } finally {
      cliDiagnosing.value = false;
    }
  }

  // ===== inc-348 启动音频 CLI 自动诊断(openclaw doctor 启动等价) =====
  const cliStartupDiagnostic = ref<AudioCliDiagnosticView | null>(null);
  /** inc-369: 启动诊断缓存提交时刻(epoch ms; 无结果或旧信封为 null) —— 来源标签伴随新鲜度。 */
  const cliStartupDiagnosticAt = ref<number | null>(null);

  async function loadAudioCliStartupDiagnostic() {
    try {
      const w = window as unknown as { electronAPI?: { nova?: IpcNovaAudioCliApi } };
      const res = await w.electronAPI?.nova?.getAudioCliStartupDiagnostic?.();
      if (res?.success && res.data && Array.isArray(res.data.findings)) {
        cliStartupDiagnostic.value = res.data;
        // inc-369: ranAt 形状防御 —— 仅数值贯穿; 旧信封/损坏形态为 null(诚实不伪报新鲜度)。
        cliStartupDiagnosticAt.value = typeof res.ranAt === 'number' ? res.ranAt : null;
      }
    } catch {
      // 启动诊断读不到就静默(手动诊断按钮仍可用), 不阻塞设置页
    }
  }

  // ===== inc-351 启动诊断结果面板复用面: 按需与启动诊断共用单一结果面 =====
  /**
   * 激活诊断结果(单一结果面): 按需诊断优先(用户显式触发, 反映当前配置新鲜度);
   * 否则回退启动自动诊断 —— 启动结果仅在 findings 非空时呈现
   * (inc-348/349 健康静默纪律: 健康态不被动报告; 按需结果不受此限, 用户显式请求即反馈)。
   */
  const cliActiveDiagnostic = computed<AudioCliDiagnosticView | null>(() => {
    if (cliDiagnostic.value !== null) return cliDiagnostic.value;
    const startup = cliStartupDiagnostic.value;
    if (startup !== null && startup.findings.length > 0) return startup;
    return null;
  });
  /** 激活结果是否来自启动自动诊断(来源标签: 如实声明应用启动缓存新鲜度)。 */
  const cliDiagnosticFromStartup = computed(() => cliDiagnostic.value === null && cliActiveDiagnostic.value !== null);

  // ===== inc-359 finding 过滤面 + inc-363 category 下拉: severity 复选框 + checkId 下拉 + category 下拉(仅作用活动面板) =====
  /** severity 可见性(skip 语义: 取消勾选 = 排除该级; 默认全 true)。 */
  const cliFindingSeverityShown = ref<{ info: boolean; warning: boolean; error: boolean }>({
    info: true,
    warning: true,
    error: true,
  });
  /** checkId 单选 only 过滤('' = 全部); 选项按当次 findings 出现顺序去重。 */
  const cliFindingCheckIdFilter = ref<string>('');
  /** inc-363: category 单选 only 过滤('' = 全部); 选项按当次 findings 出现顺序去重(新优先级档自动入选项)。 */
  const cliFindingCategoryFilter = ref<string>('');
  /** 分面计数(按未过滤全量, 用户可预判过滤后果; warning 级当前恒 0 如实预留)。 */
  const cliFindingSeverityCounts = computed(() => {
    const counts = { info: 0, warning: 0, error: 0 };
    const d = cliActiveDiagnostic.value;
    if (d !== null) {
      for (const f of d.findings) counts[f.severity]++;
    }
    return counts;
  });
  /** 当次 findings 去重 checkId(出现顺序; 新检查项自动入选项, 无需静态注册表)。 */
  const cliFindingCheckIdOptions = computed<string[]>(() => {
    const d = cliActiveDiagnostic.value;
    if (d === null) return [];
    const seen: string[] = [];
    for (const f of d.findings) {
      if (!seen.includes(f.checkId)) seen.push(f.checkId);
    }
    return seen;
  });
  /** inc-363: 当次 findings 去重 category(出现顺序; 新优先级档自动入选项, historical 档产出面落地即自动出现)。 */
  const cliFindingCategoryOptions = computed<string[]>(() => {
    const d = cliActiveDiagnostic.value;
    if (d === null) return [];
    const seen: string[] = [];
    for (const f of d.findings) {
      if (!seen.includes(f.category)) seen.push(f.category);
    }
    return seen;
  });

  // ===== inc-366 finding 确认面: acknowledged checkId 集(allowlist; 仅作用活动面板) =====
  /** inc-366: acknowledged checkId 集(单键持久化数组; 确认 = 从活动面板排除, 诊断与历史/导出不受影响)。 */
  const cliAcknowledgedCheckIds = ref<string[]>([]);
  /** inc-366: 管理面展开态(纯视图态, 不持久化)。 */
  const cliAcknowledgedExpanded = ref(false);

  /** inc-366: 确认单条 finding(checkId 身份键; 去重; 重赋值触发写回 watch)。 */
  function acknowledgeCliFinding(checkId: string): void {
    if (cliAcknowledgedCheckIds.value.includes(checkId)) return;
    cliAcknowledgedCheckIds.value = [...cliAcknowledgedCheckIds.value, checkId];
  }

  /** inc-366: 取消确认(恢复面板呈现)。 */
  function unacknowledgeCliFinding(checkId: string): void {
    cliAcknowledgedCheckIds.value = cliAcknowledgedCheckIds.value.filter((id) => id !== checkId);
  }

  /** inc-366: 清除全部确认。 */
  function clearCliAcknowledgedFindings(): void {
    cliAcknowledgedCheckIds.value = [];
  }

  /** 过滤后面板 findings(severity 显示 且 checkId 匹配或全部 且 category 匹配或全部; AND 语义, inc-363 扩展; inc-366 acknowledged 轴扩展)。 */
  const cliPanelFindings = computed<AudioCliFindingView[]>(() => {
    const d = cliActiveDiagnostic.value;
    if (d === null) return [];
    const shown = cliFindingSeverityShown.value;
    const cid = cliFindingCheckIdFilter.value;
    const cat = cliFindingCategoryFilter.value;
    const acked = cliAcknowledgedCheckIds.value;
    return d.findings.filter((f) => shown[f.severity] && (cid === '' || f.checkId === cid) && (cat === '' || f.category === cat) && !acked.includes(f.checkId));
  });

  /** inc-366: 当前面板过滤范围内被确认的 findings 数(severity/checkId/category 三轴命中), 诚实披露面(汇总行计数)。 */
  const cliAcknowledgedHiddenCount = computed(() => {
    const d = cliActiveDiagnostic.value;
    if (d === null) return 0;
    const shown = cliFindingSeverityShown.value;
    const cid = cliFindingCheckIdFilter.value;
    const cat = cliFindingCategoryFilter.value;
    const acked = cliAcknowledgedCheckIds.value;
    return d.findings.filter((f) => shown[f.severity] && (cid === '' || f.checkId === cid) && (cat === '' || f.category === cat) && acked.includes(f.checkId)).length;
  });

  // ===== inc-364 过滤配置会话持久化面: 三轴过滤态 ConfigStore 五键持久化 =====
  /** inc-364: 写回门 —— 恢复完成前的变更不写回(load 赋值触发 watch, 须被门挡住)。 */
  let cliFilterLoaded = false;

  /** inc-364: 写回单个过滤键(fail-open: 持久化失败不影响会话内过滤状态)。 */
  function persistAudioCliFilter(key: string, value: unknown): void {
    if (!cliFilterLoaded) return;
    try {
      void Promise.resolve(window.electronAPI?.config?.set?.(key, value)).catch(() => {});
    } catch {
      // fail-open: 持久化失败不阻塞会话内过滤
    }
  }

  watch(cliFindingSeverityShown, (shown) => {
    persistAudioCliFilter('nova.audio.cli.filter.severityInfo', shown.info === true);
    persistAudioCliFilter('nova.audio.cli.filter.severityWarning', shown.warning === true);
    persistAudioCliFilter('nova.audio.cli.filter.severityError', shown.error === true);
  }, { deep: true });
  watch(cliFindingCheckIdFilter, (cid) => {
    persistAudioCliFilter('nova.audio.cli.filter.checkId', cid);
  });
  watch(cliFindingCategoryFilter, (cat) => {
    persistAudioCliFilter('nova.audio.cli.filter.category', cat);
  });

  /** inc-364: 启动恢复三轴过滤态(逐键 typeof 防御: severity 非布尔回 true, 过滤键非字符串回空串)。 */
  async function loadAudioCliFilterSettings(): Promise<void> {
    try {
      const [si, sw, se, cid, cat] = await Promise.all([
        window.electronAPI?.config?.get?.('nova.audio.cli.filter.severityInfo'),
        window.electronAPI?.config?.get?.('nova.audio.cli.filter.severityWarning'),
        window.electronAPI?.config?.get?.('nova.audio.cli.filter.severityError'),
        window.electronAPI?.config?.get?.('nova.audio.cli.filter.checkId'),
        window.electronAPI?.config?.get?.('nova.audio.cli.filter.category'),
      ]);
      cliFindingSeverityShown.value = {
        info: typeof si?.data === 'boolean' ? si.data : true,
        warning: typeof sw?.data === 'boolean' ? sw.data : true,
        error: typeof se?.data === 'boolean' ? se.data : true,
      };
      cliFindingCheckIdFilter.value = typeof cid?.data === 'string' ? cid.data : '';
      cliFindingCategoryFilter.value = typeof cat?.data === 'string' ? cat.data : '';
      // 写回时序消解: load 赋值触发 watch(pre flush 微任务在 finally 之后执行),
      // 等 load 触发的 watcher flush 完成后再开放写回门, 避免每次挂载 5 次冗余落盘。
      await nextTick();
    } catch {
      // 读不到就用默认(全显/全类别), 不阻塞设置页
    } finally {
      cliFilterLoaded = true;
    }
  }

  // ===== inc-366 acknowledged checkId 集持久化面: 单键数组 + 启动恢复防御 + watch 写回 nextTick 消解 + fail-open =====
  /** inc-366: 写回门 —— 恢复完成前的变更不写回(load 赋值触发 watch, 须被门挡住)。 */
  let cliAcknowledgedLoaded = false;

  /** inc-366: 写回 acknowledged 集(fail-open: 持久化失败不影响会话内确认状态)。 */
  function persistAudioCliAcknowledged(): void {
    if (!cliAcknowledgedLoaded) return;
    try {
      void Promise.resolve(window.electronAPI?.config?.set?.('nova.audio.cli.acknowledgedCheckIds', cliAcknowledgedCheckIds.value)).catch(() => {});
    } catch {
      // fail-open: 持久化失败不阻塞会话内确认
    }
  }

  watch(cliAcknowledgedCheckIds, () => {
    persistAudioCliAcknowledged();
  }, { deep: true });

  /** inc-366: 启动恢复 acknowledged 集(Array.isArray 防御: 非数组保持默认空集; 元素级 typeof string 过滤 + 去重)。 */
  async function loadAudioCliAcknowledgedSettings(): Promise<void> {
    try {
      const res = await window.electronAPI?.config?.get?.('nova.audio.cli.acknowledgedCheckIds');
      const raw = res?.data;
      if (Array.isArray(raw)) {
        const cleaned = raw.filter((v: unknown): v is string => typeof v === 'string');
        cliAcknowledgedCheckIds.value = [...new Set(cleaned)];
      }
      // 写回时序消解: load 赋值触发 watch(pre flush 微任务在 finally 之后执行),
      // 等 load 触发的 watcher flush 完成后再开放写回门, 避免每次挂载冗余落盘。
      await nextTick();
    } catch {
      // 读不到就用默认(空集), 不阻塞设置页
    } finally {
      cliAcknowledgedLoaded = true;
    }
  }

  // ===== inc-355 诊断历史对比面: 历史读取 + 时间线 + 相邻条目差分 =====
  /** null = 尚未加载(按需按钮触发前的诚实状态); 空数组 = 已加载但无历史。 */
  const cliDiagnosticHistory = ref<AudioCliDiagnosticHistoryEntryView[] | null>(null);
  const cliHistoryLoading = ref(false);
  /** inc-357: 展开行索引集合(历史行展开完整 findings 面; 加载成功清空 —— 行被替换旧索引失效)。 */
  const cliHistoryExpandedRows = ref<number[]>([]);
  const cliHistoryExporting = ref(false);
  const cliHistoryImporting = ref(false);

  async function loadAudioCliDiagnosticHistory() {
    cliHistoryLoading.value = true;
    try {
      const w = window as unknown as { electronAPI?: { nova?: IpcNovaAudioCliApi } };
      const res = await w.electronAPI?.nova?.getAudioCliDiagnosticHistory?.();
      if (res?.success && Array.isArray(res.data)) {
        // 形状防御: 损坏条目(recordedAt 非数值或 findings 非数组)剔除不崩面板
        cliDiagnosticHistory.value = res.data.filter(
          (e) =>
            e !== null &&
            typeof e.recordedAt === 'number' &&
            e.diagnostic !== null &&
            Array.isArray(e.diagnostic.findings),
        );
        // inc-357: 加载成功行被替换 —— 清空展开集合(旧索引随旧行失效)。
        cliHistoryExpandedRows.value = [];
      } else {
        ElMessage.error(res?.error ?? t('models.cliHistoryFail'));
      }
    } catch (e) {
      ElMessage.error(t('models.cliHistoryFail', { error: String(e) }));
    } finally {
      cliHistoryLoading.value = false;
    }
  }
  // ===== inc-371 导出/导入路径记忆面: 最近一次成功交换路径记忆, 对话框预填目录段 =====
  /** inc-371: 读记忆路径(fail-open: 读失败/非字符串/空串回 null, 对话框回退既有默认行为)。 */
  async function readDialogMemoryPath(key: string): Promise<string | null> {
    try {
      const res = await window.electronAPI?.config?.get?.(key);
      return typeof res?.data === 'string' && res.data !== '' ? res.data : null;
    } catch {
      return null;
    }
  }

  /** inc-371: 写记忆路径(fail-open fire-and-forget: 记忆是便利性非契约, 循 inc-364 写纪律)。 */
  function writeDialogMemoryPath(key: string, value: string): void {
    try {
      void Promise.resolve(window.electronAPI?.config?.set?.(key, value)).catch(() => {});
    } catch {
      // fail-open: 记忆写失败不阻塞导出/导入流程
    }
  }

  /** inc-358: 诊断历史导出面(附证导出; 分离模式循备份面: dialog.saveFile 选路径 -> 主进程写信封盘)。 */
  async function exportAudioCliDiagnosticHistory(): Promise<void> {
    cliHistoryExporting.value = true;
    try {
      const w = window as unknown as {
        electronAPI?: {
          nova?: IpcNovaAudioCliApi;
          dialog?: {
            saveFile?: (options: {
              title?: string;
              defaultPath?: string;
              filters?: Array<{ name: string; extensions: string[] }>;
            }) => Promise<{ canceled?: boolean; filePath?: string } | undefined>;
          };
        };
      };
      // inc-371: 记忆预填 —— 记忆目录段 + 默认文件名(仅目录段, 避免默认覆写旧文件)。
      const rememberedExport = await readDialogMemoryPath('nova.audio.cli.historyLastExportPath');
      const rememberedExportDir = rememberedExport !== null ? deriveDialogDirectory(rememberedExport) : null;
      const picked = await w.electronAPI?.dialog?.saveFile?.({
        title: t('models.cliHistoryExport'),
        defaultPath:
          rememberedExportDir !== null
            ? rememberedExportDir + '/audio-cli-diagnostic-history.json'
            : 'audio-cli-diagnostic-history.json',
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      // 用户取消(或未返回路径): 静默, 循备份面纪律。
      if (!picked || picked.canceled || !picked.filePath) return;
      const r = await w.electronAPI?.nova?.exportAudioCliDiagnosticHistory?.({ path: picked.filePath });
      if (r?.success) {
        ElMessage.success(t('models.cliHistoryExported', { path: r.data?.path ?? picked.filePath }));
        // inc-371: 仅成功时记忆(取消/失败不记忆, 诚实状态)。
        writeDialogMemoryPath('nova.audio.cli.historyLastExportPath', picked.filePath);
      } else {
        ElMessage.error(r?.error ?? t('models.cliHistoryExportFail'));
      }
    } catch (e) {
      ElMessage.error(t('models.cliHistoryExportFail', { error: String(e) }));
    } finally {
      cliHistoryExporting.value = false;
    }
  }

  /** inc-370: 诊断历史导入面(导出对称面; 分离模式循导出面: dialog.openFile 选信封文件 -> 主进程合并导入)。 */
  async function importAudioCliDiagnosticHistory(): Promise<void> {
    cliHistoryImporting.value = true;
    try {
      const w = window as unknown as {
        electronAPI?: {
          nova?: IpcNovaAudioCliApi;
          dialog?: {
            openFile?: (options: {
              title?: string;
              defaultPath?: string;
              filters?: Array<{ name: string; extensions: string[] }>;
              properties?: string[];
            }) => Promise<{ canceled?: boolean; filePaths?: string[] } | undefined>;
          };
        };
      };
      // inc-371: 记忆预填 —— 记忆目录段(打开对话框无文件名预填概念)。
      const rememberedImport = await readDialogMemoryPath('nova.audio.cli.historyLastImportPath');
      const rememberedImportDir = rememberedImport !== null ? deriveDialogDirectory(rememberedImport) : null;
      const picked = await w.electronAPI?.dialog?.openFile?.({
        title: t('models.cliHistoryImport'),
        defaultPath: rememberedImportDir ?? undefined,
        filters: [{ name: 'JSON', extensions: ['json'] }],
        properties: ['openFile'],
      });
      // openFile 返回 Electron 原形状(不走信封): filePaths 为数组(与 saveFile 单数 filePath 不同)。
      const filePaths = picked?.filePaths;
      const filePath = Array.isArray(filePaths) && filePaths.length > 0 ? filePaths[0] : null;
      // 用户取消(或未返回路径): 静默, 循备份面纪律。
      if (!picked || picked.canceled || !filePath) return;
      const r = await w.electronAPI?.nova?.importAudioCliDiagnosticHistory?.({ path: filePath });
      if (r?.success) {
        ElMessage.success(
          t('models.cliHistoryImported', {
            imported: r.data?.imported ?? 0,
            skipped: r.data?.skipped ?? 0,
          }),
        );
        // inc-371: 仅成功时记忆(取消/失败/错误信封不记忆, 诚实状态)。
        writeDialogMemoryPath('nova.audio.cli.historyLastImportPath', filePath);
        // 导入成功: 重拉历史(时间线刷新 + 展开集清空循加载纪律)。
        await loadAudioCliDiagnosticHistory();
      } else {
        ElMessage.error(r?.error ?? t('models.cliHistoryImportFail'));
      }
    } catch (e) {
      ElMessage.error(t('models.cliHistoryImportFail', { error: String(e) }));
    } finally {
      cliHistoryImporting.value = false;
    }
  }

  /** inc-374: 对话框记忆清除面 —— 对话框路径记忆双键的专用清除入口(revoke 先例; 诚实反馈: N 项清除/无记忆/失败)。 */
  const cliDialogMemoryClearing = ref(false);
  async function clearAudioCliDialogMemory(): Promise<void> {
    cliDialogMemoryClearing.value = true;
    try {
      const res = await window.electronAPI?.config?.clearDialogMemory?.();
      if (res?.success && res.data) {
        const clearedCount = (res.data.cleared.exportPath ? 1 : 0) + (res.data.cleared.importPath ? 1 : 0);
        if (clearedCount > 0) {
          ElMessage.success(t('models.cliHistoryMemoryCleared', { count: clearedCount }));
        } else {
          ElMessage.info(t('models.cliHistoryMemoryNone'));
        }
      } else {
        ElMessage.error(res?.error ?? t('models.cliHistoryFail'));
      }
    } catch (e) {
      ElMessage.error(t('models.cliHistoryFail', { error: String(e) }));
    } finally {
      cliDialogMemoryClearing.value = false;
    }
  }

  /** inc-355 时间线行: 最新在前, 每行带与上一次运行的差分(SonarQube 分析间语义)。 */
  const cliHistoryRows = computed<AudioCliHistoryRow[]>(() => {
    const entries = cliDiagnosticHistory.value ?? [];
    const rows: AudioCliHistoryRow[] = [];
    for (let i = entries.length - 1; i >= 0; i--) {
      const older = i > 0 ? entries[i - 1] : null;
      rows.push({
        recordedAt: entries[i].recordedAt,
        diagnostic: entries[i].diagnostic,
        source: entries[i].source,
        delta: older
          ? diffFindingsByCheckId(older.diagnostic.findings, entries[i].diagnostic.findings)
          : null,
      });
    }
    return rows;
  });

  /** 历史行时间戳本地化(桌面应用口径; 不引第三方日期库)。 */
  function formatHistoryTimestamp(ts: number): string {
    return new Date(ts).toLocaleString();
  }

  /** inc-361: 差分行 finding 消息串接(人类可读呈现; 每条消息经 checkId 身份键 -> i18n 模板映射, 未知 checkId 回退原串; diagnostic 可选, 向后兼容单参调用)。 */
  function formatHistoryFindings(items: AudioCliFindingView[], diagnostic?: AudioCliDiagnosticView): string {
    return items.map((f) => formatFindingMessage(f, diagnostic)).join('; ');
  }

  /** inc-356: 触发来源人类可读文案(inc-354 前旧条目无 source, 回退历史记录)。 */
  function formatHistorySource(source?: string): string {
    if (source === 'startup') return t('models.cliHistorySourceStartup');
    if (source === 'recheck') return t('models.cliHistorySourceRecheck');
    if (source === 'pull') return t('models.cliHistorySourcePull');
    return t('models.cliHistorySourceUnknown');
  }

  /** inc-361: candidates 消息前缀(主进程生成契约, audio-cli-detection.test.ts 守护; 前缀不匹配回退原串)。 */
  const CANDIDATES_MESSAGE_PREFIX = 'detected local CLIs: ';

  /** inc-361: 占位符 token 推导(placeholder-unset 双变体共用 checkId, 以 path 区分; token 作具名插值值传递, locale 串内无裸双花括号, inc-344 纪律)。 */
  function findingPlaceholderToken(finding: AudioCliFindingView): string {
    return finding.path?.endsWith('language') ? '{{Language}}' : '{{Prompt}}';
  }

  /** inc-361: finding 消息本地化映射(checkId 身份键 -> i18n 模板; 未知 checkId 原串降级回退, 未来检查项前向兼容)。 */
  function formatFindingMessage(finding: AudioCliFindingView, diagnostic?: AudioCliDiagnosticView): string {
    switch (finding.checkId) {
      case 'audio-cli/command-not-found': {
        const command = diagnostic?.command;
        return command ? t('models.cliDiagMsgCommandNotFound', { command }) : finding.message;
      }
      case 'audio-cli/ffmpeg-not-found':
        return t('models.cliDiagMsgFfmpegNotFound');
      case 'audio-cli/placeholder-unset':
        return t('models.cliDiagMsgPlaceholderUnset', {
          token: findingPlaceholderToken(finding),
          path: finding.path ?? '',
        });
      case 'audio-cli/args-invalid-format':
        return t('models.cliDiagMsgArgsInvalidFormat');
      case 'audio-cli/args-empty-element': {
        const prefix = 'nova.audio.cli.args contains ';
        if (!finding.message.startsWith(prefix)) return finding.message;
        const head = finding.message.slice(prefix.length);
        const count = Number(head.split(' ')[0]);
        return Number.isFinite(count) && count > 0
          ? t('models.cliDiagMsgArgsEmptyElement', { count })
          : finding.message;
      }
      case 'audio-cli/config-value-unused':
        return t('models.cliDiagMsgConfigValueUnused', {
          token: findingPlaceholderToken(finding),
          path: finding.path ?? '',
        });
      case 'audio-cli/candidates-detected':
        return finding.message.startsWith(CANDIDATES_MESSAGE_PREFIX)
          ? t('models.cliDiagMsgCandidates', { candidates: finding.message.slice(CANDIDATES_MESSAGE_PREFIX.length) })
          : finding.message;
      default:
        return finding.message;
    }
  }

  /** inc-361: finding 修复提示本地化映射(与 formatFindingMessage 同口径; 导出面保持原串, 本地化是渲染端视图关注点)。 */
  function formatFindingFixHint(finding: AudioCliFindingView, diagnostic?: AudioCliDiagnosticView): string {
    switch (finding.checkId) {
      case 'audio-cli/command-not-found': {
        const command = diagnostic?.command;
        return command ? t('models.cliDiagHintCommandNotFound', { command }) : finding.fixHint;
      }
      case 'audio-cli/ffmpeg-not-found':
        return t('models.cliDiagHintFfmpegNotFound');
      case 'audio-cli/placeholder-unset':
        return t('models.cliDiagHintPlaceholderUnset', {
          token: findingPlaceholderToken(finding),
          path: finding.path ?? '',
        });
      case 'audio-cli/args-invalid-format':
        return t('models.cliDiagHintArgsInvalidFormat');
      case 'audio-cli/args-empty-element':
        return t('models.cliDiagHintArgsEmptyElement');
      case 'audio-cli/config-value-unused':
        return t('models.cliDiagHintConfigValueUnused', {
          token: findingPlaceholderToken(finding),
          path: finding.path ?? '',
        });
      case 'audio-cli/candidates-detected':
        return t('models.cliDiagHintCandidates');
      default:
        return finding.fixHint;
    }
  }

  /** inc-362: finding category 显示名映射(category 身份键 -> i18n; 操作者优先级独立于 severity, openclaw health-contract 纪律); 未知 category 原串回退(未来优先级档前向兼容)。 */
  function formatFindingCategory(category: string): string {
    switch (category) {
      case 'fix-now':
        return t('models.cliFindingCategoryFixNow');
      case 'recommended':
        return t('models.cliFindingCategoryRecommended');
      case 'historical':
        return t('models.cliFindingCategoryHistorical');
      default:
        return category;
    }
  }

  /** inc-357: 历史行展开/收起切换(索引集; 展开面与活动面板 findings 呈现合流的状态面)。 */
  function toggleCliHistoryRow(rowIdx: number): void {
    if (cliHistoryExpandedRows.value.includes(rowIdx)) {
      cliHistoryExpandedRows.value = cliHistoryExpandedRows.value.filter((i) => i !== rowIdx);
    } else {
      cliHistoryExpandedRows.value = [...cliHistoryExpandedRows.value, rowIdx];
    }
  }

  return {
    cliCommand,
    cliArgs,
    cliWavRequired,
    cliLanguage,
    cliPrompt,
    // [inc-396] CLI 专用 VAD 旋钮(与共享设置解耦)
    cliVadSegmentMode,
    cliVadNoiseDb,
    cliVadMinSilenceSeconds,
    cliDiagnostic,
    cliDiagnosing,
    loadAudioCliSettings,
    saveAudioCliSettings,
    runAudioCliDiagnostic,
    cliStartupDiagnostic,
  cliStartupDiagnosticAt,
    loadAudioCliStartupDiagnostic,
    cliActiveDiagnostic,
    cliDiagnosticFromStartup,
    cliDiagnosticHistory,
    cliHistoryLoading,
    loadAudioCliDiagnosticHistory,
    cliHistoryRows,
    formatHistoryTimestamp,
    formatHistoryFindings,
    formatHistorySource,
    formatFindingMessage,
    formatFindingFixHint,
    formatFindingCategory,
    cliHistoryExpandedRows,
    toggleCliHistoryRow,
    cliHistoryExporting,
    exportAudioCliDiagnosticHistory,
    cliHistoryImporting,
    importAudioCliDiagnosticHistory,
    cliDialogMemoryClearing,
    clearAudioCliDialogMemory,
    cliFindingSeverityShown,
    cliFindingCheckIdFilter,
    cliFindingSeverityCounts,
    cliFindingCheckIdOptions,
    cliFindingCategoryFilter,
    cliFindingCategoryOptions,
    cliPanelFindings,
    loadAudioCliFilterSettings,
    cliAcknowledgedCheckIds,
    cliAcknowledgedExpanded,
    cliAcknowledgedHiddenCount,
    acknowledgeCliFinding,
    unacknowledgeCliFinding,
    clearCliAcknowledgedFindings,
    loadAudioCliAcknowledgedSettings,
  };
}