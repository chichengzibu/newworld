<template>
  <div class="settings-page">
    <div class="page-header">
      <div class="page-header-left">
        <h1 class="page-title">{{ headerTitle }}</h1>
        <!-- inc-435: 页头 desc 层, 对齐已批准效果图 panel-head 两行结构;
             inc-465: 深链配置路由页头跟随模块身份, 不再复用「系统设置」 -->
        <p class="page-desc">{{ headerDesc }}</p>
      </div>
    </div>

    <div class="settings-layout">
      <nav class="settings-nav" role="tablist" :aria-label="t('settings.title')">
        <!-- 纸墨方向 IA(变体1「分组」): 侧栏按语义分簇, 组内顺序即键盘遍历顺序。
             按钮契约不变: settings-tab-${key} id / role=tab / aria / 方向键焦点切换。 -->
        <template v-for="group in navGroups" :key="group.id">
          <div class="settings-nav__group" role="group" :aria-label="group.title" :data-group="group.id">
            <div class="settings-nav__group-label" aria-hidden="true">{{ group.title }}</div>
            <button
              v-for="tab in group.tabs"
              :key="tab.key"
          type="button"
          role="tab"
          :id="`settings-tab-${tab.key}`"
          :aria-selected="activeTab === tab.key"
          :aria-controls="`settings-panel-${tab.key}`"
          :tabindex="activeTab === tab.key ? 0 : -1"
          :class="['settings-nav__btn', { 'is-active': activeTab === tab.key }]"
          @click="activeTab = tab.key"
          @keydown.up.prevent="focusSiblingTab(-1)"
          @keydown.down.prevent="focusSiblingTab(1)"
        >
          <span class="settings-nav__label">{{ tab.label }}</span>
          <span v-if="tab.count" class="settings-nav__count">{{ tab.count }}</span>
            <span v-if="tab.badge" class="settings-nav__tag">{{ tab.badge }}</span>
            </button>
          </div>

          <!-- v4.7: 设置升级为「配置容器」。此前模型/IM/权限/远程/账号散落在 rail、
               更多菜单与命令面板三处,用户不知道去哪配。现在统一从设置页进入。
               纸墨方向 IA: 配置中心入口挂在「连接器」组之后(同属外部系统接入)。 -->
          <div
            v-if="group.id === 'connect'"
            class="settings-config-nav"
          role="group"
          :aria-label="t('settings.configNavTitle')"
          data-testid="settings-config-nav"
        >
          <div class="settings-config-nav__title">{{ t('settings.configNavTitle') }}</div>
          <div class="settings-config-nav__desc">{{ t('settings.configNavDesc') }}</div>
          <!-- v4.9：不再是整页跳转 —— 点击在右侧面板内切换（保留 href 兼容深链与既有测试） -->
          <a
            v-for="link in SETTINGS_LINKS"
            :key="link.path"
            :class="['settings-link', { 'is-active': activeTab === link.path }]"
            :href="`#${link.path}`"
            :title="t(link.descKey)"
            :data-path="link.path"
            :aria-current="activeTab === link.path ? 'page' : undefined"
            @click.prevent="selectConfig(link.path)"
          >
            <el-icon class="settings-link__icon" :size="15" aria-hidden="true">
              <component :is="link.icon" />
            </el-icon>
            <span class="settings-link__body">
              <span class="settings-link__title">{{ t(link.titleKey) }}</span>
              <span class="settings-link__desc">{{ t(link.descKey) }}</span>
            </span>
          </a>
        </div>
        </template>
      </nav>

      <div class="settings-panels">
        <!-- v4.9：配置中心四项内嵌面板 —— 左侧选栏保留，右侧切换，不再整页跳转。
             必须是 .settings-panels 的直接子级（与其它 panel 同级），否则会被
             某个 v-show=false 的 panel 包住而整体 display:none。 -->
        <div
          v-if="embeddedConfigPath"
          :id="`settings-panel-${embeddedConfigPath}`"
          class="settings-panel settings-panel--embedded"
          role="tabpanel"
        >
          <KeepAlive>
            <component :is="embeddedConfigComponent" :key="embeddedConfigPath" embedded />
          </KeepAlive>
        </div>
        <div
          v-show="activeTab === 'basic'"
          id="settings-panel-basic"
          class="settings-panel"
          role="tabpanel"
          aria-labelledby="settings-tab-basic"
        >
          <div class="tab-content">
            <div class="settings-h">
              <h2>{{ t('settings.basicTitle') }}</h2>
              <div class="settings-h__desc">
                New World v{{ appVersion || appStore.version }} · {{ t('settings.configNavDesc') }}
              </div>
            </div>

            <section class="settings-section" id="settings-sec-general">
              <div class="setting-row" id="settings-row-autostart">
                <div>
                  <div class="setting-label">{{ t('settings.autostartLabel') }}</div>
                  <div class="setting-desc">{{ t('settings.autostartDesc') }}</div>
                </div>
                <button
                  class="toggle"
                  :class="{ on: autostart }"
                  :aria-pressed="autostart"
                  :aria-label="t('settings.autostartLabel')"
                  @click="handleAutostartChange(!autostart)"
                />
              </div>
              <!-- inc-373: 安全模式请求状态可见面 —— 挂起的一次性请求可观测(pisper staleSentinel 询问界面先例 + StackDock getLaunchInfo 状态透出先例; 与 inc-372 取消面成对) -->
              <div v-if="safeModeRequestPending" class="setting-row">
                <div>
                  <div class="setting-label">{{ t('settings.safeModeRequestPendingLabel') }}</div>
                  <div class="setting-desc">{{ t('settings.safeModeRequestPendingDesc') }}</div>
                  <div v-if="safeModeRequestReason" class="setting-desc">{{ t('settings.safeModeRequestPendingReason', { reason: safeModeRequestReason }) }}</div>
                </div>
              </div>
              <!-- inc-352: 恢复模式路径接线 —— 设置页「重启到安全模式」(requestSafeMode 一次性请求 + relaunch, 下次启动 beginBoot 消费) -->
              <div class="setting-row" id="settings-row-safe-mode">
                <div>
                  <div class="setting-label">{{ t('settings.safeModeRestartLabel') }}</div>
                  <div class="setting-desc">{{ t('settings.safeModeRestartDesc') }}</div>
                </div>
                <div style="display: flex; gap: 8px;">
                  <el-button size="small" :loading="safeModeRestarting" @click="handleSafeModeRestart">
                    {{ t('settings.safeModeRestartAction') }}
                  </el-button>
                  <el-button size="small" :loading="safeModeCanceling" @click="handleSafeModeCancel">
                    {{ t('settings.safeModeCancelAction') }}
                  </el-button>
                </div>
              </div>

              <div class="setting-row" id="settings-row-show-thinking">
                <div>
                  <div class="setting-label">{{ t('settings.showThinkingLabel') }}</div>
                  <div class="setting-desc">{{ t('settings.showThinkingDesc') }}</div>
                </div>
                <button
                  class="toggle"
                  :class="{ on: showThinking }"
                  :aria-pressed="showThinking"
                  :aria-label="t('settings.showThinkingLabel')"
                  @click="handleShowThinkingChange(!showThinking)"
                />
              </div>

              <div class="setting-row" id="settings-row-theme">
                <div>
                  <div class="setting-label">{{ t('settings.themeLabel') }}</div>
                  <div class="setting-desc">{{ t('settings.themeDesc') }}</div>
                </div>
                <div class="radio-group">
                  <button
                    v-for="opt in themeOptions"
                    :key="opt.value"
                    :class="['radio', { active: selectedTheme === opt.value }]"
                    :aria-pressed="selectedTheme === opt.value"
                    @click="handleThemeChange(opt.value)"
                  >
{{ opt.label }}
</button>
                </div>
              </div>

              <div class="setting-row" id="settings-row-default-model">
                <div>
                  <div class="setting-label">{{ t('settings.defaultModelLabel') }}</div>
                  <div class="setting-desc">{{ t('settings.defaultModelDesc') }}</div>
                </div>
                <select
                  class="select-input"
                  :value="defaultModelId"
                  @change="(e: Event) => defaultModelId = (e.target as HTMLSelectElement).value"
                >
                  <option v-if="modelsStore.providers.length === 0" value="">{{ t('settings.noModel') }}</option>
                  <optgroup
                    v-for="provider in modelsStore.providers"
                    :key="provider.id"
                    :label="provider.name"
                  >
                    <option
                      v-for="model in provider.models"
                      :key="model.id"
                      :value="`${provider.id}::${model.id}`"
                    >
{{ model.name }}
</option>
                  </optgroup>
                </select>
              </div>

              <div class="setting-row" id="settings-row-language">
                <div>
                  <div class="setting-label">{{ t('settings.languageLabel') }}</div>
                  <div class="setting-desc">{{ t('settings.languageDesc') }}</div>
                </div>
                <div class="radio-group">
                  <button
                    v-for="opt in languageOptions"
                    :key="opt.value"
                    :class="['radio', { active: currentLocale === opt.value }]"
                    :aria-pressed="currentLocale === opt.value"
                    @click="handleLanguageChange(opt.value)"
                  >
{{ opt.label }}
</button>
                </div>
              </div>

              <div class="setting-row" id="settings-row-always-on-top">
                <div>
                  <div class="setting-label">{{ t('settings.windowAlwaysOnTopLabel') }}</div>
                  <div class="setting-desc">{{ t('settings.windowAlwaysOnTopDesc') }}</div>
                </div>
                <button
                  class="toggle"
                  :class="{ on: alwaysOnTop }"
                  :aria-pressed="alwaysOnTop"
                  :aria-label="t('settings.windowAlwaysOnTopLabel')"
                  @click="handleAlwaysOnTopChange(!alwaysOnTop)"
                />
              </div>

              <div class="setting-row" id="settings-row-edge-hide">
                <div>
                  <div class="setting-label">{{ t('settings.windowEdgeHideLabel') }}</div>
                  <div class="setting-desc">{{ t('settings.windowEdgeHideDesc') }}</div>
                </div>
                <button
                  class="toggle"
                  :class="{ on: edgeHide }"
                  :aria-pressed="edgeHide"
                  :aria-label="t('settings.windowEdgeHideLabel')"
                  @click="handleEdgeHideChange(!edgeHide)"
                />
              </div>

              <!-- inc-168: 网关访问令牌 —— 外部工具经本机网关(OpenClaw HTTP)接入时的鉴权凭据。
                   gateway:auth-token IPC 面此前齐备但产品端零消费,401 guidance 又指向磁盘
                   密文文件,外部集成方无从取得令牌;此处给一条诚实可达路径(默认掩码/显式显示/显式复制)。 -->
              <div class="setting-row setting-row--column gateway-token-row">
                <div class="setting-row-head" id="settings-row-gateway-token">
                  <div>
                    <div class="setting-label">{{ t('settings.gatewayTokenLabel') }}</div>
                    <div class="setting-desc">{{ t('settings.gatewayTokenDesc') }}</div>
                  </div>
                  <div v-if="gatewayTokenStatus === 'ready'" class="gateway-token-actions">
                    <button
                      type="button"
                      class="btn-secondary"
                      :aria-pressed="gatewayTokenRevealed"
                      @click="toggleGatewayTokenReveal"
                    >
                      {{ gatewayTokenRevealed ? t('settings.gatewayTokenHide') : t('settings.gatewayTokenShow') }}
                    </button>
                    <button type="button" class="btn-secondary" @click="handleCopyGatewayToken">
                      {{ gatewayTokenCopied ? t('settings.gatewayTokenCopied') : t('settings.gatewayTokenCopy') }}
                    </button>
                  </div>
                </div>
                <div v-if="gatewayTokenStatus === 'ready'" class="gateway-token-value">
                  <code>{{ gatewayTokenRevealed ? gatewayTokenValue : gatewayTokenMasked }}</code>
                </div>
                <div v-else-if="gatewayTokenStatus === 'disabled'" class="setting-desc">
                  {{ t('settings.gatewayTokenDisabled') }}
                </div>
                <div v-else-if="gatewayTokenStatus === 'error'" class="setting-desc gateway-token-error">
                  {{ gatewayTokenErrorMessage || t('settings.gatewayTokenLoadFailed') }}
                </div>
                <div v-else class="setting-desc">{{ t('settings.gatewayTokenLoading') }}</div>
                <div class="gateway-token-note">{{ t('settings.gatewayTokenSecurityNote') }}</div>
              </div>
            </section>

            <!-- M4.9 Codex 式双闸门：沙箱档位 + 自动审查 -->
            <div class="settings-h" style="margin-top: var(--space-md)">
              <h2>{{ t('settingsPanels.view.secSecurity') }}</h2>
              <div class="settings-h__desc">
                {{ t('settingsPanels.view.secSecurityDesc') }}
              </div>
            </div>

            <section class="settings-section" id="settings-sec-security">
              <div class="setting-row" id="settings-row-sandbox-tier">
                <div>
                  <div class="setting-label">{{ t('settingsPanels.view.sandboxTier') }}</div>
                  <div class="setting-desc">{{ sandboxTierDesc }}</div>
                </div>
                <div class="radio-group">
                  <button
                    v-for="opt in sandboxTierOptions"
                    :key="opt.value"
                    :class="['radio', { active: sandboxTier === opt.value }]"
                    :aria-pressed="sandboxTier === opt.value"
                    @click="handleSandboxTierChange(opt.value)"
                  >
                    {{ opt.label }}
                  </button>
                </div>
              </div>

              <div class="setting-row" id="settings-row-auto-review">
                <div>
                  <div class="setting-label">{{ t('settingsPanels.view.autoReview') }}</div>
                  <div class="setting-desc">
                    {{ t('settingsPanels.view.autoReviewDesc') }}
                  </div>
                </div>
                <el-switch
                  :model-value="autoReviewEnabled"
                  @change="(v: unknown) => handleAutoReviewChange(Boolean(v))"
                />
              </div>

              <div class="setting-row setting-row--column">
                <div class="setting-row-head" id="settings-row-network-attribution">
                  <div>
                    <div class="setting-label">{{ t('settingsPanels.view.networkAttr') }}</div>
                    <div class="setting-desc">
                      {{ t('settingsPanels.view.networkAttrDesc1') }} <strong>{{ t('settingsPanels.view.networkAttrStrong') }}</strong>{{ t('settingsPanels.view.networkAttrDesc2') }}
                    </div>
                  </div>
                  <el-switch
                    :model-value="networkAttributionEnabled"
                    @change="(v: unknown) => handleNetworkAttributionChange(Boolean(v))"
                  />
                </div>

                <!-- 能力边界必须明示：不能让用户以为开了就等于"网络被管住了" -->
                <div class="network-attr-note">
                  <div class="network-attr-note__title">{{ t('settingsPanels.view.networkAttrTitle') }}</div>
                  <ul class="network-attr-note__list">
                    <li>{{ t('settingsPanels.view.networkAttrLi1') }}</li>
                    <li>{{ t('settingsPanels.view.networkAttrLi2a') }}<code>--noproxy</code>{{ t('settingsPanels.view.networkAttrLi2b') }}</li>
                    <li>{{ t('settingsPanels.view.networkAttrLi3a') }}<strong>{{ t('settingsPanels.view.networkAttrLi3Strong') }}</strong></li>
                  </ul>
                  <div v-if="networkAttributionRunning" class="network-attr-note__status">
                    {{ t('settingsPanels.view.networkAttrRunning', { port: networkAttributionPort }) }}
                  </div>
                  <div v-else-if="networkAttributionEnabled" class="network-attr-note__pending">
                    {{ t('settingsPanels.view.networkAttrPending') }}
                  </div>
                </div>
              </div>

              <div class="setting-row setting-row--column">
                <div class="setting-row-head" id="settings-row-web-fetch-private">
                  <div>
                    <div class="setting-label">{{ t('settingsPanels.view.webFetch') }}</div>
                    <div class="setting-desc">
                      {{ t('settingsPanels.view.webFetchDesc') }}
                    </div>
                  </div>
                  <el-switch
                    :model-value="allowPrivate"
                    @change="(v: unknown) => handleWebFetchAllowPrivateChange(Boolean(v))"
                  />
                </div>

                <!-- 安全放松开关的边界必须明示(同网络请求记录的能力边界纪律) -->
                <div class="network-attr-note">
                  <div class="network-attr-note__title">{{ t('settingsPanels.view.webFetchTitle') }}</div>
                  <ul class="network-attr-note__list">
                    <li>{{ t('settingsPanels.view.webFetchLi1') }}</li>
                    <li>{{ t('settingsPanels.view.webFetchLi2') }}</li>
                    <li>{{ t('settingsPanels.view.webFetchLi3') }}</li>
                  </ul>
                </div>
              </div>

              <div class="setting-row setting-row--column">
                <div class="setting-row-head" id="settings-row-workspace-dirs">
                  <div>
                    <div class="setting-label">{{ t('settingsPanels.view.workdir') }}</div>
                    <div class="setting-desc">
                      {{ t('settingsPanels.view.workdirDesc') }}
                    </div>
                  </div>
                  <button class="workspace-dirs-pick" @click="handlePickWorkspaceDir">{{ t('settingsPanels.view.pickDir') }}</button>
                </div>

                <div class="workspace-dirs-list">
                  <div v-if="workspaceDirs.length === 0" class="workspace-dirs-empty">
                    {{ t('settingsPanels.view.workdirEmpty') }}<code>{{ defaultProjectDir || t('settingsPanels.view.builtinDir') }}</code>
                  </div>
                  <div
                    v-for="(dir, i) in workspaceDirs"
                    :key="dir"
                    class="workspace-dir-item"
                  >
                    <span class="workspace-dir-path" :title="dir">{{ dir }}</span>
                    <button class="workspace-dir-remove" :aria-label="t('settingsPanels.view.removeAria', { dir })" @click="handleRemoveWorkspaceDir(i)">{{ t('settingsPanels.view.remove') }}</button>
                  </div>
                </div>
                <div v-if="workspaceDirsError" class="workspace-dirs-error">{{ workspaceDirsError }}</div>
                <div v-if="workspaceDirsSaved" class="workspace-dirs-saved">{{ t('settingsPanels.view.saved') }}</div>
              </div>
            </section>

            <!-- 预算守卫 v1：日上限 + 接近/到达提醒（只提醒不阻断） -->
            <div class="settings-h" style="margin-top: var(--space-md)">
              <h2>{{ t('settingsPanels.view.secBudget') }}</h2>
              <div class="settings-h__desc">{{ t('settingsPanels.view.budgetDesc') }}</div>
            </div>

            <section class="settings-section" id="settings-sec-budget">
              <div class="setting-row" id="settings-row-budget-limit">
                <div>
                  <div class="setting-label">{{ t('settingsPanels.view.budgetLimit') }}</div>
                  <div class="setting-desc">{{ t('settingsPanels.view.budgetLimitDesc') }}</div>
                </div>
                <div class="budget-limit-control">
                  <el-input-number
                    :model-value="costBudget.dailyLimitUsd ?? undefined"
                    :min="0"
                    :step="1"
                    :precision="2"
                    controls-position="right"
                    @change="(v: unknown) => handleBudgetLimitChange(v)"
                  />
                  <el-button v-if="costBudget.dailyLimitUsd !== null" size="small" text @click="handleBudgetDisable">{{ t('settingsPanels.view.disable') }}</el-button>
                </div>
              </div>

              <div class="setting-row" id="settings-row-budget-status">
                <div>
                  <div class="setting-label">{{ t('settingsPanels.view.budgetToday') }}</div>
                  <div class="setting-desc">{{ budgetStatusText }}</div>
                </div>
                <el-button size="small" text @click="refreshBudgetStatus">{{ t('settingsPanels.view.refresh') }}</el-button>
              </div>
            </section>

            <div class="settings-h" style="margin-top: var(--space-md)">
              <h2>{{ t('settings.shortcut') }}</h2>
              <div class="settings-h__desc">{{ t('settings.shortcutTip') }}</div>
            </div>

            <section class="settings-section" id="settings-sec-shortcuts">
              <div class="setting-row" id="settings-row-global-shortcut">
                <div>
                  <div class="setting-label">{{ t('settings.globalShortcut') }}</div>
                  <div class="setting-desc">{{ shortcutConfig.toggle }}</div>
                </div>
                <div class="shortcut-actions">
                  <ShortcutRecorder
                    v-model="shortcutConfig.toggle"
                    default-accelerator="Ctrl+Alt+P"
                  />
                  <button class="btn-secondary" @click="resetShortcutConfig">
                    {{ t('settings.resetShortcut') }}
                  </button>
                </div>
              </div>
              <div class="setting-row" id="settings-row-feedback">
                <div>
                  <div class="setting-label">{{ t('settings.feedback') }}</div>
                  <div class="setting-desc">{{ t('settings.openFeedback') }}</div>
                </div>
                <button class="btn-secondary" @click="showFeedbackModal = true">
                  {{ t('settings.openFeedback') }}
                </button>
              </div>
            </section>

            <!-- 【inc-430】回退与分叉: 撤销窗口 + 回退前二次确认(行级锚点供 settingsCatalog 深链检索) -->
            <div class="settings-h" style="margin-top: var(--space-md)">
              <h2>{{ t('catalog.section.rewind') }}</h2>
              <div class="settings-h__desc">{{ t('settings.rewindSectionDesc') }}</div>
            </div>

            <section class="settings-section" id="settings-sec-rewind">
              <div class="setting-row" id="settings-row-rewind-undo-seconds">
                <div>
                  <div class="setting-label">{{ t('catalog.row.rewind-undo-seconds') }}</div>
                  <div class="setting-desc">{{ t('settings.rewindUndoSecondsDesc') }}</div>
                </div>
                <el-input-number
                  :model-value="chatStore.settings.rewindUndoSeconds ?? 10"
                  :min="0"
                  :max="60"
                  :step="5"
                  controls-position="right"
                  @change="(v: unknown) => handleRewindUndoSecondsChange(v)"
                />
              </div>
              <div class="setting-row" id="settings-row-rewind-confirm">
                <div>
                  <div class="setting-label">{{ t('catalog.row.rewind-confirm') }}</div>
                  <div class="setting-desc">{{ t('settings.rewindConfirmDesc') }}</div>
                </div>
                <button
                  class="toggle"
                  :class="{ on: rewindConfirmOn }"
                  :aria-pressed="rewindConfirmOn"
                  :aria-label="t('catalog.row.rewind-confirm')"
                  @click="handleRewindConfirmChange(!rewindConfirmOn)"
                />
              </div>
            </section>
          </div>
        </div>

        <div
          v-show="activeTab === 'models'"
          id="settings-panel-models"
          class="settings-panel"
          role="tabpanel"
          aria-labelledby="settings-tab-models"
        >
          <div class="tab-content">
            <!-- v4.14 视觉模型配置：screen / 浏览器截图理解用；走通用 config IPC -->
            <div class="vision-config">
              <div class="vision-config__head">{{ t('models.visionTitle') }}</div>
              <div class="vision-config__desc">{{ t('models.visionDesc') }}</div>
              <div class="vision-config__row">
                <el-select v-model="visionProvider" :placeholder="t('models.visionProvider')" style="width: 200px">
                  <el-option :label="t('models.visionProviderNone')" value="" />
                  <el-option v-for="p in visionProviderOptions" :key="p.value" :label="p.label" :value="p.value" />
                </el-select>
                <el-input v-model="visionModel" :placeholder="t('models.visionModelPlaceholder')" style="width: 260px" />
                <el-button @click="saveVisionSettings">{{ t('common.save') }}</el-button>
              </div>
            </div>

            <!-- inc-343 入站语音转写配置：OpenAI 兼容转写面；走通用 config IPC -->
            <div class="vision-config">
              <div class="vision-config__head">{{ t('models.audioTitle') }}</div>
              <div class="vision-config__desc">{{ t('models.audioDesc') }}</div>
              <div class="vision-config__row">
                <el-select v-model="audioProvider" :placeholder="t('models.audioProvider')" style="width: 200px">
                  <el-option :label="t('models.audioProviderNone')" value="" />
                  <el-option v-for="p in audioProviderOptions" :key="p.value" :label="p.label" :value="p.value" />
                </el-select>
                <el-input v-model="audioModel" :placeholder="t('models.audioModelPlaceholder')" style="width: 260px" />
              </div>
              <!-- inc-382 转写限制用户可配置面: 时长(秒) / 大小(MB) / 字数; 空或 0 = 默认上限 -->
              <div class="vision-config__row">
                <span class="vision-config__field">
                  <span>{{ t('models.audioMaxDuration') }}</span>
                  <el-input-number v-model="audioMaxDurationSeconds" :min="0" :step="60" :controls="false" style="width: 180px" />
                </span>
                <span class="vision-config__field">
                  <span>{{ t('models.audioMaxBytes') }}</span>
                  <el-input-number v-model="audioMaxBytesMb" :min="0" :step="5" :controls="false" style="width: 160px" />
                </span>
                <span class="vision-config__field">
                  <span>{{ t('models.audioMaxChars') }}</span>
                  <el-input-number v-model="audioMaxChars" :min="0" :step="100" :controls="false" style="width: 160px" />
                </span>
              </div>
              <!-- inc-383 provider 面预归一: 关闭 = 原样直传; wav/mp3 = ffmpeg 预归一后上传 -->
              <div class="vision-config__row">
                <span>{{ t('models.audioNormalizeFormat') }}</span>
                <el-select v-model="audioProviderNormalizeFormat" style="width: 220px">
                  <el-option :label="t('models.audioNormalizeOff')" value="" />
                  <el-option :label="t('models.audioNormalizeWav')" value="wav" />
                  <el-option :label="t('models.audioNormalizeMp3')" value="mp3" />
                </el-select>
              </div>
              <!-- inc-386 长语音分块上传: 超限音频 ffmpeg 分段逐段转写(缺省启用; off = 旧拒绝行为) -->
              <div class="vision-config__row">
                <span>{{ t('models.audioChunkedUpload') }}</span>
                <el-select v-model="audioProviderChunkedUpload" style="width: 220px">
                  <el-option :label="t('models.audioChunkedAuto')" value="auto" />
                  <el-option :label="t('models.audioChunkedOff')" value="off" />
                </el-select>
              </div>
              <div class="vision-config__desc">{{ t('models.audioChunkedHint') }}</div>
              <!-- inc-387 VAD 静音感知分段: 分块段边界落静音中点(缺省启用, 失败回退固定切分) -->
              <div class="vision-config__row">
                <span>{{ t('models.audioSegmentMode') }}</span>
                <el-select v-model="audioProviderSegmentMode" style="width: 220px">
                  <el-option :label="t('models.audioSegmentAuto')" value="auto" />
                  <el-option :label="t('models.audioSegmentTime')" value="time" />
                </el-select>
              </div>
              <!-- inc-395 VAD 灵敏度参数可调面: 噪声容差(dB) / 最小静音时长(秒); 空 = 跟随默认(-35dB / 0.3s) -->
              <div class="vision-config__row">
                <span class="vision-config__field">
                  <span>{{ t('models.audioVadNoiseDb') }}</span>
                  <el-input-number v-model="audioVadNoiseDb" :min="-90" :max="-5" :step="5" :controls="false" style="width: 160px" />
                </span>
                <span class="vision-config__field">
                  <span>{{ t('models.audioVadMinSilence') }}</span>
                  <el-input-number v-model="audioVadMinSilenceSeconds" :min="0.1" :max="10" :step="0.1" :controls="false" style="width: 160px" />
                </span>
              </div>
              <!-- inc-396 VAD 灵敏度预设档: clean/noisy 一键具名档(WhisperJAV Sensitivity presets 同向); 显式旋钮优先于预设 -->
              <div class="vision-config__row">
                <span>{{ t('models.audioVadPreset') }}</span>
                <el-select v-model="audioVadPreset" style="width: 260px">
                  <el-option :label="t('models.audioVadPresetDefault')" value="" />
                  <el-option :label="t('models.audioVadPresetClean')" value="clean" />
                  <el-option :label="t('models.audioVadPresetNoisy')" value="noisy" />
                </el-select>
              </div>
              <div class="vision-config__desc">{{ t('models.audioVadPresetHint') }}</div>
              <div class="vision-config__desc">{{ t('models.audioVadHint') }}</div>
              <div class="vision-config__desc">{{ t('models.audioSegmentHint') }}</div>
              <div class="vision-config__desc">{{ t('models.audioNormalizeHint') }}</div>
              <div class="vision-config__desc">{{ t('models.audioLimitsHint') }}</div>
              <!-- inc-400 字幕翻译产物面: CLI 字幕 sidecar 落盘后模型逐行翻译 → 译文 sidecar(时间码不动; 未设 = 关闭零回归) -->
              <div class="vision-config__row">
                <span>{{ t('models.audioSubtitleTranslate') }}</span>
                <el-input v-model="subtitleTranslateTarget" :placeholder="t('models.audioSubtitleTranslatePlaceholder')" style="width: 260px" />
              </div>
              <div class="vision-config__desc">{{ t('models.audioSubtitleTranslateHint') }}</div>
              <div class="vision-config__row">
                <el-button @click="saveAudioSettings">{{ t('common.save') }}</el-button>
              </div>
            </div>

            <!-- inc-344 入站语音本地 CLI 转写：openclaw whisper CLI 纪律融合；走通用 config IPC -->
            <div class="vision-config">
              <div class="vision-config__head">{{ t('models.cliTitle') }}</div>
              <div class="vision-config__desc">{{ t('models.cliDesc') }}</div>
              <div class="vision-config__desc">{{ t('models.cliWavRequiredDesc') }}</div>
              <div class="vision-config__row">
                <el-input v-model="cliCommand" :placeholder="t('models.cliCommandPlaceholder')" style="width: 220px" />
                <el-input v-model="cliArgs" :placeholder="t('models.cliArgsPlaceholder')" style="width: 420px" />
                <span style="display: inline-flex; align-items: center; gap: 6px"><el-switch v-model="cliWavRequired" /><span>{{ t('models.cliWavRequired') }}</span></span>
                <el-button @click="saveAudioCliSettings">{{ t('common.save') }}</el-button>
                <el-button :loading="cliDiagnosing" @click="runAudioCliDiagnostic">{{ t('models.cliDiagnose') }}</el-button>
              </div>
              <!-- inc-350 语言提示与初始提示词: whisper CLI --language / --prompt 配置面(主进程读取时归一) -->
              <div class="vision-config__row">
                <el-input v-model="cliLanguage" :placeholder="t('models.cliLanguagePlaceholder')" style="width: 220px" />
                <el-input v-model="cliPrompt" :placeholder="t('models.cliPromptPlaceholder')" style="width: 420px" />
              </div>
              <!-- inc-396 CLI 专用 VAD 旋钮: 与共享设置解耦(未设 = 跟随共享分段模式与灵敏度) -->
              <div class="vision-config__row">
                <span class="vision-config__field">
                  <span>{{ t('models.cliVadSegmentMode') }}</span>
                  <el-select v-model="cliVadSegmentMode" style="width: 200px">
                    <el-option :label="t('models.cliVadSegmentFollow')" value="auto" />
                    <el-option :label="t('models.audioSegmentAuto')" value="vad" />
                    <el-option :label="t('models.audioSegmentTime')" value="time" />
                  </el-select>
                </span>
                <span class="vision-config__field">
                  <span>{{ t('models.cliVadNoiseDb') }}</span>
                  <el-input-number v-model="cliVadNoiseDb" :min="-90" :max="-5" :step="5" :controls="false" style="width: 140px" />
                </span>
                <span class="vision-config__field">
                  <span>{{ t('models.cliVadMinSilence') }}</span>
                  <el-input-number v-model="cliVadMinSilenceSeconds" :min="0.1" :max="10" :step="0.1" :controls="false" style="width: 140px" />
                </span>
              </div>
              <div class="vision-config__desc">{{ t('models.cliVadHint') }}</div>
              <!-- inc-347 音频 CLI 诊断(doctor 等价): 内联结果区; inc-349 结构化 findings(openclaw health-contract 等价)如实呈现; inc-351 面板复用: 按需与启动诊断共用单一结果面(启动来源标签声明缓存新鲜度; 启动健康静默) -->
              <div v-if="cliActiveDiagnostic" style="margin-top: 8px; display: flex; flex-direction: column; gap: 4px; font-size: var(--font-size-callout); line-height: 1.5;">
                <div v-if="cliDiagnosticFromStartup" style="color: var(--el-text-color-secondary);">{{ t('models.cliDiagSourceStartup') }}<span v-if="cliStartupDiagnosticAt !== null"> · {{ formatHistoryTimestamp(cliStartupDiagnosticAt) }}</span></div>
                <div v-if="!cliActiveDiagnostic.configured" style="color: var(--el-text-color-secondary);">{{ t('models.cliDiagNotConfigured') }}</div>
                <div v-else-if="cliActiveDiagnostic.findings.length === 0" style="color: var(--el-color-success);">{{ t('models.cliDiagOk') }}</div>
                <!-- inc-359 finding 过滤面: severity 复选框(带分面计数) + checkId 下拉(全部/去重) + inc-363 category 下拉(全部/去重, 本地化显示名); 过滤空态诚实不伪报健康 -->
                <template v-else>
                  <div style="display: flex; gap: 12px; align-items: center; flex-wrap: wrap;">
                    <span style="color: var(--el-text-color-secondary);">{{ t('models.cliFindingFilterLabel') }}</span>
                    <el-checkbox v-model="cliFindingSeverityShown.error">{{ t('models.cliFindingSeverityError') }} ({{ cliFindingSeverityCounts.error }})</el-checkbox>
                    <el-checkbox v-model="cliFindingSeverityShown.warning">{{ t('models.cliFindingSeverityWarning') }} ({{ cliFindingSeverityCounts.warning }})</el-checkbox>
                    <el-checkbox v-model="cliFindingSeverityShown.info">{{ t('models.cliFindingSeverityInfo') }} ({{ cliFindingSeverityCounts.info }})</el-checkbox>
                    <el-select v-model="cliFindingCheckIdFilter" style="width: 240px">
                      <el-option :label="t('models.cliFindingFilterAll')" value="" />
                      <el-option v-for="cid in cliFindingCheckIdOptions" :key="cid" :label="cid" :value="cid" />
                    </el-select>
                    <el-select v-model="cliFindingCategoryFilter" style="width: 150px">
                      <el-option :label="t('models.cliFindingCategoryFilterAll')" value="" />
                      <el-option v-for="cat in cliFindingCategoryOptions" :key="cat" :label="formatFindingCategory(cat)" :value="cat" />
                    </el-select>
                  </div>
                  <template v-for="(finding, findingIdx) in cliPanelFindings" :key="'cli-diag-finding-' + findingIdx">
                    <div :style="{ color: findingSeverityColor(finding.severity) }"><span style="color: var(--el-text-color-secondary);">[{{ formatFindingCategory(finding.category) }}]</span> {{ formatFindingMessage(finding, cliActiveDiagnostic) }}</div>
                    <div v-if="finding.path" style="color: var(--el-text-color-secondary);">{{ t('models.cliFindingPath') }}: {{ finding.path }}</div>
                    <div style="color: var(--el-text-color-secondary);">{{ formatFindingFixHint(finding, cliActiveDiagnostic) }}</div>
                    <div style="display: flex; justify-content: flex-end; align-items: center; gap: 8px;"><a v-if="finding.docsUrl" :href="finding.docsUrl" target="_blank" rel="noopener noreferrer" style="color: var(--el-color-primary); font-size: var(--font-size-caption-1);">{{ t('models.cliFindingDocs') }}</a><el-button size="small" text @click="acknowledgeCliFinding(finding.checkId)">{{ t('models.cliFindingAcknowledge') }}</el-button></div>
                  </template>
                  <div v-if="cliPanelFindings.length === 0" style="color: var(--el-text-color-secondary);">{{ t('models.cliFindingFilteredEmpty') }}</div>
                  <!-- inc-366 finding 确认面: acknowledged 汇总行 + 常显管理面(休眠确认也可管理) + 逐条取消确认 + 全部清除 -->
                  <div v-if="cliAcknowledgedCheckIds.length > 0" style="margin-top: 8px; border-top: 1px solid var(--el-border-color-lighter); padding-top: 8px;">
                    <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
                      <span style="color: var(--el-text-color-secondary);">{{ t('models.cliFindingAckSummary', { count: cliAcknowledgedCheckIds.length, hidden: cliAcknowledgedHiddenCount }) }}</span>
                      <span style="display: inline-flex; gap: 4px;">
                        <el-button size="small" text :aria-expanded="cliAcknowledgedExpanded" @click="cliAcknowledgedExpanded = !cliAcknowledgedExpanded">{{ cliAcknowledgedExpanded ? t('models.cliFindingAckCollapse') : t('models.cliFindingAckManage') }}</el-button>
                        <el-button size="small" text @click="clearCliAcknowledgedFindings()">{{ t('models.cliFindingAckClearAll') }}</el-button>
                      </span>
                    </div>
                    <div v-if="cliAcknowledgedExpanded" style="margin-top: 4px; display: flex; flex-direction: column; gap: 2px;">
                      <div v-for="ackId in cliAcknowledgedCheckIds" :key="ackId" style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                        <span style="font-size: var(--font-size-caption-1); color: var(--el-text-color-secondary);">{{ ackId }}</span>
                        <el-button size="small" text @click="unacknowledgeCliFinding(ackId)">{{ t('models.cliFindingUnacknowledge') }}</el-button>
                      </div>
                    </div>
                  </div>
                </template>
              </div>
              <!-- inc-355 诊断历史对比面: 启动诊断历史读取侧(inc-354 持久化面) +
                   时间线最新在前 + 相邻条目比较(SonarQube 分析间语义: 新增/修复/一致) -->
              <div style="margin-top: 8px;">
                <el-button size="small" :loading="cliHistoryLoading" @click="loadAudioCliDiagnosticHistory">
                  {{ t('models.cliHistoryLoad') }}
                </el-button>
                <el-button size="small" :loading="cliHistoryExporting" @click="exportAudioCliDiagnosticHistory">
                  {{ t('models.cliHistoryExport') }}
                </el-button>
                <el-button size="small" :loading="cliHistoryImporting" @click="importAudioCliDiagnosticHistory">
                  {{ t('models.cliHistoryImport') }}
                </el-button>
                <!-- inc-374: 对话框记忆清除面 —— 对话框路径记忆双键的专用清除入口(Tools3000 PathMemoryManager clearRecentPaths 先例; 与 inc-371 记忆面成对闭环) -->
                <el-button size="small" :loading="cliDialogMemoryClearing" @click="clearAudioCliDialogMemory">
                  {{ t('models.cliHistoryMemoryClear') }}
                </el-button>
                <div v-if="cliDiagnosticHistory !== null && cliHistoryRows.length > 0" style="margin-top: 8px; display: flex; flex-direction: column; gap: 8px; font-size: var(--font-size-callout); line-height: 1.5;">
                  <div v-for="(row, rowIdx) in cliHistoryRows" :key="'cli-hist-' + rowIdx" style="border-left: 2px solid var(--el-border-color); padding-left: 10px;">
                    <div style="display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap;">
                      <span style="color: var(--el-text-color-secondary);">{{ formatHistoryTimestamp(row.recordedAt) }}</span>
                      <span style="color: var(--el-text-color-secondary);">{{ formatHistorySource(row.source) }}</span>
                      <span v-if="!row.diagnostic.configured" style="color: var(--el-text-color-secondary);">{{ t('models.cliDiagNotConfigured') }}</span>
                      <span v-else-if="row.diagnostic.findings.length === 0" style="color: var(--el-color-success);">{{ t('models.cliDiagOk') }}</span>
                      <span v-else style="color: var(--el-color-danger);">{{ t('models.cliHistoryIssues', { count: row.diagnostic.findings.length }) }}</span>
                      <el-button v-if="row.diagnostic.findings.length > 0" size="small" text :aria-expanded="cliHistoryExpandedRows.includes(rowIdx)" @click="toggleCliHistoryRow(rowIdx)">{{ cliHistoryExpandedRows.includes(rowIdx) ? t('models.cliHistoryExpand') : t('models.cliHistoryCollapse') }}</el-button>
                    </div>
                    <template v-if="row.delta">
                      <div v-if="row.delta.added.length > 0" style="color: var(--el-color-warning);">{{ t('models.cliHistoryDeltaAdded', { items: formatHistoryFindings(row.delta.added, row.diagnostic) }) }}</div>
                      <div v-if="row.delta.removed.length > 0" style="color: var(--el-color-success);">{{ t('models.cliHistoryDeltaFixed', { items: formatHistoryFindings(row.delta.removed, row.diagnostic) }) }}</div>
                      <div v-if="row.delta.added.length === 0 && row.delta.removed.length === 0" style="color: var(--el-text-color-secondary);">{{ t('models.cliHistoryDeltaNone') }}</div>
                    </template>
                    <div v-if="cliHistoryExpandedRows.includes(rowIdx)" style="margin-top: 2px; display: flex; flex-direction: column; gap: 2px;">
                      <template v-for="(finding, findingIdx) in row.diagnostic.findings" :key="'cli-hist-finding-' + rowIdx + '-' + findingIdx">
                        <div :style="{ color: findingSeverityColor(finding.severity) }"><span style="color: var(--el-text-color-secondary);">[{{ formatFindingCategory(finding.category) }}]</span> {{ formatFindingMessage(finding, row.diagnostic) }}</div>
                        <div v-if="finding.path" style="color: var(--el-text-color-secondary);">{{ t('models.cliFindingPath') }}: {{ finding.path }}</div>
                        <div style="color: var(--el-text-color-secondary);">{{ formatFindingFixHint(finding, row.diagnostic) }}</div>
                        <div v-if="finding.docsUrl" style="color: var(--el-text-color-secondary); font-size: var(--font-size-caption-1);"><a :href="finding.docsUrl" target="_blank" rel="noopener noreferrer" style="color: var(--el-color-primary);">{{ t('models.cliFindingDocs') }}</a></div>
                      </template>
                    </div>
                  </div>
                </div>
                <div v-else-if="cliDiagnosticHistory !== null" style="margin-top: 8px; color: var(--el-text-color-secondary); font-size: var(--font-size-callout);">
                  {{ t('models.cliHistoryEmpty') }}
                </div>
              </div>
            </div>

            <div class="section-header">
              <div class="section-info">
                <span class="provider-count">{{ modelsStore.enabledCount }}/{{ modelsStore.totalCount }} {{ t('models.enabled') }}</span>
              </div>
              <el-button type="primary" @click="handleAddProvider">
                <el-icon><Plus /></el-icon>
                {{ t('models.addProvider') }}
              </el-button>
            </div>

            <EmptyState
              v-if="modelsStore.providers.length === 0"
              :icon="Cpu"
              :title="t('models.noProviders')"
            >
              <template #action>
                <el-button type="primary" @click="handleAddProvider">{{ t('models.addProvider') }}</el-button>
              </template>
            </EmptyState>

            <div v-else class="provider-grid">
              <el-card
                v-for="provider in modelsStore.providers"
                :key="provider.id"
                class="provider-card"
                :class="{ disabled: !provider.enabled }"
                shadow="hover"
              >
                <template #header>
                  <div class="provider-header">
                    <div class="provider-info">
                      <span class="provider-icon">
                        <el-icon :size="16"><component :is="getProviderIcon(provider.type)" /></el-icon>
                      </span>
                      <div class="provider-title">
                        <span class="provider-name">{{ provider.name }}</span>
                        <span class="provider-type">{{ getProviderTypeName(provider.type) }}</span>
                      </div>
                    </div>
                    <el-switch
                      :model-value="provider.enabled"
                      @change="(val: boolean) => handleToggleProvider(provider.id, val)"
                      :loading="isTogglingProvider(provider.id)"
                    />
                  </div>
                </template>

                <div class="provider-body">
                  <div class="connection-status">
                    <el-tag
                      :type="provider.enabled ? 'success' : 'info'"
                      size="small"
                      effect="plain"
                    >
                      {{ provider.enabled ? t('models.enabled') : t('models.disabled') }}
                    </el-tag>
                    <span class="model-count">{{ t('models.modelsCount', { count: provider.models.length }) }}</span>
                  </div>

                  <div class="models-list" v-if="provider.models.length > 0">
                    <el-scrollbar class="models-scrollbar">
                      <div
                        v-for="model in provider.models"
                        :key="model.id"
                        class="model-item"
                        :class="{ default: model.id === provider.defaultModel }"
                      >
                        <span class="model-name">{{ model.name }}</span>
                        <span class="model-capabilities">
                          <el-tag
                            v-for="cap in (model.capabilities || []).slice(0, 2)"
                            :key="cap"
                            size="small"
                            effect="plain"
                            type="info"
                          >{{ cap }}</el-tag>
                        </span>
                      </div>
                    </el-scrollbar>
                  </div>
                  <div v-else class="no-models">
                    {{ t('models.noModels') }}
                  </div>
                </div>

                <template #footer>
                  <div class="provider-actions">
                    <el-button
                      size="small"
                      :loading="modelsStore.isTesting(provider.id)"
                      @click="handleTestProvider(provider.id)"
                    >
                      {{ t('models.testConnection') }}
                    </el-button>
                    <el-button size="small" @click="handleManageModels(provider)">
                      {{ t('models.manageModels') }}
                    </el-button>
                    <el-button
                      v-if="!isVolcEngineProvider(provider)"
                      size="small"
                      @click="handleFetchModels(provider.id)"
                    >
                      {{ t('models.fetchModels') }}
                    </el-button>
                    <el-button size="small" @click="handleEditProvider(provider)">
                      {{ t('common.edit') }}
                    </el-button>
                    <el-button
                      size="small"
                      type="danger"
                      text
                      @click="handleDeleteProvider(provider.id, provider.name)"
                    >
                      {{ t('common.delete') }}
                    </el-button>
                  </div>
                </template>
              </el-card>
            </div>
          </div>
        </div>

        <div
          v-show="activeTab === 'mcp'"
          id="settings-panel-mcp"
          class="settings-panel"
          role="tabpanel"
          aria-labelledby="settings-tab-mcp"
        >
          <div class="tab-content">
            <div class="section-header">
              <div class="section-info">
                <span class="panel-head-title">{{ t('settingsPanels.view.mcpTitle') }}</span>
                <span class="panel-head-desc">{{ t('settingsPanels.view.mcpDesc') }}</span>
                <span class="mcp-count">{{ t('settingsPanels.view.mcpCount', { n: mcpServers.length }) }}</span>
              </div>
              <div class="mcp-header-actions">
                <el-button size="small" text :loading="mcpControlPending.all === true" @click="handleStartAllEnabled">
                  {{ t('settingsPanels.view.startAll') }}
                </el-button>
                <el-button size="small" text type="warning" :loading="mcpControlPending.all === true" @click="handleStopAll">
                  {{ t('settingsPanels.view.stopAll') }}
                </el-button>
                <el-tooltip :content="t('settingsPanels.view.mcpRefreshTip')" placement="top">
                  <el-button text circle @click="loadMcpServers()">
                    <el-icon><Refresh /></el-icon>
                  </el-button>
                </el-tooltip>
                <el-button type="primary" @click="openAddDialog">
                  <el-icon><Plus /></el-icon>
                  {{ t('settingsPanels.view.addMcp') }}
                </el-button>
              </div>
            </div>

            <EmptyState v-if="mcpServers.length === 0" :icon="Connection" :title="t('settingsPanels.view.mcpEmpty')">
              <template #action>
                <el-button type="primary" @click="openAddDialog">{{ t('settingsPanels.view.addMcp') }}</el-button>
              </template>
            </EmptyState>

            <div v-else class="mcp-grid">
              <McpServerCard
                v-for="server in mcpServers"
                :key="server.name"
                :server="server"
                :status="mcpStatusByName[server.name]"
                :control-busy="mcpControlPending[server.name] === true"
                @edit="openEditDialog(server)"
                @delete="handleDeleteServer(server.name)"
                @test="handleTestServer(server.name)"
                @start="handleStartServer(server)"
                @stop="handleStopServer(server.name)"
                @inspect="handleInspectServer(server)"
              />
            </div>

            <!-- inc-416: NW 作为 MCP server 暴露面(默认关闭;v1 只读三工具) -->
            <NwMcpServerPanel />
          </div>
        </div>

        <div
          v-show="activeTab === 'git'"
          id="settings-panel-git"
          class="settings-panel"
          role="tabpanel"
          aria-labelledby="settings-tab-git"
        >
          <div class="tab-content">
            <GitCredentialPanel />
          </div>
        </div>

        <div
          v-show="activeTab === 'calendar'"
          id="settings-panel-calendar"
          class="settings-panel"
          role="tabpanel"
          aria-labelledby="settings-tab-calendar"
        >
          <div class="tab-content">
            <CalendarConfigPanel />
          </div>
        </div>

        <div
          v-show="activeTab === 'email'"
          id="settings-panel-email"
          class="settings-panel"
          role="tabpanel"
          aria-labelledby="settings-tab-email"
        >
          <div class="tab-content">
            <EmailConfigPanel />
          </div>
        </div>

        <div
          v-show="activeTab === 'webdav'"
          id="settings-panel-webdav"
          class="settings-panel"
          role="tabpanel"
          aria-labelledby="settings-tab-webdav"
        >
          <div class="tab-content">
            <WebDavConfigPanel />
          </div>
        </div>

        <div
          v-show="activeTab === 'github'"
          id="settings-panel-github"
          class="settings-panel"
          role="tabpanel"
          aria-labelledby="settings-tab-github"
        >
          <div class="tab-content">
            <GitHubConfigPanel />
          </div>
        </div>

        <div
          v-show="activeTab === 'memory'"
          id="settings-panel-memory"
          class="settings-panel"
          role="tabpanel"
          aria-labelledby="settings-tab-memory"
        >
          <div class="tab-content">
            <el-card class="settings-card">
              <el-form label-width="120px">
                <el-form-item :label="t('settings.coreMemory')">
                  <el-input
                    v-model="hermesMemoryStore.editingCoreMemory"
                    type="textarea"
                    :rows="6"
                    :placeholder="t('settings.coreMemoryPlaceholder')"
                    @input="handleCoreMemoryChange"
                  />
                </el-form-item>
                <el-form-item>
                  <el-button type="primary" size="small" @click="saveCoreMemory">
                    {{ t('settings.saveCoreMemory') }}
                  </el-button>
                  <el-button size="small" type="danger" @click="clearAllMemories">
                    {{ t('settings.clearAllMemory') }}
                  </el-button>
                </el-form-item>
              </el-form>
            </el-card>

            <el-card class="settings-card">
              <MemoryAuditPanel />
            </el-card>

            <!--
              【M3-A】嵌入后端配置 —— 知识库真向量的入口。
              此前 EmbeddingService 的三个真后端代码都在,但**没有任何配置入口**,
              provider 默认 stub-deterministic → 召回用 SHA-256 伪向量 = 噪声。
              本面板让用户能选后端、测连通、并看到「语义是否真的成立」。
            -->
            <el-card class="settings-card embedding-settings" data-testid="embedding-settings">
              <div class="settings-h">
                <h3>{{ t('settings.embeddingBackend') }}</h3>
              </div>
              <p class="settings-hint">{{ t('settings.embeddingBackendTip') }}</p>

              <el-alert
                :type="embeddingRealVectors ? 'success' : 'warning'"
                :closable="false"
                show-icon
                style="margin-bottom: var(--space-md);"
                :title="embeddingRealVectors ? t('settings.embeddingRealOn') : t('settings.embeddingRealOff')"
              />

              <el-form label-width="120px">
                <el-form-item :label="t('settings.embeddingProvider')">
                  <el-select v-model="embeddingForm.provider" style="width: 260px;">
                    <el-option value="stub" :label="t('settings.embeddingProviderStub')" />
                    <el-option value="ollama" :label="t('settings.embeddingProviderOllama')" />
                    <el-option value="openai" :label="t('settings.embeddingProviderOpenai')" />
                    <el-option value="zhipu" :label="t('settings.embeddingProviderZhipu')" />
                  </el-select>
                </el-form-item>

                <el-form-item v-if="embeddingForm.provider !== 'stub'" :label="t('settings.embeddingBaseUrl')">
                  <el-input
                    v-model="embeddingForm.baseUrl"
                    data-testid="embedding-base-url"
                    style="width: 260px;"
                    :placeholder="embeddingForm.provider === 'ollama' ? 'http://localhost:11434' : 'https://api.example.com/v1'"
                  />
                  <el-button
                    v-if="embeddingForm.provider === 'ollama'"
                    size="small"
                    style="margin-left: var(--space-sm);"
                    @click="detectLocalEmbeddingModels"
                  >
                    {{ t('settings.embeddingDetect') }}
                  </el-button>
                </el-form-item>

                <el-form-item
                  v-if="embeddingForm.provider === 'openai' || embeddingForm.provider === 'zhipu'"
                  :label="t('settings.embeddingApiKey')"
                >
                  <el-input
                    v-model="embeddingForm.apiKey"
                    data-testid="embedding-api-key"
                    type="password"
                    show-password
                    style="width: 260px;"
                    :placeholder="embeddingApiKeyConfigured ? t('settings.embeddingApiKeySavedHint') : ''"
                  />
                </el-form-item>

                <el-form-item v-if="embeddingForm.provider !== 'stub'" :label="t('settings.embeddingModel')">
                  <el-select
                    v-if="embeddingForm.provider === 'ollama' && localEmbeddingModels.length > 0"
                    v-model="embeddingForm.model"
                    data-testid="embedding-model"
                    style="width: 260px;"
                    :placeholder="t('settings.embeddingModelPlaceholder')"
                    clearable
                  >
                    <el-option v-for="m in localEmbeddingModels" :key="m" :label="m" :value="m" />
                  </el-select>
                  <el-input
                    v-else
                    v-model="embeddingForm.model"
                    data-testid="embedding-model"
                    style="width: 260px;"
                    :placeholder="t('settings.embeddingModelPlaceholder')"
                  />
                </el-form-item>

                <el-form-item>
                  <el-button
                    type="primary"
                    size="small"
                    data-testid="embedding-save"
                    @click="saveEmbeddingConfig"
                  >
                    {{ t('settings.embeddingSave') }}
                  </el-button>
                  <el-button size="small" data-testid="embedding-test" @click="testEmbeddingBackend">
                    {{ t('settings.embeddingTest') }}
                  </el-button>
                  <el-button
                    v-if="embeddingApiKeyConfigured"
                    size="small"
                    type="danger"
                    plain
                    data-testid="embedding-clear-key"
                    @click="clearEmbeddingApiKey"
                  >
                    {{ t('settings.embeddingClearKey') }}
                  </el-button>
                </el-form-item>

                <el-form-item v-if="embeddingProbe">
                  <el-alert
                    :type="embeddingProbe.ok ? (embeddingProbe.semanticCheck?.meaningful ? 'success' : 'warning') : 'error'"
                    :closable="false"
                    show-icon
                    :title="embeddingProbeTitle"
                    :description="embeddingProbeDetail"
                  />
                </el-form-item>
              </el-form>
            </el-card>
          </div>
        </div>

        <div
          v-show="activeTab === 'insight'"
          id="settings-panel-insight"
          class="settings-panel"
          role="tabpanel"
          aria-labelledby="settings-tab-insight"
        >
          <div class="tab-content">
            <InsightsDashboard />
          </div>
        </div>
        <div
          v-show="activeTab === 'plugins'"
          id="settings-panel-plugins"
          class="settings-panel"
          role="tabpanel"
          aria-labelledby="settings-tab-plugins"
        >
          <div class="tab-content">
            <PluginPanel />
          </div>
          <div class="tab-content tab-content--section" id="settings-sec-hooks">
            <HookPanel />
          </div>
        </div>

        <div
          v-show="activeTab === 'officeTemplates'"
          id="settings-panel-officeTemplates"
          class="settings-panel"
          role="tabpanel"
          aria-labelledby="settings-tab-officeTemplates"
        >
          <div class="tab-content">
            <OfficeTemplatePanel />
          </div>
        </div>

          <!-- 【inc-429】通知:调度通知三语义开关(写 ConfigStore schedule.notify.*,
               ScheduleNotifier 发射前读取;运行历史与横幅计数源不受开关影响)
               + 通知语言说明(通知文案跟随界面语言,app.locale 由 i18n 入口同步)。 -->
          <div
            v-show="activeTab === 'notifications'"
            id="settings-panel-notifications"
            class="settings-panel"
            role="tabpanel"
            aria-labelledby="settings-tab-notifications"
          >
            <!-- inc-435: 通知页签改用与基础页签同语言的无头细边卡(.settings-h + .settings-section),
                 退役 el-card 带头标题; 三开关行加「新」徽章, 语言行加「跟随系统」指示chip。 -->
            <div class="tab-content">
              <div class="settings-h">
                <h2>{{ t('settingsPanels.notifications.title') }}</h2>
                <div class="settings-h__desc">{{ t('settingsPanels.notifications.headDesc') }}</div>
              </div>
              <section class="settings-section">
                <div class="setting-row" id="settings-row-notify-fail">
                  <div>
                    <div class="setting-label">{{ t('settingsPanels.notifications.failLabel') }}<span class="settings-row-tag">{{ t('settings.navBadgeNew') }}</span></div>
                    <div class="setting-desc">{{ t('settingsPanels.notifications.failDesc') }}</div>
                  </div>
                  <button
                    class="toggle"
                    :class="{ on: notifyFail }"
                    :aria-pressed="notifyFail"
                    :aria-label="t('settingsPanels.notifications.failLabel')"
                    @click="handleScheduleNotifyChange('fail', !notifyFail)"
                  />
                </div>
                <div class="setting-row" id="settings-row-notify-expire">
                  <div>
                    <div class="setting-label">{{ t('settingsPanels.notifications.expireLabel') }}<span class="settings-row-tag">{{ t('settings.navBadgeNew') }}</span></div>
                    <div class="setting-desc">{{ t('settingsPanels.notifications.expireDesc') }}</div>
                  </div>
                  <button
                    class="toggle"
                    :class="{ on: notifyExpire }"
                    :aria-pressed="notifyExpire"
                    :aria-label="t('settingsPanels.notifications.expireLabel')"
                    @click="handleScheduleNotifyChange('expire', !notifyExpire)"
                  />
                </div>
                <div class="setting-row" id="settings-row-notify-success">
                  <div>
                    <div class="setting-label">{{ t('settingsPanels.notifications.successLabel') }}<span class="settings-row-tag">{{ t('settings.navBadgeNew') }}</span></div>
                    <div class="setting-desc">{{ t('settingsPanels.notifications.successDesc') }}</div>
                  </div>
                  <button
                    class="toggle"
                    :class="{ on: notifySuccess }"
                    :aria-pressed="notifySuccess"
                    :aria-label="t('settingsPanels.notifications.successLabel')"
                    @click="handleScheduleNotifyChange('success', !notifySuccess)"
                  />
                </div>
                <!-- 【inc-472】任务完成通知:对话任务完成的右下角浮层/系统通知开关 -->
                <div class="setting-row" id="settings-row-notify-task-done">
                  <div>
                    <div class="setting-label">{{ t('settingsPanels.notifications.taskDoneLabel') }}</div>
                    <div class="setting-desc">{{ t('settingsPanels.notifications.taskDoneDesc') }}</div>
                  </div>
                  <button
                    class="toggle"
                    :class="{ on: taskNotifyEnabled }"
                    :aria-pressed="taskNotifyEnabled"
                    :aria-label="t('settingsPanels.notifications.taskDoneLabel')"
                    @click="handleTaskNotifyChange(!taskNotifyEnabled)"
                  />
                </div>
                <div class="setting-row">
                  <div>
                    <div class="setting-label">{{ t('settingsPanels.notifications.languageLabel') }}</div>
                    <div class="setting-desc">{{ t('settingsPanels.notifications.languageDesc') }}</div>
                  </div>
                  <span class="settings-lang-chip">{{ t('settingsPanels.notifications.languageFollow') }}</span>
                </div>
              </section>
            </div>
          </div>

        <div
          v-show="activeTab === 'about'"
          id="settings-panel-about"
          class="settings-panel"
          role="tabpanel"
          aria-labelledby="settings-tab-about"
        >
          <div class="tab-content">
            <el-card class="settings-card">
              <template #header><span>{{ t('about.appInfo') }}</span></template>
              <el-form label-width="120px">
                <el-form-item :label="t('about.currentVersion')">
                  <span class="version-text">{{ appVersion || t('about.loadingVersion') }}</span>
                  <span class="version-build">{{ t('about.buildTime') }} {{ buildTime }}</span>
                </el-form-item>
                <el-form-item :label="t('about.updateStatus')">
                  <el-tag v-if="updateStatus === 'idle'" type="info" effect="plain">{{ t('about.updateIdle') }}</el-tag>
                  <el-tag v-else-if="updateStatus === 'checking'" type="info" effect="plain">{{ t('about.updateChecking') }}</el-tag>
                  <el-tag v-else-if="updateStatus === 'up-to-date'" type="success" effect="plain">{{ t('about.updateUpToDate') }}</el-tag>
                  <el-tag v-else-if="updateStatus === 'available'" type="warning" effect="plain">{{ t('about.updateAvailable', { version: availableVersion }) }}</el-tag>
                  <el-tag v-else-if="updateStatus === 'downloading'" type="warning" effect="plain">{{ t('about.updateDownloading') }}</el-tag>
                  <el-tag v-else-if="updateStatus === 'downloaded'" type="success" effect="plain">{{ t('about.updateDownloaded') }}</el-tag>
                  <el-tag v-else-if="updateStatus === 'error'" type="danger" effect="plain">{{ t('about.updateError') }}</el-tag>
                </el-form-item>
                <el-form-item>
                  <el-button type="primary" :loading="isChecking" @click="handleCheckUpdate">{{ t('about.checkUpdate') }}</el-button>
                  <el-button
                    v-if="updateStatus === 'available'"
                    type="primary"
                    :loading="isDownloading"
                    @click="handleDownloadUpdate"
                  >
{{ t('about.downloadUpdate', { version: availableVersion }) }}
</el-button>
                  <el-button
                    v-if="updateStatus === 'downloaded'"
                    type="success"
                    @click="handleInstallUpdate"
                  >
{{ t('about.installUpdate') }}
</el-button>
                </el-form-item>
                <el-form-item v-if="updateError" label=" ">
                  <div class="error-text">{{ updateError }}</div>
                </el-form-item>
              </el-form>
            </el-card>

            <el-card class="settings-card">
              <ErrorLedgerPanel />
            </el-card>
          </div>
        </div>

        <!-- 本地备份：无服务器方案下替代账号云同步 -->
        <div
          v-show="activeTab === 'data'"
          id="settings-panel-data"
          class="settings-panel"
          role="tabpanel"
          aria-labelledby="settings-tab-data"
        >
          <div class="tab-content" data-testid="backup-panel">
            <div class="settings-h">
              <h2>{{ t('settings.backupTitle') }}</h2>
              <div class="settings-h__desc">{{ t('settings.backupDesc') }}</div>
            </div>

            <section class="settings-section">
              <div class="setting-row">
                <div>
                  <div class="setting-label">{{ t('settings.backupIncludeKeys') }}</div>
                  <div class="setting-desc">{{ t('settings.backupIncludeKeysDesc') }}</div>
                </div>
                <button
                  class="toggle"
                  :class="{ on: backupIncludeKeys }"
                  :aria-pressed="backupIncludeKeys"
                  :aria-label="t('settings.backupIncludeKeys')"
                  @click="backupIncludeKeys = !backupIncludeKeys"
                />
              </div>

              <div class="backup-actions">
                <el-button type="primary" :loading="backupBusy" @click="handleBackupCreate">
                  {{ backupBusy ? t('settings.backupCreating') : t('settings.backupCreate') }}
                </el-button>
                <el-button :disabled="backupBusy" @click="handleBackupImport">{{ t('settings.backupImport') }}</el-button>
                <el-button @click="handleBackupOpenFolder">{{ t('settings.backupOpenFolder') }}</el-button>
              </div>

              <div class="backup-note">{{ t('settings.backupScopeNote') }}</div>
              <div class="backup-note">{{ t('settings.backupKeyNotice') }}</div>
              <div class="backup-note">{{ t('settings.backupSafetyNote') }}</div>
            </section>

            <section class="settings-section">
              <div class="setting-label">{{ t('settings.backupListTitle') }}</div>
              <div v-if="backupList.length === 0" class="backup-empty" data-testid="backup-empty">
                {{ t('settings.backupEmpty') }}
              </div>
              <div v-else class="backup-list" data-testid="backup-list">
                <div
                  v-for="b in backupList"
                  :key="b.filePath"
                  class="backup-row"
                  :data-testid="`backup-row-${b.fileName}`"
                >
                  <div class="backup-meta">
                    <div class="backup-name">{{ b.fileName }}</div>
                    <div class="backup-sub">
                      {{ formatBackupTime(b.createdAt) }} · {{ t('settings.backupSize') }} {{ formatBackupSize(b.size) }} · {{ b.appVersion }}
                      <span v-if="b.apiKeysIncluded" class="backup-warn"> · {{ t('settings.backupKeysPlaintext') }}</span>
                    </div>
                  </div>
                  <div class="backup-row-actions">
                    <el-button size="small" text :disabled="backupBusy" @click="handleBackupRestore(b.filePath)">
                      {{ t('settings.backupRestore') }}
                    </el-button>
                    <el-button size="small" text @click="handleBackupExport(b.filePath)">
                      {{ t('settings.backupExport') }}
                    </el-button>
                    <el-button size="small" text @click="handleBackupShow(b.filePath)">
                      {{ t('settings.backupOpenFolder') }}
                    </el-button>
                  </div>
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>

    <!-- 模型管理对话框 -->
    <el-dialog
      v-model="modelDialogVisible"
      :title="isEditingModel ? t('models.editProvider') : t('models.addProvider')"
      width="600px"
      :close-on-click-modal="false"
    >
      <el-form
        ref="modelFormRef"
        :model="modelFormData"
        :rules="modelFormRules"
        label-width="120px"
      >
        <el-form-item :label="t('models.providerName')" prop="name">
          <el-input v-model="modelFormData.name" :placeholder="t('models.providerNamePlaceholder')" />
        </el-form-item>

        <el-form-item :label="t('models.type')" prop="type">
          <el-select v-model="modelFormData.type" :placeholder="t('models.selectType')" @change="handleTypeChange">
            <el-option
              v-for="template in allProviderOptions"
              :key="template.type"
              :value="template.type"
            >
              <span style="margin-right: var(--space-sm); display: inline-flex; align-items: center;">
                <el-icon :size="14"><component :is="getProviderIcon(template.type)" /></el-icon>
              </span>
              {{ template.name }}
            </el-option>
          </el-select>
        </el-form-item>

        <el-form-item :label="t('models.apiUrl')" prop="baseUrl">
          <el-input v-model="modelFormData.baseUrl" :placeholder="t('models.apiUrlPlaceholder')" />
        </el-form-item>

        <el-form-item :label="t('models.apiKey')" prop="apiKey">
          <el-input
            v-model="modelFormData.apiKey"
            type="password"
            show-password
            :placeholder="t('models.apiKeyPlaceholder')"
          />
          <div v-if="modelFormData.type === 'volc_ark'" class="form-tip">
            {{ t('models.apiKeyVolcTip') }}
          </div>
          <div v-if="modelFormData.type === 'anthropic'" class="form-tip">
            {{ t('models.apiKeyAnthropicTip') }}
          </div>
        </el-form-item>

        <template v-if="modelFormData.type === 'azure'">
          <el-form-item :label="t('models.deploymentName')" prop="deploymentName">
            <el-input v-model="modelFormData.deploymentName" :placeholder="t('models.deploymentPlaceholder')" />
          </el-form-item>
          <el-form-item :label="t('models.apiVersion')" prop="apiVersion">
            <el-input v-model="modelFormData.apiVersion" :placeholder="t('models.apiVersionPlaceholder')" />
          </el-form-item>
        </template>

        <template v-if="modelFormData.type === 'anthropic'">
          <el-form-item :label="t('models.organization')" prop="organization">
            <el-input v-model="modelFormData.organization" :placeholder="t('models.organizationPlaceholder')" />
          </el-form-item>
        </template>

        <el-form-item :label="t('models.timeout')" prop="timeout">
          <el-input-number
            v-model="modelFormData.timeout"
            :min="5000"
            :max="300000"
            :step="5000"
          />
          <span class="form-tip">{{ t('models.timeoutUnit') }}</span>
        </el-form-item>

        <el-form-item :label="t('models.modelId')">
          <el-input v-model="modelFormData.modelId" :placeholder="isVolcEngineForm() ? t('models.modelIdPlaceholder') : t('models.modelIdPlaceholderNormal')" />
          <div v-if="isVolcEngineForm()" class="form-tip">
            {{ t('models.volcCodingPlanHint') }}
          </div>
        </el-form-item>

        <el-form-item :label="t('models.enabled_')">
          <el-switch v-model="modelFormData.enabled" />
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="modelDialogVisible = false">{{ t('common.cancel') }}</el-button>
        <el-button type="primary" :loading="modelSubmitting" @click="handleModelSubmit">
          {{ isEditingModel ? t('common.save') : t('common.add') }}
        </el-button>
      </template>
    </el-dialog>

    <!-- 模型测试结果对话框 -->
    <el-dialog v-model="modelTestDialogVisible" :title="t('models.testResultTitle')" width="400px">
      <div v-if="modelTestResult">
        <el-result
          :icon="modelTestResult.success ? 'success' : 'error'"
          :title="modelTestResult.success ? t('models.connectionSuccess') : t('models.connectionFailed')"
        >
          <template #sub-title>
            <div v-if="modelTestResult.success">
              <p>{{ t('models.latencyMs', { ms: modelTestResult.latency }) }}</p>
            </div>
            <div v-else>
              <p>{{ modelTestResult.error }}</p>
            </div>
          </template>
        </el-result>
      </div>
    </el-dialog>

    <!-- 管理模型对话框 -->
    <el-dialog v-model="manageModelsDialogVisible" :title="t('models.manageModelsTitle')" width="600px">
      <div v-if="currentProvider">
        <div class="model-list">
          <EmptyState v-if="editingModels.length === 0" :icon="Box" :title="t('settingsPanels.view.modelsEmpty')" />
          <div v-else>
            <div v-for="(model, index) in editingModels" :key="model.id" class="model-item">
              <div class="model-item-main">
                <span class="model-name">{{ model.name }}</span>
                <el-checkbox-group
                  v-model="model.capabilities"
                  class="model-capabilities-editor"
                  size="small"
                  @change="ensureChatCapability(model)"
                >
                  <el-checkbox-button label="chat">{{ t('settingsPanels.view.capText') }}</el-checkbox-button>
                  <el-checkbox-button label="vision">{{ t('settingsPanels.view.capVision') }}</el-checkbox-button>
                  <el-checkbox-button label="function">{{ t('settingsPanels.view.capTool') }}</el-checkbox-button>
                </el-checkbox-group>
              </div>
              <el-button size="small" type="danger" text @click="removeModel(index)">{{ t('common.delete') }}</el-button>
            </div>
          </div>
        </div>

        <el-divider />

        <div class="add-model">
          <el-input v-model="newModelId" :placeholder="t('models.inputNewModelId')" style="margin-right: var(--space-sm);" />
          <el-button type="primary" @click="addModel">{{ t('models.addModel') }}</el-button>
        </div>
      </div>

      <template #footer>
        <el-button @click="manageModelsDialogVisible = false">{{ t('common.cancel') }}</el-button>
        <el-button type="primary" @click="saveModels">{{ t('common.save') }}</el-button>
      </template>
    </el-dialog>

    <!-- MCP Server 表单对话框 -->
    <McpServerFormDialog
      v-model="mcpDialogVisible"
      :server="editingServer"
      @save="handleSaveMcp"
    />

    <!-- MCP 能力检视图对话框(inc-180 工具 + inc-182 提示词/资源 + inc-183 资源内容检阅 + inc-184 提示词渲染) -->
    <McpToolsDialog
      v-model="mcpToolsDialogVisible"
      :server-name="inspectedServerName"
      :tools="inspectedTools"
      :prompts="inspectedPrompts"
      :resources="inspectedResources"
      :loading="mcpToolsLoading"
      :detail="inspectResourceDetail"
      :prompt-detail="inspectPromptDetail"
      @view-resource="handleViewResource(inspectedServerName, $event)"
      @close-detail="closeResourceDetail"
      @render-prompt="handleRenderPrompt(inspectedServerName, $event)"
      @generate-prompt="handleGeneratePrompt(inspectedServerName, $event)"
      @close-prompt-detail="closePromptDetail"
    />

    <FeedbackModal v-model="showFeedbackModal" />
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, computed, nextTick, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import ShortcutRecorder from '@/components/settings/ShortcutRecorder.vue';
import FeedbackModal from '@/components/common/FeedbackModal.vue';
import McpServerCard from '@/components/settings/McpServerCard.vue';
import NwMcpServerPanel from '@/components/settings/NwMcpServerPanel.vue';
import McpServerFormDialog from '@/components/settings/McpServerFormDialog.vue';
import McpToolsDialog from '@/components/settings/McpToolsDialog.vue';
import GitCredentialPanel from '@/components/settings/GitCredentialPanel.vue';
import CalendarConfigPanel from '@/components/settings/CalendarConfigPanel.vue';
import EmailConfigPanel from '@/components/settings/EmailConfigPanel.vue';
import WebDavConfigPanel from '@/components/settings/WebDavConfigPanel.vue';
import GitHubConfigPanel from '@/components/settings/GitHubConfigPanel.vue';
import MemoryAuditPanel from '@/components/settings/MemoryAuditPanel.vue';
import InsightsDashboard from '@/components/settings/InsightsDashboard.vue';
import PluginPanel from '@/components/settings/PluginPanel.vue';
import HookPanel from '@/components/settings/HookPanel.vue';
import OfficeTemplatePanel from '@/components/settings/OfficeTemplatePanel.vue';
import ErrorLedgerPanel from '@/components/settings/ErrorLedgerPanel.vue';
import EmptyState from '@/components/common/EmptyState.vue';
import { useAppStore } from '@/stores/app';
import { useHermesMemoryStore } from '@/stores/hermesMemory';
import { useModelsStore } from '@/stores/models';
import { useChatStore } from '@/stores/chat';
import { useTaskNotificationsStore } from '@/stores/taskNotifications';
import { Plus, Refresh, Cpu, Box, Connection } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { SETTINGS_LINKS } from '@/components/layout/nav-config';
import { useBackupManager } from '@/composables/useBackupManager';
import { useAutoUpdater } from '@/composables/useAutoUpdater';
import { useProviderManager } from '@/composables/useProviderManager';
import { useMcpServers } from '@/composables/useMcpServers';
import { useSandboxApproval } from '@/composables/useSandboxApproval'
import { useVisionSettings } from '@/composables/useVisionSettings';
import { useAudioSettings } from '@/composables/useAudioSettings';
import { useAudioCliSettings } from '@/composables/useAudioCliSettings';
import { useEmbeddingConfig } from '@/composables/useEmbeddingConfig';
import { useShortcutConfig } from '@/composables/useShortcutConfig';
import { useCoreMemory } from '@/composables/useCoreMemory';
import { useCostBudgetPanel } from '@/composables/useCostBudgetPanel';
import { useAppearanceSettings } from '@/composables/useAppearanceSettings';
import { useWindowModeSettings } from '@/composables/useWindowModeSettings';
import { useGatewayToken } from '@/composables/useGatewayToken';
import { useAutostartSettings } from '@/composables/useAutostartSettings';
import { useScheduleNotifySettings } from '@/composables/useScheduleNotifySettings';
import { useWebFetchNetworkPolicy } from '@/composables/useWebFetchNetworkPolicy';
import { useSettingsNavigation } from '@/composables/useSettingsNavigation';

