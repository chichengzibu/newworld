<template>
  <!-- 消息输入区 (P1-3c) -->
  <div class="input-area">
    <!-- 文件/图片预览 -->
    <FilePreview
      v-if="attachedFiles.length > 0"
      :files="attachedFiles"
      @remove="(idx: number) => emit('remove-attached', idx)"
      @clear="emit('clear-attached')"
    />

    <!-- 引用消息预览 -->
    <div v-if="quotedMessage" class="quoted-message-preview">
      <div class="quoted-header">
        <span class="quoted-label">{{ t('chat.quotedLabel') }} {{ quotedMessage.role === 'user' ? t('chat.quotedYou') : 'AI' }}</span>
        <el-button size="small" text @click="emit('clear-quoted')">
          <el-icon><Close /></el-icon>
        </el-button>
      </div>
      <div class="quoted-content">
        {{ quotedMessage.content.substring(0, 100) }}{{ quotedMessage.content.length > 100 ? '...' : '' }}
      </div>
    </div>

    <div
      class="input-row"
      @dragover.prevent="emit('drag-over', $event)"
      @drop.prevent="emit('drop', $event)"
      @paste="emit('paste', $event)"
    >
      <el-input
        v-model="inputMessageLocal"
        type="textarea"
        :rows="2"
        :placeholder="t('chat.inputPlaceholder')"
        @keydown.enter.exact.prevent="handleSendClick"
      />
    </div>

    <!-- 工具栏: 左 = 附件+ / 搜索 / 语音 / 路由 / 模型箱子 · 右 = 记忆 / 执行模式 / 圆形发送键
         (排版参考 DeepSeek harness 主页: 附件+ 与状态开关都在输入卡内一层, 不用另开菜单) -->
    <div class="input-toolbar">
      <!-- 【inc-419】能力组整体不拆行: 圆钮/路由 pill 固定尺寸, 供应商/模型下拉弹性收缩。
           旧实现所有控件平铺在一个 wrap 容器里, 宽度不够时从组中间折断
           (用户报障「小功能栏挤在一起甚至排第二行」), 现保证恰好两行: 能力行 + 运行态行。 -->
      <div class="toolbar-group">
      <!-- 点击式附件入口: 与拖拽/粘贴同一管线(processFiles), 之前只能靠拖拽发现不了 -->
      <el-button class="attach-btn" circle size="small" :title="t('chat.attachTooltip')" @click="fileInput?.click()">
        <el-icon><Plus /></el-icon>
      </el-button>
      <!-- v4.8: 联网搜索是「给模型用的能力开关」——对齐 ChatGPT/Claude/WorkBuddy。
           开启后模型可在回答时自主调用 web_search；再不是让用户自己输关键词。 -->
      <el-button
        class="input-tool-btn"
        :class="{ 'is-active': webSearchEnabled }"
        circle
        size="small"
        :title="t('chat.webSearchToggle')"
        :aria-label="t('chat.webSearchToggle')"
        :aria-pressed="webSearchEnabled"
        data-testid="web-search-toggle"
        @click="toggleWebSearch"
      >
        <el-icon><Search /></el-icon>
      </el-button>
      <!-- v4.7: 语音属于「我怎么输入」,在输入区工具条与主输入动作同层 -->
      <el-button
        v-for="tool in INPUT_TOOLS"
        :key="tool.path"
        class="input-tool-btn"
        circle
        size="small"
        :title="t(tool.descKey)"
        :aria-label="t(tool.titleKey)"
        :data-path="tool.path"
        @click="goTool(tool.path)"
      >
        <el-icon><component :is="tool.icon" /></el-icon>
      </el-button>
      <input
        ref="fileInput"
        type="file"
        multiple
        style="display: none"
        @change="onPickFiles"
      />
      <button
        class="routing-pill"
        :class="{ 'is-on': modelRouter.isAutoMode }"
        :title="routingTitle"
        :aria-label="routingTitle"
        :aria-pressed="modelRouter.isAutoMode"
        data-testid="auto-model-toggle"
        @click="modelRouter.toggleAutoMode()"
      >
        <el-icon><MagicStick /></el-icon>
        {{ modelRouter.isAutoMode ? t('chat.modeAuto') : t('chat.modeManual') }}
      </button>
            <!-- 【inc-443】自动路由子开关收进弹出面板: 探索/证据两枚文字 pill 在自动模式下
           约占 156px, 把工具栏顶出输入卡内宽触发折行, 输入卡被撑成两行
           (用户报障「展开会导致整个输入框变形」)。现收进一枚 32px 圆钮,
           开面板逐行展示开关名称、启停态与一句话含义, 当场回答「这是做什么的」。 -->
      <el-popover
        v-model:visible="routingOptionsVisible"
        trigger="click"
        placement="top-start"
        :width="300"
        :show-arrow="false"
        popper-class="routing-options-popper"
      >
        <template #reference>
          <button
            class="routing-options-btn"
            :class="{ 'is-active': modelRouter.explorationEnabled || modelRouter.evidenceWeightingEnabled }"
            :title="t('chat.routingOptionsTitle')"
            :aria-label="t('chat.routingOptionsTitle')"
            data-testid="routing-options-button"
          >
            <el-icon><Operation /></el-icon>
          </button>
        </template>
        <div class="routing-options" data-testid="routing-options">
          <div class="routing-options-title">{{ t('chat.routingOptionsTitle') }}</div>
          <button
            class="routing-option-row"
            :class="{ 'is-on': modelRouter.explorationEnabled }"
            :aria-pressed="modelRouter.explorationEnabled"
            data-testid="exploration-toggle"
            @click="modelRouter.toggleExploration()"
          >
            <span class="routing-option-head">
              <span class="pill-dot" aria-hidden="true"></span>
              <span class="routing-option-label">{{ t('chat.explore') }}</span>
              <span class="routing-option-state">{{ modelRouter.explorationEnabled ? t('chat.routingOptionOn') : t('chat.routingOptionOff') }}</span>
            </span>
            <span class="routing-option-desc">{{ explorationDesc }}</span>
          </button>
          <button
            class="routing-option-row"
            :class="{ 'is-on': modelRouter.evidenceWeightingEnabled }"
            :aria-pressed="modelRouter.evidenceWeightingEnabled"
            data-testid="evidence-weighting-toggle"
            @click="modelRouter.toggleEvidenceWeighting()"
          >
            <span class="routing-option-head">
              <span class="pill-dot" aria-hidden="true"></span>
              <span class="routing-option-label">{{ t('chat.evidence') }}</span>
              <span class="routing-option-state">{{ modelRouter.evidenceWeightingEnabled ? t('chat.routingOptionOn') : t('chat.routingOptionOff') }}</span>
            </span>
            <span class="routing-option-desc">{{ evidenceDesc }}</span>
          </button>
          <div v-if="modelRouter.lastDecision?.explanation" class="routing-options-decision">
            {{ t('chat.lastDecision') }}: {{ modelRouter.lastDecision.explanation }}
          </div>
        </div>
      </el-popover>
      </div>

      <!-- 【inc-442】模型选择精细化: 下拉 pill 退场为固定 32px 箱子按钮 ——
           点开弹出按供应商分组的模型面板 + 「添加自定义 API」入口;
           固定尺寸退出弹性宽度竞争, inc-419/420 的组内重叠随之下课。
           自动路由模式下按钮禁用(模型由路由决定), title 如实说明 -->
      <el-popover
        v-model:visible="modelPickerVisible"
        trigger="click"
        placement="top-start"
        :width="288"
        :show-arrow="false"
        :disabled="modelRouter.isAutoMode"
        popper-class="model-box-popper"
      >
        <template #reference>
          <el-button
            class="input-tool-btn model-box-btn"
            :class="{ 'is-current': !!combinedModelKey }"
            circle
            size="small"
            :disabled="modelRouter.isAutoMode"
            :title="modelBoxTitle"
            :aria-label="modelBoxTitle"
            data-testid="model-box-button"
          >
            <el-icon><Box /></el-icon>
          </el-button>
        </template>
        <div class="model-picker" data-testid="model-picker">
          <div class="model-picker-title">{{ t('chat.selectModel') }}</div>
          <div class="model-picker-list">
            <template v-if="hasAnyModel">
              <div v-for="p in pickerProviders" :key="p.id" class="model-picker-group">
                <div class="model-picker-group-name">{{ p.name }}</div>
                <button
                  v-for="m in p.models"
                  :key="p.id + '::' + m.id"
                  class="model-picker-item"
                  :class="{ 'is-current': combinedModelKey === p.id + '::' + m.id }"
                  :title="`${p.name} · ${m.name}`"
                  :data-provider="p.name"
                  :data-model="m.name"
                  data-testid="model-picker-item"
                  @click="pickModel(p.id, m.id)"
                >
                  <span class="model-picker-item-name">{{ m.name }}</span>
                  <el-icon v-if="combinedModelKey === p.id + '::' + m.id" class="model-picker-item-check">
                    <Check />
                  </el-icon>
                </button>
              </div>
            </template>
            <div v-else class="model-picker-empty">{{ t('settings.noModel') }}</div>
          </div>
          <button class="model-picker-add" data-testid="model-add-custom" @click="openCustomDialog">
            <el-icon><Plus /></el-icon>
            {{ t('chat.modelAddCustomApi') }}
          </button>
        </div>
      </el-popover>

      <!-- 【inc-442】自定义模型快速接入弹窗: 保存成功即选中其首个模型 -->
      <CustomModelDialog v-model="customDialogVisible" @saved="onCustomModelSaved" />

      <div class="toolbar-right">
        <span class="toolbar-divider" aria-hidden="true"></span>
        <span
          v-if="budgetPillVisible"
          class="budget-pill"
          :class="'is-' + costBudget.status.level"
          :title="budgetPillTitle"
          :aria-label="budgetPillTitle"
          data-testid="budget-pill"
        >
          {{ budgetPillText }}
        </span>


        <!-- 【inc-420】上下文仪表上移到会话顶栏 .chat-top(Chat.vue): 工具栏单行化后
             运行态组不再挤仪表 —— 状态语义归顶栏, 工具语义归工具栏 -->

        <!-- 记忆开关: 状态常驻可见(DeepSeek harness 的"记忆开"同款位置), 点一下切换 -->
        <button
          class="memory-pill"
          :class="{ 'is-on': hermes.memoryEnabled }"
          :title="hermes.memoryEnabled ? t('chat.memoryPillOn') : t('chat.memoryPillOff')"
          @click="hermes.toggleMemoryEnabled()"
        >
          <span class="pill-dot" aria-hidden="true"></span>
          {{ t('chat.memory') }}
        </button>

        <!-- 【M1-E】执行模式常驻可见 —— 用户必须随时知道给 agent 多大权限 -->
        <ExecutionModeSwitch class="mode-switch-slot" />
        <el-button
          v-if="isGenerating"
          type="danger"
          class="send-btn"
          circle
          @click="emit('stop-generation')"
        >
          <el-icon><VideoPause /></el-icon>
        </el-button>
        <el-button
          v-else
          type="primary"
          class="send-btn"
          circle
          :disabled="!inputMessageLocal.trim() && attachedFiles.length === 0"
          @click="handleSendClick"
        >
          <el-icon><Promotion /></el-icon>
        </el-button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, onMounted } from 'vue';
