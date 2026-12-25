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
        <!-- inc-474 IA 精简(v6): 侧栏 8 平铺条目,无分组标题/配置中心块。
             按钮契约不变: settings-tab-${key} id / role=tab / aria / 方向键焦点切换。 -->
        <button
          v-for="tab in navTabs"
          :key="tab.key"
          type="button"
          role="tab"
          :id="`settings-tab-${tab.key}`"
          :aria-selected="activeTab === tab.key"
          :aria-controls="`settings-panel-${tab.key}`"
          :tabindex="activeTab === tab.key ? 0 : -1"
          :class="['settings-nav__btn', { 'is-active': activeTab === tab.key }]"
          @click="selectEntry(tab.key)"
          @keydown.up.prevent="focusSiblingTab(-1)"
          @keydown.down.prevent="focusSiblingTab(1)"
        >
          <span class="settings-nav__label">{{ tab.label }}</span>
          <span v-if="tab.count" class="settings-nav__count">{{ tab.count }}</span>
          <span v-if="tab.badge" class="settings-nav__tag">{{ tab.badge }}</span>
        </button>
      </nav>

      <div class="settings-panels">
        <!-- 【inc-474】IM 管理与权限管理内嵌面板 —— 左侧平铺条目选中,右侧切换,不整页跳转。
             必须是 .settings-panels 直接子级(与其它 panel 同级),否则被 v-show=false 的 panel 包住整体隐藏。 -->
        <div
          v-show="activeTab === 'im'"
          id="settings-panel-im"
          class="settings-panel"
          role="tabpanel"
          aria-labelledby="settings-tab-im"
        >
          <div class="tab-content">
            <ImManagement embedded />
          </div>
          <div class="tab-content tab-content--section">
            <ImAccounts embedded />
          </div>
        </div>

        <div
          v-show="activeTab === 'perm'"
          id="settings-panel-perm"
          class="settings-panel"
          role="tabpanel"
          aria-labelledby="settings-tab-perm"
        >
          <div class="tab-content">
            <Permissions embedded />
          </div>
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
                New World v{{ appVersion || appStore.version }} · {{ t('settings.basicDesc') }}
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

            <!-- 【inc-474】对话与回退分区:思维链显示 + 回退两行(原 general 的 show-thinking 与独立 rewind 分区并入) -->
            <div class="settings-h" style="margin-top: var(--space-md)">
              <h2>{{ t('catalog.section.chat') }}</h2>
              <div class="settings-h__desc">{{ t('settings.chatSectionDesc') }}</div>
            </div>

            <section class="settings-section" id="settings-sec-chat">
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
</div>
        </div>

        <div
          v-show="activeTab === 'ext'"
          id="settings-panel-ext"
          class="settings-panel"
          role="tabpanel"
          aria-labelledby="settings-tab-ext"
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
            <!-- 【inc-474】扩展页签合并:插件 + Hooks + Office 模板(原三个独立页签) -->
            <div class="tab-content--section">
              <PluginPanel />
            </div>
            <div class="tab-content--section" id="settings-sec-hooks">
              <HookPanel />
            </div>
            <div class="tab-content--section">
              <OfficeTemplatePanel />
            </div>
          </div>
        </div>

        <div
          v-show="activeTab === 'conn'"
          id="settings-panel-conn"
          class="settings-panel"
          role="tabpanel"
          aria-labelledby="settings-tab-conn"
        >
          <div class="tab-content">
            <GitCredentialPanel />
            <!-- 【inc-474】连接页签合并:日历 + 邮箱 + 云盘 + GitHub(原四个独立页签) -->
            <div class="tab-content--section">
              <CalendarConfigPanel />
            </div>
            <div class="tab-content--section">
              <EmailConfigPanel />
            </div>
            <div class="tab-content--section">
              <WebDavConfigPanel />
            </div>
            <div class="tab-content--section">
              <GitHubConfigPanel />
            </div>
          </div>
        </div>


        <div
          v-show="activeTab === 'data'"
          id="settings-panel-data"
          class="settings-panel"
          role="tabpanel"
          aria-labelledby="settings-tab-data"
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
            <!-- 【inc-474】数据页签合并:备份 + 观测看板(原独立 data/insight 页签) -->
            <div class="tab-content--section" data-testid="backup-panel">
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
            <div class="tab-content--section">
              <InsightsDashboard />
            </div>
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
      </div>
    </div>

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
import ImManagement from '@/views/ImManagement.vue';
import Permissions from '@/views/Permissions.vue';
import ImAccounts from '@/views/ImAccounts.vue';
import EmptyState from '@/components/common/EmptyState.vue';
import { useAppStore } from '@/stores/app';
import { useHermesMemoryStore } from '@/stores/hermesMemory';
import { useModelsStore } from '@/stores/models';
import { useChatStore } from '@/stores/chat';
import { useTaskNotificationsStore } from '@/stores/taskNotifications';
import { Plus, Refresh, Connection } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { useBackupManager } from '@/composables/useBackupManager';
import { useAutoUpdater } from '@/composables/useAutoUpdater';
import { useMcpServers } from '@/composables/useMcpServers';
import { useSandboxApproval } from '@/composables/useSandboxApproval'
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
// 设置导航簇(useSettingsNavigation):activeTab/侧栏 navTabs(平铺 8 项)/selectEntry/
// 路由同步与焦点切换 —— 模板绑定名不变;mcpServers 经参数注入同一实例
const {
  activeTab,
  navTabs,
  selectEntry,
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
  await modelsStore.fetchProviders();
  await loadMcpServers();
  loadAppVersion();
  bindAutoUpdaterEvents();
  void refreshBackupList();
});
</script>

<style lang="scss" scoped src="./Settings.scss"></style>