const { t } = useI18n();

/**
 * v4.9：路由层把 /im-management 等四条配置路由统一渲染为本组件，并通过该 prop
 * 告知应选中哪个配置项 —— 这样深链与 e2e 直达仍落在设置页内嵌面板里，
 * 不再出现「点配置入口 → 整页跳走」的割裂感。
 */
const props = defineProps<{ initialConfigPath?: string }>();

/* inc-465: 深链配置路由(/im-management、/settings/im-accounts)页头跟随模块身份,
   消解模块页复用「系统设置」页头(实测 im 深链 h1 为系统设置) */
const headerTitle = computed(() =>
  props.initialConfigPath === '/im-management' || props.initialConfigPath === '/settings/im-accounts'
    ? t('imManagement.title')
    : t('settings.title')
);
const headerDesc = computed(() =>
  props.initialConfigPath === '/im-management' || props.initialConfigPath === '/settings/im-accounts'
    ? t('imManagement.subtitle')
    : t('settings.pageDesc')
);
const route = useRoute(); // inc-410: ?sec 分区深链消费

const appStore = useAppStore();
const hermesMemoryStore = useHermesMemoryStore();
const modelsStore = useModelsStore();
// 成本预算面板簇(useCostBudgetPanel):状态文案(四档)/上限即时生效/停用/刷新 ——
// store 实例一并透出,模板 costBudget.dailyLimitUsd 绑定名不变
const {
  costBudget,
  budgetStatusText,
  handleBudgetLimitChange,
  handleBudgetDisable,
  refreshBudgetStatus,
} = useCostBudgetPanel();