import { Promotion, VideoPause, Close, Plus, Search, MagicStick, Operation, Box, Check } from '@element-plus/icons-vue';
import { useI18n } from 'vue-i18n';
import { INPUT_TOOLS } from '@/components/layout/nav-config';
import FilePreview from './FilePreview.vue';
import ExecutionModeSwitch from './ExecutionModeSwitch.vue';
import CustomModelDialog from './CustomModelDialog.vue';
import { useHermesMemoryStore } from '@/stores/hermesMemory';
import { useModelRouterStore } from '@/stores/modelRouter';
import { useCostBudgetStore, formatUsd } from '@/stores/costBudget';
import type { ChatMessage } from '@/stores/chat';
import type { ProviderConfig, ModelInfo } from '@/stores/models';

interface AttachedFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  type: 'image' | 'document';
  url?: string;
  base64?: string;
  path?: string;
  content?: string;
}

const props = defineProps<{
  /** 当前 provider (v-model) */
  modelValueProvider: string | null;
  /** 当前 model (v-model) */
  modelValueModel: string | null;
  /** 输入框文字 (v-model) */
  modelValueInput: string;
  /** 已启用 provider 列表 */
  enabledProviders: ProviderConfig[];
  /** 当前 provider 可用模型 */
  currentModels: ModelInfo[];
  /** 是否能选模型 (默认 model 推断等) */
  canSelectModel: boolean;
  /** 附件文件列表 */
  attachedFiles: AttachedFile[];
  /** 是否正在生成 (控制"发送" vs "停止") */
  isGenerating: boolean;
  /** 引用消息 (显示引用预览条) */
  quotedMessage: ChatMessage | null;
}>();

const emit = defineEmits<{
  (e: 'update:modelValueProvider', v: string | null): void;
  (e: 'update:modelValueModel', v: string | null): void;
  (e: 'update:modelValueInput', v: string): void;
  (e: 'provider-change', v: string | null): void;
  (e: 'send', content: string): void;
  (e: 'stop-generation'): void;
  (e: 'drag-over', evt: DragEvent): void;
  (e: 'drop', evt: DragEvent): void;
  (e: 'paste', evt: ClipboardEvent): void;
  (e: 'remove-attached', idx: number): void;
  (e: 'clear-attached'): void;
  (e: 'clear-quoted'): void;
  /** 点击附件按钮选中的文件 — 交回父组件走与拖拽/粘贴相同的 processFiles 管线 */
  (e: 'files-picked', files: File[]): void;
}>();

// v-model 适配(inc-420: 供应商 pill 已合并进模型选择器, provider 的 v-model 适配器退役;
// 跨供应商切换由 pickModel 直接 emit update:modelValueProvider 承接)
const currentModelId = computed({
  get: () => props.modelValueModel,
  set: v => emit('update:modelValueModel', v),
});
const inputMessageLocal = computed({
  get: () => props.modelValueInput,
  set: v => emit('update:modelValueInput', v),
});

const { t } = useI18n();