// 本地备份（无账号云同步）—— 状态与处理函数自 composable 拆出, 模板绑定名不变
const {
  backupList,
  backupIncludeKeys,
  backupBusy,
  formatBackupTime,
  formatBackupSize,
  refreshBackupList,
  handleBackupCreate,
  handleBackupRestore,
  handleBackupImport,
  handleBackupExport,
  handleBackupShow,
  handleBackupOpenFolder,
} = useBackupManager({ t });
// 外观设置簇(useAppearanceSettings):主题选择/选项/切换与语言选择/选项/切换 —— 模板绑定名不变
const {
  selectedTheme,
  themeOptions,
  languageOptions,
  currentLocale,
  showThinking,
  handleThemeChange,
  handleLanguageChange,
  handleShowThinkingChange,
} = useAppearanceSettings({ t });
// 窗口模式簇(useWindowModeSettings):窗口置顶/贴边隐藏开关(inc-166:主进程设置+持久化+启动应用
// 链路此前齐备,渲染端零调用点致窗口模式不可改)
const {
  alwaysOnTop,
  edgeHide,
  loadWindowMode,
  handleAlwaysOnTopChange,
  handleEdgeHideChange,
} = useWindowModeSettings({ t });
// 网关访问令牌簇(useGatewayToken):inc-168 —— gateway:auth-token IPC 面此前齐备但
// 产品端零消费,外部集成方无从取得令牌(401 guidance 指向磁盘密文文件亦误导)
const {
  token: gatewayTokenValue,
  status: gatewayTokenStatus,
  errorMessage: gatewayTokenErrorMessage,
  revealed: gatewayTokenRevealed,
  copied: gatewayTokenCopied,
  maskedValue: gatewayTokenMasked,
  loadGatewayToken,
  toggleReveal: toggleGatewayTokenReveal,
  copyGatewayToken: handleCopyGatewayToken,
} = useGatewayToken({ t });
// 开机自启簇(useAutostartSettings):inc-169 —— 此前为纯装饰开关(局部 ref 翻转,无持久化无主进程消费);
// 现接 app:isAutoLaunch/app:setAutoLaunch(OS 登录项为真源,非打包环境失败关闭)
const {
  autostart,
  loadAutostart,
  handleAutostartChange,
} = useAutostartSettings({ t });
// 【inc-429】调度通知开关簇:三语义开关(fail/expire/success)写 ConfigStore
// schedule.notify.*,ScheduleNotifier 发射前读取(开关关 = 该语义不发 intent)。
const {
  notifyFail,
  notifyExpire,
  notifySuccess,
  loadScheduleNotifySettings,
  handleScheduleNotifyChange,
} = useScheduleNotifySettings();
// 【inc-472】任务完成通知开关:对话任务完成的浮层/系统通知(ConfigStore chat.notify.taskDone)。
const taskNotifyStore = useTaskNotificationsStore();
const taskNotifyEnabled = computed(() => taskNotifyStore.enabled);
function handleTaskNotifyChange(next: boolean): void {
  void taskNotifyStore.setEnabled(next);
}
// 【inc-430】回退与分叉设置簇:chatStore 为单一真源(rewindUndoSeconds/rewindConfirm 主进程侧持久化)
const chatStore = useChatStore();
const rewindConfirmOn = computed(() => chatStore.settings.rewindConfirm ?? true);
function handleRewindUndoSecondsChange(v: unknown): void {
  const num = Number(v);
  const next = Number.isFinite(num) && num >= 0 ? Math.min(60, Math.round(num)) : 10;
  void chatStore.updateSettings({ rewindUndoSeconds: next });
}
function handleRewindConfirmChange(next: boolean): void {
  void chatStore.updateSettings({ rewindConfirm: next });
}
// inc-352: 恢复模式路径接线 —— 「重启到安全模式」(requestSafeMode 一次性请求 + relaunch;
// 请求落盘持久, 下次启动 beginBoot 消费 reason='requested'; 确认框循 settings 子面板 ElMessageBox 惯例)
const safeModeRestarting = ref(false);
async function handleSafeModeRestart(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      t('settings.safeModeRestartConfirm'),
      t('settings.safeModeRestartLabel'),
      {
        type: 'warning',
        confirmButtonText: t('common.confirm'),
        cancelButtonText: t('common.cancel'),
      },
    );
  } catch {
    return;
  }
  safeModeRestarting.value = true;
  try {
    const result = await appStore.requestSafeMode();
    if (!result.success) {
      safeModeRestarting.value = false;
      ElMessage.error(t('settings.safeModeRestartFail', { error: result.error ?? '' }));
    }
  } catch (e) {
    safeModeRestarting.value = false;
    ElMessage.error(t('settings.safeModeRestartFail', { error: String(e) }));
  }
  // inc-373: 请求面后刷新可见面(成功且窗口存活时挂起提示即时可见; 失败时如实无挂起)
  void loadSafeModeRequestState();
}

// inc-372: 安全模式请求取消面 —— 取消待处理的一次性请求(诚实返回 data.canceled:
// 是否有待取消请求; 无 relaunch 副作用, 挂起窗口内可随时撤销)
const safeModeCanceling = ref(false);
async function handleSafeModeCancel(): Promise<void> {
  safeModeCanceling.value = true;
  try {
    const result = await appStore.cancelSafeModeRequest();
    if (result.success) {
      ElMessage.success(
        result.data?.canceled ? t('settings.safeModeCanceled') : t('settings.safeModeCancelNone'),
      );
    } else {
      ElMessage.error(t('settings.safeModeCancelFail', { error: result.error ?? '' }));
    }
  } catch (e) {
    ElMessage.error(t('settings.safeModeCancelFail', { error: String(e) }));
  } finally {
    safeModeCanceling.value = false;
  }
  // inc-373: 取消面后刷新可见面(挂起提示诚实更新)
  void loadSafeModeRequestState();
}
// inc-373: 安全模式请求状态可见面 —— runtimeInfo.safeModeRequested 挂起态观测
// (pisper staleSentinel 询问界面先例 + StackDock getLaunchInfo 状态透出先例; 与 inc-372 取消面成对: 可见 + 可撤销)
const safeModeRequestPending = ref(false);
const safeModeRequestReason = ref<string | null>(null);
async function loadSafeModeRequestState(): Promise<void> {
  const state = await appStore.fetchSafeModeRequestState();
  if (state) {
    safeModeRequestPending.value = state.requested;
    safeModeRequestReason.value = state.reason;
  }
}
// web_fetch 内网放行开关簇(useWebFetchNetworkPolicy,inc-194):SSRF 守卫显式放行配置接线
const {
  allowPrivate,
  loadWebFetchNetworkPolicy,
  handleWebFetchAllowPrivateChange,
} = useWebFetchNetworkPolicy();
const showFeedbackModal = ref(false);