/** 联网搜索开关（v4.8）—— 状态存主进程 ConfigStore，跨会话持久化 */
const webSearchEnabled = ref(false);
const searchApi = () =>
  (window as unknown as { electronAPI?: { nova?: {
    searchGetSettings?: () => Promise<{ success: boolean; data?: { enabled: boolean } }>
    searchSetSettings?: (p: { enabled: boolean }) => Promise<{ success: boolean; data?: { enabled: boolean } }>
  } } }).electronAPI?.nova;

onMounted(async () => {
  try {
    const r = await searchApi()?.searchGetSettings?.();
    if (r?.success && r.data) webSearchEnabled.value = r.data.enabled === true;
  } catch { /* 无桥（单测/嵌入）时保持默认关闭 */ }
});

async function toggleWebSearch(): Promise<void> {
  const next = !webSearchEnabled.value;
  webSearchEnabled.value = next; // 乐观更新
  try {
    const r = await searchApi()?.searchSetSettings?.({ enabled: next });
    if (r?.success && r.data) webSearchEnabled.value = r.data.enabled === true;
  } catch {
    webSearchEnabled.value = !next; // 失败回滚
  }
}

/** 走 hash 而非 useRouter: ChatInput 是通用组件,不依赖 router 实例,
 *  单测与嵌入式场景都能渲染;vue-router 会监听 hashchange 完成跳转。 */
function goTool(path: string): void {
  window.location.hash = path;
}

function handleSendClick(): void {
  emit('send', inputMessageLocal.value);
}

/* ===== 附件点击入口 ===== */
const hermes = useHermesMemoryStore();
const modelRouter = useModelRouterStore();
const costBudget = useCostBudgetStore();
const fileInput = ref<HTMLInputElement | null>(null);

const routingTitle = computed(() => {
  if (!modelRouter.isAutoMode) {
    return t('chat.routingTitleManual');
  }
  return modelRouter.lastDecision?.explanation
    ?? t('chat.routingTitleAutoDefault');
});

/* ===== 【inc-87/89】两枚子开关收进弹出面板 (inc-443): 行内描述当场回答
     「这个功能是做什么的」, 预算/已用与降位门槛如实标注 ===== */
const routingOptionsVisible = ref(false);

const explorationDesc = computed(() =>
  modelRouter.explorationEnabled
    ? t('chat.exploreDescOn', {
        budget: modelRouter.explorationDailyBudget,
        used: modelRouter.explorationUsedToday,
      })
    : t('chat.exploreDescOff', { budget: modelRouter.explorationDailyBudget })
);

const evidenceDesc = computed(() => {
  const minSamples = modelRouter.evidenceDemoteMinSamples;
  const ratePercent = Math.round(modelRouter.evidenceDemoteSuccessRate * 100);
  return t('chat.evidenceDesc', { minSamples, rate: ratePercent });
});