// v4.4: setting-row 列表用
const defaultModelId = ref<string>('');
// 执行安全与审批簇(useSandboxApproval):沙箱档位/自动审查/工作目录/网络归因
const {
  sandboxTier,
  autoReviewEnabled,
  workspaceDirs,
  defaultProjectDir,
  workspaceDirsSaved,
  workspaceDirsError,
  networkAttributionEnabled,
  networkAttributionRunning,
  networkAttributionPort,
  sandboxTierOptions,
  sandboxTierDesc,
  loadNetworkAttribution,
  handleNetworkAttributionChange,
  loadApprovalConfig,
  handleSandboxTierChange,
  handleAutoReviewChange,
  handlePickWorkspaceDir,
  handleRemoveWorkspaceDir,
} = useSandboxApproval();

// 快捷键簇(useShortcutConfig):全局快捷键加载/inline 自动保存/恢复默认
const {
  shortcutConfig,
  loadShortcutConfig,
  resetShortcutConfig,
} = useShortcutConfig({ t });

// 视觉模型配置簇(useVisionSettings):screen/浏览器截图理解的 provider+model 选择
const {
  visionProviderOptions,
  visionProvider,
  visionModel,
  loadVisionSettings,
  saveVisionSettings,
} = useVisionSettings({ t });

// 入站语音转写配置簇(useAudioSettings, inc-343):OpenAI 兼容转写面 provider+model
const { audioProviderOptions, audioProvider, audioModel, audioMaxDurationSeconds, audioMaxBytesMb, audioMaxChars, audioProviderNormalizeFormat, audioProviderChunkedUpload, audioProviderSegmentMode, audioVadNoiseDb, audioVadMinSilenceSeconds, audioVadPreset, subtitleTranslateTarget, loadAudioSettings, saveAudioSettings } = useAudioSettings({ t });

// 本地 CLI 转写回退配置簇(useAudioCliSettings, inc-344):whisper 族 CLI 回退转写
const { cliCommand, cliArgs, cliWavRequired, cliLanguage, cliPrompt, cliVadSegmentMode, cliVadNoiseDb, cliVadMinSilenceSeconds, cliDiagnosing, cliActiveDiagnostic, cliDiagnosticFromStartup, cliStartupDiagnosticAt, loadAudioCliSettings, loadAudioCliStartupDiagnostic, saveAudioCliSettings, runAudioCliDiagnostic, cliDiagnosticHistory, cliHistoryLoading, loadAudioCliDiagnosticHistory, cliHistoryRows, formatHistoryTimestamp, formatHistoryFindings, formatFindingMessage, formatFindingFixHint, formatFindingCategory, formatHistorySource, cliHistoryExpandedRows, toggleCliHistoryRow, cliHistoryExporting, exportAudioCliDiagnosticHistory, cliHistoryImporting, importAudioCliDiagnosticHistory, cliDialogMemoryClearing, clearAudioCliDialogMemory, cliFindingSeverityShown, cliFindingCheckIdFilter, cliFindingSeverityCounts, cliFindingCheckIdOptions, cliFindingCategoryFilter, cliFindingCategoryOptions, loadAudioCliFilterSettings, cliPanelFindings, cliAcknowledgedCheckIds, cliAcknowledgedExpanded, cliAcknowledgedHiddenCount, acknowledgeCliFinding, unacknowledgeCliFinding, clearCliAcknowledgedFindings, loadAudioCliAcknowledgedSettings } = useAudioCliSettings({ t });