/* ===== 成本预算 v1：状态常驻 pill（只提醒不阻断；上限在设置「成本预算」调整） ===== */
const budgetPillVisible = computed(() => costBudget.status.level !== 'disabled');
const budgetPillText = computed(() => {
  const s = costBudget.status;
  return t('chat.budgetPillText', {
    used: formatUsd(s.todayCostUsd),
    limit: formatUsd(s.dailyLimitUsd ?? 0),
  });
});
const budgetPillTitle = computed(() => {
  const s = costBudget.status;
  const used = formatUsd(s.todayCostUsd);
  const limit = formatUsd(s.dailyLimitUsd ?? 0);
  const remaining = formatUsd(s.remainingUsd ?? 0);
  if (s.level === 'exceeded') return t('costBudget.pillExceeded', { used, limit });
  if (s.level === 'warning') return t('costBudget.pillWarning', { used, limit, remaining });
  return t('costBudget.statusOk', { used, limit, remaining });
});

function onPickFiles(evt: Event): void {
  const input = evt.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  if (files.length > 0) emit('files-picked', files);
  input.value = ''; // 允许重复选择同一文件
}

/* ===== 模型箱子选择器 (inc-442: 下拉 pill → 固定圆钮 + 弹出面板 + 自定义弹窗) ===== */
const combinedModelKey = computed(() =>
  props.modelValueProvider && props.modelValueModel
    ? `${props.modelValueProvider}::${props.modelValueModel}`
    : ''
);

const modelPickerVisible = ref(false);
const customDialogVisible = ref(false);

/** 有模型可展示的供应商 — 空供应商不进面板, 全空时面板给空态占位 */
const pickerProviders = computed(() =>
  props.enabledProviders.filter(p => p.models.length > 0)
);
const hasAnyModel = computed(() => pickerProviders.value.length > 0);

/** 箱子按钮 title: 自动路由如实说明 / 已选时显示「供应商 · 模型」/ 未选提示选择 */
const modelBoxTitle = computed(() => {
  if (modelRouter.isAutoMode) return t('chat.modelBoxAutoTitle');
  if (!props.modelValueProvider || !props.modelValueModel) return t('chat.selectModel');
  const p = props.enabledProviders.find(x => x.id === props.modelValueProvider);
  const m = p?.models.find(x => x.id === props.modelValueModel);
  return [p?.name, m?.name].filter(Boolean).join(' · ') || t('chat.selectModel');
});

/** 面板行点击 = 旧下拉 onChange 的等价链路: 跨供应商先走 provider-change
 *  (父组件清空并自动选默认模型), 最后写入用户点选的模型(末写为准) */
function pickModel(pid: string, mid: string): void {
  if (pid !== props.modelValueProvider) {
    emit('update:modelValueProvider', pid);
    emit('provider-change', pid);
  }
  currentModelId.value = mid;
  modelPickerVisible.value = false;
}

function openCustomDialog(): void {
  modelPickerVisible.value = false;
  customDialogVisible.value = true;
}

/** 自定义模型保存成功: 立刻选中它的首个模型 — 用户加模型就是为了用它 */
function onCustomModelSaved(provider: ProviderConfig): void {
  const first = provider.models[0];
  if (!first) return;
  emit('update:modelValueProvider', provider.id);
  emit('provider-change', provider.id);
  currentModelId.value = first.id;
}
</script>

<style lang="scss" scoped>
/* 【排版参考 WorkBuddy/DeepSeek】输入区 = 一张圆角卡片:
   无边框 textarea 在上, 工具栏(模型 pill / 执行模式 / 圆形发送键)内嵌在下 */
.input-area {
  /* 纸墨方向: 输入卡片与消息列同宽(844px)居中 —— 窄屏保留 12px 侧距,
     宽屏收拢成阅读栏, 与 .messages-list 对齐。 */
  width: calc(100% - var(--space-3) * 2);
  max-width: 844px;
  margin: 0 auto var(--space-3);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-xl);
  background: var(--bg-elevated);
  padding: var(--space-sm) var(--space-3);

  /* textarea 去边框去底色 — 成为卡片的一部分而不是嵌套的框 */
  :deep(.el-textarea__inner) {
    background: transparent;
    border: none;
    box-shadow: none;
    padding: 8px 4px;
    resize: none;
    font-size: var(--font-size-body);
    color: var(--fg-primary);
  }

  /* 【inc-451G2】EP hover/focus 内阴影环 ((0,2,0)) 已被上方 scoped 规则
     (.input-area[data-v] .el-textarea__inner (0,3,0)) 压制; 此处补显式
     :hover/:focus 覆盖作第二道防线, 替代旧 !important (inc-450F 裁决) */
  :deep(.el-textarea__inner:hover),
  :deep(.el-textarea__inner:focus) {
    box-shadow: none;
  }
}