/** inc-365: finding severity 呈现色(error=danger / warning=warning / info 及其他=regular;
 * warning 级检查面呈现闭环 —— 两渲染环活动面板与历史行展开共用)。 */
function findingSeverityColor(severity: string): string {
  if (severity === 'error') return 'var(--el-color-danger)'
  if (severity === 'warning') return 'var(--el-color-warning)'
  return 'var(--el-text-color-regular)'
}

// 模型管理簇(useProviderManager):对话框状态 / 表单数据与校验规则 /
// provider 增删改与启停 / 连通测试与模型拉取 / 模型列表编辑
const {
  modelDialogVisible,
  modelTestDialogVisible,
  modelSubmitting,
  isEditingModel,
  modelFormRef,
  modelTestResult,
  modelFormData,
  manageModelsDialogVisible,
  currentProvider,
  editingModels,
  newModelId,
  modelFormRules,
  isVolcEngineProvider,
  isVolcEngineForm,
  getProviderIcon,
  getProviderTypeName,
  handleTypeChange,
  handleAddProvider,
  handleEditProvider,
  handleModelSubmit,
  handleToggleProvider,
  isTogglingProvider,
  handleTestProvider,
  handleFetchModels,
  handleManageModels,
  addModel,
  removeModel,
  ensureChatCapability,
  saveModels,
  handleDeleteProvider,
} = useProviderManager({ t });

const allProviderOptions = computed(() => {
  const templates = [...modelsStore.providerTemplates];
  // 确保自定义选项始终在最后
  if (!templates.find(t => t.type === 'custom')) {
    templates.push({ name: t('models.customOption'), type: 'custom', defaultConfig: {} });
  }
  return templates;
});

// 关于 / 自动更新 —— 状态与处理函数自 composable 拆出, 模板绑定名不变
// inc-455: 构建期戳记 —— 标签页停在旧 bundle 时版本行立即暴露(旧包显示旧构建时间)
const buildTime: string = __BUILD_TIME__;

const {
  appVersion,
  updateStatus,
  availableVersion,
  updateError,
  isChecking,
  isDownloading,
  loadAppVersion,
  handleCheckUpdate,
  handleDownloadUpdate,
  handleInstallUpdate,
  bindAutoUpdaterEvents,
} = useAutoUpdater({ t });

// 核心记忆簇(useCoreMemory):输入防抖保存/显式保存/清空全部记忆
const {
  handleCoreMemoryChange,
  saveCoreMemory,
  clearAllMemories,
} = useCoreMemory({ t });

// 嵌入后端配置簇(useEmbeddingConfig):M3-A 真实向量后端的表单/检测/密钥清除/连通探针
const {
  embeddingForm,
  embeddingRealVectors,
  embeddingApiKeyConfigured,
  localEmbeddingModels,
  embeddingProbe,
  loadEmbeddingConfig,
  detectLocalEmbeddingModels,
  saveEmbeddingConfig,
  clearEmbeddingApiKey,
  testEmbeddingBackend,
  embeddingProbeTitle,
  embeddingProbeDetail,
} = useEmbeddingConfig({ t });

// MCP server 管理簇(useMcpServers):列表加载 / 新增-编辑对话框 / 保存 / 删除确认门 / 连接测试 /
// 运行态映射(inc-172) / 运行时控制(inc-174)
const {
  mcpServers,
  mcpStatusByName,
  mcpDialogVisible,
  editingServer,
  mcpControlPending,
  loadMcpServers,
  openAddDialog,
  openEditDialog,
  handleSaveMcp,
  handleDeleteServer,
  handleTestServer,
  handleStartServer,
  handleStopServer,
  handleStartAllEnabled,
  handleStopAll,
  mcpToolsDialogVisible,
  inspectedServerName,
  inspectedTools,
  inspectedPrompts,
  inspectedResources,
  mcpToolsLoading,
  handleInspectServer,
  inspectResourceDetail,
  handleViewResource,
  closeResourceDetail,
  inspectPromptDetail,
  handleRenderPrompt,
  handleGeneratePrompt,
  closePromptDetail,
} = useMcpServers();
// 设置导航簇(useSettingsNavigation):activeTab/侧栏 navGroups/配置中心内嵌面板映射/
// 路由同步与焦点切换 —— 模板绑定名不变;mcpServers 经参数注入同一实例
const {
  activeTab,
  navGroups,
  embeddedConfigPath,
  embeddedConfigComponent,
  selectConfig,
  focusSiblingTab,
} = useSettingsNavigation({ t, mcpServers, initialConfigPath: props.initialConfigPath });

// inc-410: ?sec=<anchor> 分区深链;inc-411: ?row=<key> 行级深链优先(带落点脉冲高亮),
// 行缺失/非法时回退分区锚点;全部面板 v-show(DOM 常驻),挂载后直接滚动;
// 应用内 query 变化由 watch 补滚;非法/缺省锚点静默忽略(fail-open)。
let rowFlashTimer: ReturnType<typeof setTimeout> | undefined;

function flashTargetRow(el: HTMLElement): void {
  // 先清旧高亮(连续深链不残留双高亮),再脉冲提示「你被带到了这一行」
  // (VS Code Settings 搜索落点高亮先例);全局 prefers-reduced-motion 规则已压缩该动画。
  document.querySelectorAll('.settings-row--target').forEach((n) => n.classList.remove('settings-row--target'));
  el.classList.add('settings-row--target');
  if (rowFlashTimer) clearTimeout(rowFlashTimer);
  rowFlashTimer = setTimeout(() => el.classList.remove('settings-row--target'), 3000);
}

function consumeDeepAnchor(): void {
  const q = route.query as Record<string, unknown> | undefined;
  const row = q?.row;
  if (typeof row === 'string' && row) {
    const rowEl = document.getElementById(`settings-row-${row}`);
    if (rowEl) {
      rowEl.scrollIntoView({ block: 'center' });
      flashTargetRow(rowEl);
      return;
    }
  }
  const sec = q?.sec;
  if (typeof sec !== 'string' || !sec) return;
  const secEl = document.getElementById(`settings-sec-${sec}`);
  if (secEl) secEl.scrollIntoView({ block: 'start' });
}

onMounted(() => {
  void nextTick(() => { consumeDeepAnchor(); });
});

watch(() => [route.query.sec, route.query.row], () => {
  void nextTick(() => { consumeDeepAnchor(); });
});

onMounted(async () => {
  // 【inc-430】设置页可被深链直达 —— chatStore.initialize 仅 Chat.vue 调用,
  // 此处补拉一次聊天设置,保证回退分区展示的是持久值而非缺省
  void chatStore.fetchSettings();
  loadShortcutConfig();
  void loadWindowMode();
  void loadAutostart();
  void loadScheduleNotifySettings();
  void taskNotifyStore.load();
  void loadSafeModeRequestState();
  void loadGatewayToken();
  hermesMemoryStore.fetchMemories();
  loadEmbeddingConfig();
  void loadApprovalConfig();
  void loadNetworkAttribution();
  void loadWebFetchNetworkPolicy();
  await Promise.all([
    modelsStore.fetchProviders(),
    modelsStore.fetchProviderTemplates()
  ]);
  await loadMcpServers();
  loadAppVersion();
  bindAutoUpdaterEvents();
  void refreshBackupList();
  void loadVisionSettings();
  void loadAudioSettings();
  void loadAudioCliSettings();
  void loadAudioCliFilterSettings();
  void loadAudioCliAcknowledgedSettings();
  void loadAudioCliStartupDiagnostic();
});
</script>

<style lang="scss" scoped src="./Settings.scss"></style>