/* 工具栏: 左 = 能力组(附件/搜索/语音/路由/模型箱子), 右 = 运行态组。
   右组整体包进 .toolbar-right: 容器变窄时整组沉到下一行右侧,
   发送键不再被 nowrap 溢出推出卡片外(inc-205)。 */
.input-toolbar {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  row-gap: var(--space-sm);
  /* 【inc-442】模型选择器退化成固定 32px 箱子按钮后单行宽度预算大幅富余
     (能力组 ~200px + 箱子 32px + 右组 ~275px vs 内宽 818px); 仍保留 wrap 作
     极窄窗口兜底 —— 折行只发生在组边界, 组内永远 nowrap, 不再组内重叠 */
  flex-wrap: wrap;
  margin-top: var(--space-xs);
}

/* 【inc-442】能力组: 圆钮与路由 pill 固定尺寸、整体 nowrap 且禁止收缩 ——
   旧实现 min-width:0 让组在窄宽度下缩到内容以下, nowrap 子控件溢出盒子
   压在相邻选择器上(实测 29px 重叠)。现在组永不收缩, 宽度不足时由外层
   wrap 在组边界整体折行兜底, 组内控件零重叠。 */
.toolbar-group {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  flex-wrap: nowrap;
  flex-shrink: 0;
}

/* 运行态组(发丝线/记忆/执行模式/发送): margin-left auto 贴右缘 — 视觉上
   是一个完整的右簇, 而不是散落的 pill; 上下文仪表 inc-420 上移至 .chat-top */
.toolbar-right {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  margin-left: auto;
  /* 【inc-420】回归单行: 内容宽 + margin-left auto 贴右缘;
     运行态组不再恒占独立行(合并选择器 + 仪表上移腾出了宽度预算) */
  justify-content: flex-end;
  flex-shrink: 0;
}

/* 工具栏语义分组线: 左侧是能力组, 右侧是运行态组; 16px 发丝线居中显形,
   让一排 pill 有分组层次而非平铺 */
.toolbar-divider {
  width: 1px;
  height: 16px;
  background: var(--border-base);
  margin: 0 2px 0 6px;
  flex-shrink: 0;
}

/* 【inc-442】模型箱子按钮: 已选模型时轻 accent 描边 —— 工具栏里一眼认出
   「这里管模型」; 自动路由禁用态不显示选中色, 避免误导 */
.model-box-btn.is-current:not(.is-disabled) {
  color: var(--accent-base);
  border-color: var(--accent-soft);
}

/* 【inc-442】模型选择面板: 与工具栏 pill 同一家族语言 —— 透明底/发丝描边/
   小字号; 供应商名做分组小标, 当前模型 accent 色 + 对勾, 一眼可辨选中态 */
.model-picker {
  display: flex;
  flex-direction: column;
  font-size: var(--font-size-callout);

  .model-picker-title {
    padding: 10px 12px 6px;
    font-size: var(--font-size-caption-1);
    color: var(--fg-tertiary);
  }

  .model-picker-list {
    max-height: 296px;
    overflow-y: auto;
    padding: 0 6px 6px;
  }

  .model-picker-group + .model-picker-group {
    margin-top: 4px;
  }

  .model-picker-group-name {
    padding: 6px 8px 2px;
    font-size: var(--font-size-caption-2);
    color: var(--fg-tertiary);
  }

  .model-picker-item {
    appearance: none;
    font-family: inherit;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    height: 32px;
    padding: 0 8px;
    border: none;
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--fg-primary);
    font-size: var(--font-size-callout);
    text-align: left;
    cursor: pointer;
    transition: background var(--duration-fast) var(--ease-standard);

    &:hover {
      background: var(--bg-hover);
    }

    &.is-current {
      color: var(--accent-base);
    }
  }

  .model-picker-item-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .model-picker-item-check {
    flex-shrink: 0;
    font-size: var(--icon-size-sm);
  }

  .model-picker-empty {
    padding: 20px 12px;
    text-align: center;
    font-size: var(--font-size-caption-1);
    color: var(--fg-tertiary);
  }

  .model-picker-add {
    appearance: none;
    font-family: inherit;
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    height: 38px;
    padding: 0 12px;
    border: none;
    border-top: 1px solid var(--border-base);
    background: transparent;
    color: var(--fg-secondary);
    font-size: var(--font-size-caption-1);
    cursor: pointer;
    transition: color var(--duration-fast) var(--ease-standard),
      background var(--duration-fast) var(--ease-standard);

    .el-icon {
      margin-right: 0;
    }

    &:hover {
      color: var(--accent-base);
      background: var(--bg-hover);
    }
  }
}

/* 附件 + 按钮 / 输入能力按钮: 与发送键同款圆形语言, 次要态(非 accent 实心) */
/* 【inc-443】自动路由子开关入口圆钮: 与模型箱子同款 32px 圆语言;
   任一子开关开启时轻 accent 描边, 状态一眼可辨 */
.routing-options-btn {
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px solid var(--border-base);
  border-radius: 50%;
  background: var(--bg-hover);
  color: var(--fg-secondary);
  cursor: pointer;
  transition: color var(--duration-fast) var(--ease-standard),
    border-color var(--duration-fast) var(--ease-standard),
    background var(--duration-fast) var(--ease-standard);

  &:hover {
    background: var(--accent-soft);
    border-color: var(--accent-base);
    color: var(--accent-base);
  }

  &.is-active {
    color: var(--accent-base);
    border-color: var(--accent-soft);
  }

  .el-icon {
    margin-right: 0;
  }
}

/* 【inc-443】自动路由选项面板: 每枚开关一行 —— 名称 + 启停点 + 一句话含义,
   回答「这个功能是做什么的」, 不再让用户对着「探索/证据」两个字猜 */
.routing-options {
  display: flex;
  flex-direction: column;
  font-size: var(--font-size-callout);

  .routing-options-title {
    padding: 10px 12px 6px;
    font-size: var(--font-size-caption-1);
    color: var(--fg-tertiary);
  }

  .routing-option-row {
    appearance: none;
    font-family: inherit;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
    width: 100%;
    padding: 8px 12px;
    border: none;
    border-radius: var(--radius-md);
    background: transparent;
    text-align: left;
    cursor: pointer;
    transition: background var(--duration-fast) var(--ease-standard);

    &:hover {
      background: var(--bg-hover);
    }
  }

  .routing-option-head {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
  }

  .pill-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--fg-quaternary);
    flex-shrink: 0;
    transition: background var(--duration-fast) var(--ease-standard);
  }

  .routing-option-label {
    font-size: var(--font-size-callout);
    font-weight: 500;
    color: var(--fg-primary);
  }

  .routing-option-state {
    margin-left: auto;
    font-size: var(--font-size-caption-2);
    color: var(--fg-tertiary);
  }

  .routing-option-row.is-on {
    .routing-option-label,
    .routing-option-state {
      color: var(--accent-base);
    }

    .pill-dot {
      background: var(--accent-base);
    }
  }

  .routing-option-desc {
    font-size: var(--font-size-caption-1);
    line-height: 1.5;
    color: var(--fg-secondary);
  }

  .routing-options-decision {
    margin: 4px 6px 6px;
    padding: 8px 10px 0;
    border-top: 1px solid var(--border-base);
    font-size: var(--font-size-caption-1);
    line-height: 1.5;
    color: var(--fg-secondary);
  }
}

.attach-btn,
.input-tool-btn {
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  background: var(--bg-hover);
  border-color: var(--border-base);
  color: var(--fg-secondary);

  /* 全局规则给 .el-button .el-icon 加了 margin-right:4px(为文字按钮排版),
     icon-only 圆钮会被推离圆心 — 圆钮一律归零 */
  .el-icon {
    margin-right: 0;
  }

  &:hover {
    background: var(--accent-soft);
    border-color: var(--accent-base);
    color: var(--accent-base);
  }
}

/* 联网搜索开启态：实心高亮，状态一眼可见（对齐其它产品搜索开关） */
.input-tool-btn.is-active {
  background: var(--accent-base);
  border-color: var(--accent-base);
  color: var(--bg-base);
  &:hover { opacity: 0.85; }
}

/* 记忆 / 路由开关 pill: 状态常驻可见 — 点=启用, 灰=关闭 */
.memory-pill,
.routing-pill {
  appearance: none;
  font-family: inherit;
  font-size: var(--font-size-caption-1);
  line-height: 18px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 12px;
  border-radius: var(--radius-pill);
  cursor: pointer;
  background: transparent;
  border: 1px solid var(--border-base);
  color: var(--fg-tertiary);
  flex-shrink: 0;
  white-space: nowrap;
  transition: color var(--duration-fast) var(--ease-standard),
    border-color var(--duration-fast) var(--ease-standard);

  .pill-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--fg-quaternary);
    transition: background var(--duration-fast) var(--ease-standard);
  }

  &.is-on {
    color: var(--accent-base);
    border-color: var(--accent-soft);

    .pill-dot {
      background: var(--accent-base);
    }
  }

  &:hover {
    border-color: var(--accent-base);
  }
}

.routing-pill .el-icon {
  margin-right: 0;
}

/* 预算 pill：状态常驻可见 — 接近=琥珀, 到达=红; 不可点(上限在设置「成本预算」调整) */
.budget-pill {
  appearance: none;
  font-family: inherit;
  font-size: var(--font-size-caption-1);
  line-height: 18px;
  display: inline-flex;
  align-items: center;
  height: 28px;
  padding: 0 12px;
  border-radius: var(--radius-pill);
  background: transparent;
  border: 1px solid var(--border-base);
  color: var(--fg-tertiary);
  flex-shrink: 0;
  white-space: nowrap;
  cursor: default;

  &.is-warning {
    color: var(--el-color-warning);
    border-color: var(--el-color-warning-light-5);
  }

  &.is-exceeded {
    color: var(--el-color-danger);
    border-color: var(--el-color-danger-light-5);
  }
}

.quoted-message-preview {
  margin-bottom: 8px;
  padding: 8px 12px;
  background: var(--bg-hover);
  border-left: 3px solid var(--accent-base);
  border-radius: var(--radius-xs);

  .quoted-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 4px;

    .quoted-label {
      font-size: var(--font-size-caption-2);
      color: var(--fg-secondary);
      font-weight: 500;
    }
  }

  .quoted-content {
    font-size: var(--font-size-caption-1);
    color: var(--fg-secondary);
    line-height: 1.5;
  }
}

.input-row {
  display: block;
}

/* 【设计审计】发送键统一到品牌 accent 家族(圆形 icon 键):
   - 启用态: accent-base 底 + accent-fg 图标(暗色主题=亮青底深色图标)
   - 禁用态: 退成 accent-soft 暗表面 + 灰图标
   - 微交互: hover 轻抬 / active 按压 scale, 状态切换 150ms 过渡 */
.send-btn {
  width: 40px;
  height: 40px;
  flex-shrink: 0;
  transition: background var(--duration-fast) var(--ease-standard),
    color var(--duration-fast) var(--ease-standard),
    transform var(--duration-fast) var(--ease-standard);

  &:hover:not(.is-disabled) {
    transform: scale(1.06);
  }
  &:active:not(.is-disabled) {
    transform: scale(0.94);
  }

  /* icon-only 圆钮: 归零全局 margin-right, 否则图标偏离圆心 */
  .el-icon {
    margin-right: 0;
  }
  &.el-button--primary:not(.is-disabled) {
    background: var(--accent-base);
    border-color: var(--accent-base);
    color: var(--accent-fg);

    &:hover,
    &:focus {
      background: var(--accent-hover);
      border-color: var(--accent-hover);
      color: var(--accent-fg);
    }
    &:active {
      background: var(--accent-base);
      border-color: var(--accent-base);
      color: var(--accent-fg);
    }
  }

  &.el-button--primary.is-disabled {
    background: var(--accent-soft);
    border-color: var(--accent-soft);
    color: var(--el-text-color-disabled);
  }
}
</style>

<style lang="scss">
/* 【inc-442】模型箱子弹出面板外壳: el-popover teleport 到 body,
   popper 根节点样式必须全局写; 面板内部结构样式在上方 scoped 块 */
.model-box-popper.el-popover.el-popper,
.routing-options-popper.el-popover.el-popper {
  padding: 0;
  background: var(--bg-elevated);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
  box-shadow: 0 12px 32px rgb(0 0 0 / 12%);
  color: var(--fg-primary);
}
</style>
