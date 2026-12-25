<template>
  <div class="skills-page">
    <div class="page-header">
      <div class="page-header-left">
        <h1 class="page-title">{{ t('skillsView.title') }}</h1>
        <p class="page-desc">{{ t('skillsView.desc') }}</p>
      </div>
      <div class="page-header-right">
        <el-button type="primary" @click="handleDeduplicate" :loading="loadingDeduplicate">
          <el-icon><MagicStick /></el-icon>
          {{ t('skillsView.dedup') }}
        </el-button>
        <el-button @click="showImportDialog = true">
          <el-icon><Upload /></el-icon>
          {{ t('skillsView.importSkill') }}
        </el-button>
        <el-button @click="handleExportSkills" data-testid="skills-export">
          <el-icon><Download /></el-icon>
          {{ t('skillsView.exportSkill') }}
        </el-button>
        <!-- inc-178:重新扫描 —— skills:list 只回内存缓存不重扫磁盘,
             应用外往技能目录增删文件后此前只能重启;reload 真实重扫,无需重启。 -->
        <el-button :loading="rescanning" :title="t('skillsView.rescanTitle')" @click="handleRescan">
          <el-icon><Refresh /></el-icon>
          {{ t('skillsView.rescan') }}
        </el-button>
        <!-- 【M4-X】原「浏览 ClawHub 市场」按钮已删:
             ① 它指向的本地模拟市场没了(那套是死的);
             ② 「开源技能库」卡片**就在本页**,按钮是多余的一跳;
             ③ 自建仓库(私有技能仓库)是另一件事 —— 低频,放到侧栏/命令面板即可。 -->
      </div>
    </div>

    <!-- 技能过多提示 -->
    <el-alert
      v-if="skills.length > 20"
      :title="t('skillsView.manySkills')"
      type="warning"
      :closable="true"
      style="margin-bottom: var(--space-md);"
    />

    <!-- 技能提案横幅 -->
    <div v-if="pendingProposal" class="proposal-banner" data-testid="proposal-banner">
      <div class="banner-content">
        <el-icon class="banner-icon" :size="22" color="var(--accent-base)"><MagicStick /></el-icon>
        <div class="banner-text">
          <div class="banner-title">{{ t('skillsView.banner.title') }}</div>
          <div class="banner-desc">{{ t('skillsView.banner.desc', { name: pendingProposal.name }) }}</div>
          <div v-if="pendingProposal.triggerCondition" class="banner-condition">
            {{ t('skillsView.banner.condition', { condition: pendingProposal.triggerCondition }) }}
          </div>
        </div>
        <div class="banner-actions">
          <el-button type="primary" size="small" @click="handleAcceptProposal">{{ t('skillsView.saveSkill') }}</el-button>
          <el-button size="small" text @click="handleDismissProposal">{{ t('skillsView.dismiss') }}</el-button>
          <el-button size="small" text @click="showProposalDetail = true">{{ t('skillsView.viewDetail') }}</el-button>
        </div>
        <!-- #007 H1: 提案年龄提示 (createdAt 字段已显示, 订单 d④ 诚实文案; 超期由 handleNewProposal 拒绝) -->
        <div class="banner-expiry" data-testid="proposal-expiry">{{ t('skillsView.banner.expiry', { age: proposalAgeText }) }}</div>
      </div>
    </div>

    <!-- 重启提示 -->
    <el-alert
      v-if="showNeedsRestartNotice"
      :title="t('skillsView.needsRestart')"
      type="warning"
      :closable="true"
      @close="showNeedsRestartNotice = false"
      style="margin-bottom: var(--space-lg);"
    />

    <div class="skills-content">
      <div v-if="skills.length > 0" class="skills-grid">
        <SkillCard
          v-for="skill in skills"
          :key="skill.id"
          :skill="skill"
          @toggle="handleToggleSkill"
          @manage="openSkillEvolution"
          @approve-security="handleApproveSecurity"
          @delete="handleDeleteSkill"
        />
      </div>

      <!-- inc-465: 手搓空态收敛到统一 EmptyState 组件(与模型/定时页同族同节奏) -->
      <EmptyState
        v-else
        glyph="globe"
        :title="t('skillsView.empty.title')"
        :description="t('skillsView.empty.desc')"
      >
        <template #action>
          <el-button type="primary" @click="showImportDialog = true">
            {{ t('skillsView.importSkill') }}
          </el-button>
        </template>
      </EmptyState>
    </div>

    <div v-if="skills.length > 0" class="page-footer">
      <div class="stats-bar">
        <span class="stat-item">
          {{ t('skillsView.stats.loadedPrefix') }} <strong>{{ skills.length }}</strong> {{ t('skillsView.stats.loadedSuffix') }}
        </span>
        <span class="stat-item">
          <strong>{{ enabledCount }}</strong> {{ t('skillsView.stats.enabledSuffix') }}
        </span>
      </div>
    </div>

    <!--
      【M3-D】技能目录 —— 用户自己的技能目录也能被扫到。
      此前只有 userData/skills 一个目录(导入的 / 自学习生成的),
      用户项目里的技能目录完全看不到。
    -->
    <section class="skills-sec skills-dir-card">
      <div class="section-head">
        <h3 class="section-title">{{ t('skillsView.dir.title') }}</h3>
        <el-button size="small" @click="addSkillDirectory">
          <el-icon><Plus /></el-icon>
          {{ t('skillsView.dir.add') }}
        </el-button>
      </div>

      <div class="dir-primary">
        <span class="dir-label">{{ t('skillsView.dir.primary') }}</span>
        <!-- 【设计审计 #P1-5】原始路径是开发者信息 → 默认显示"内置目录", 完整路径 hover 查看 -->
        <code class="dir-path" :title="storageInfo?.primaryDir || ''">
          {{ t('skillsView.dir.builtin') }}
        </code>
        <el-tag size="small" type="info">{{ storageInfo?.primaryCount ?? 0 }}</el-tag>
      </div>

      <div v-if="(storageInfo?.extraDirs?.length ?? 0) > 0" class="dir-extras">
        <div v-for="d in storageInfo.extraDirs" :key="d.dir" class="dir-extra">
          <code class="dir-path">{{ d.dir }}</code>
          <el-tag size="small" :type="d.exists ? 'info' : 'danger'">
            {{ d.exists ? d.count : t('skillsView.dir.missing') }}
          </el-tag>
          <el-button size="small" text type="danger" @click="removeSkillDirectory(d.dir)">
            {{ t('skillsView.dir.remove') }}
          </el-button>
        </div>
      </div>
      <p v-else class="dir-empty">{{ t('skillsView.dir.empty') }}</p>

      <!-- 添加前的预览:先让用户看见这个目录里有什么技能 -->
      <div v-if="dirPreview" class="dir-preview">
        <div class="dir-preview-head">
          <code class="dir-path">{{ dirPreview.path }}</code>
          <el-tag size="small" type="success">{{ dirPreview.skills.length }}</el-tag>
        </div>
        <div v-if="dirPreview.skills.length === 0" class="dir-preview-empty">
          {{ t('skillsView.dir.previewEmpty') }}
        </div>
        <div v-else class="dir-preview-list">
          <!-- inc-81: 结构有问题的技能标签标黄,title 列出全部问题说明;健康技能保持原样。
               title 由原生 span 承载 —— 该版本 el-tag 不透传 attr(与 SkillCard 徽标同一修正)。
               inc-82: 安全扫描发现(security)并入标黄口径。 -->
          <span
            v-for="s in dirPreview.skills"
            :key="s.id"
            :title="previewIssueText(s) || undefined"
            style="margin: 2px; display: inline-block;"
          >
            <el-tag size="small" :type="previewIssueText(s) ? 'warning' : undefined">
              {{ s.name || s.id }}
            </el-tag>
          </span>
        </div>
        <div class="dir-preview-actions">
          <el-button size="small" type="primary" @click="confirmAddSkillDirectory">
            {{ t('skillsView.dir.confirmAdd') }}
          </el-button>
          <el-button size="small" @click="dirPreview = null">{{ t('common.cancel') }}</el-button>
        </div>
      </div>
    </section>

    <!--
      【M4-X】开源技能库 —— 联网时自动去开源技能库寻找并推荐,用户点下载。
      此前**没有一条能用的路**:ClawHub 是本地模拟市场(「下载」按钮是 stub),
      远程 registry 指向 example.com 占位符 —— 技能只能手工导入。
      索引落盘缓存 → 搜索/推荐**断网也能用**;只有「下载安装」需要网络。
      手动添加(本地文件/文件夹/压缩包)**任何时候都能用**。
    -->
    <section class="skills-sec skills-hub-card">
      <div class="section-head">
        <h3 class="section-title">{{ t('skillsView.hub.title') }}</h3>
        <el-button size="small" @click="openSourcesDialog">{{ t('skillsView.hub.manageSources') }}</el-button>
        <el-button size="small" :loading="hubRefreshing" @click="refreshHubIndex">
          <el-icon><Refresh /></el-icon>
          {{ t('skillsView.hub.refresh') }}
        </el-button>
      </div>

      <el-input
        v-model="hubQuery"
        :placeholder="t('skillsView.hub.searchPlaceholder')"
        clearable
        :prefix-icon="Search"
        style="margin-bottom: var(--space-sm);"
        @input="onHubQueryInput"
        @keyup.enter="searchHub"
        @clear="searchHub"
      />

      <!-- 索引状态:如实说明这是缓存还是刚拉的 —— 别让用户以为是实时结果 -->
      <p v-if="hubIndex" class="dir-empty">
        {{ t('skillsView.hub.indexCount', { count: hubIndex.count }) }}
        <template v-if="hubSearched"> · {{ t('skillsView.hub.resultCount', { count: hubItems.length }) }}</template>
        <template v-if="hubIndex.fetchedAt">
          · {{ t('skillsView.hub.updatedAt') }} {{ formatHubTime(hubIndex.fetchedAt) }}
        </template>
        <template v-if="hubIndex.sources?.some((s: any) => !s.ok)">
          · <span style="color: var(--danger);">
            {{ t('skillsView.hub.sourcesDown') }}{{ hubIndex.sources.filter((s: any) => !s.ok).map((s: any) => s.name).join(listSeparator()) }}
          </span>
        </template>
      </p>
      <p v-else class="dir-empty">{{ t('skillsView.hub.noIndex') }}</p>

      <div v-if="hubItems.length === 0 && hubSearched" class="dir-empty">
        {{ t('skillsView.hub.noResults') }}
      </div>

      <div v-else class="hub-list">
        <div v-for="item in hubItems" :key="item.id" class="hub-item">
          <div class="hub-item-main">
            <div class="hub-item-title">
              <span class="hub-item-name">{{ item.name }}</span>
              <el-tag v-if="item.official" size="small" type="warning" effect="dark">{{ t('skillsView.hub.official') }}</el-tag>
              <el-tag size="small" type="info">{{ item.sourceId }}</el-tag>
              <el-tag v-if="isHubInstalled(item)" size="small" type="success" effect="plain">{{ t('skillsView.hub.installed') }}</el-tag>
              <el-tag v-for="tag in (item.tags || []).slice(0, 4)" :key="tag" size="small" type="success" style="margin-left: var(--space-xs);">
                {{ tag }}
              </el-tag>
            </div>
            <div class="hub-item-desc">{{ item.description }}</div>
            <!-- 【P1 生态入口】元数据只在索引真实提供时展示; 没有评分就如实说"暂无评分" -->
            <div class="hub-item-meta">
              <template v-if="hubRating(item) !== null">
                <span class="hub-rating">★ {{ hubRating(item)?.toFixed(1) }}</span>
              </template>
              <span v-else>{{ t('skillsView.hub.noRating') }}</span>
              <template v-if="item.downloads !== undefined"> · {{ item.downloads }} {{ t('skillsView.hub.downloads') }}</template>
              <template v-if="item.version"> · v{{ item.version }}</template>
              <template v-if="item.category"> · {{ item.category }}</template>
            </div>
            <div v-if="hubInstallError === item.id" class="hub-item-error">{{ t('skillsView.hub.installFailed') }}</div>
          </div>
          <el-button
            size="small"
            type="primary"
            :disabled="isHubInstalled(item)"
            :loading="hubInstalling === item.id"
            @click="installHubSkill(item.id)"
          >
            {{ isHubInstalled(item) ? t('skillsView.hub.installed') : t('skillsView.hub.downloadInstall') }}
          </el-button>
        </div>
      </div>
    </section>

    <!--
      【M4-AD】自定义源管理。
      内置源只读；自定义源可增删，存进配置、重启后仍在。
      校验放在主进程（源地址会被真的去请求，写错只会让人看到"拉取失败"却不知为何）。
    -->
    <el-dialog v-model="sourcesDialog" :title="t('skillsView.sources.title')" width="760px">
      <!-- 【inc-417】行 = 源定义 × 索引运行时状态(sourceRows 合并); 许可证覆盖/最近更新来自 reputation 信号, 缺失显示「—」 -->
      <el-table :data="sourceRows" size="small" style="width: 100%;">
        <el-table-column prop="name" :label="t('common.name')" min-width="140" />
        <el-table-column prop="repo" :label="t('skillsView.sources.colRepo')" min-width="160" />
        <el-table-column :label="t('skillsView.sources.colTrust')" width="130">
          <!-- 【注意】不要用 `#default="{ row }"` 解构:el-table-column 若没被注册(某些测试桩),
               插槽会以 undefined 调用 → 解构直接抛错。用 scope 并做可选链更稳。 -->
          <!-- 【inc-415】信任分级如实呈现:官方=内置且上游维护;内置·社区=公开仓库,未经本项目审核;
               自定义·未审核=用户自行添加的地址。安装确认门(useSkillHub)会按级别披露。 -->
          <template #default="scope">
            <el-tag size="small" :type="scope?.row?.builtin ? (scope?.row?.official ? 'warning' : 'info') : 'danger'">
              {{ scope?.row?.builtin ? (scope?.row?.official ? t('skillsView.sources.trustOfficial') : t('skillsView.sources.trustBuiltinCommunity')) : t('skillsView.sources.trustCustom') }}
            </el-tag>
          </template>
        </el-table-column>
        <!-- 【inc-417】元数据透明: 从最近一次索引的条目直接算出, 不是声誉评分; 缺失显示「—」 -->
        <el-table-column :label="t('skillsView.sources.colLicense')" width="96">
          <template #default="scope">
            {{ scope?.row?.licenseCoverageText || '—' }}
          </template>
        </el-table-column>
        <el-table-column :label="t('skillsView.sources.colUpdated')" width="104">
          <template #default="scope">
            {{ scope?.row?.latestDateText || '—' }}
          </template>
        </el-table-column>
        <el-table-column :label="t('common.actions')" width="90">
          <template #default="scope">
            <el-button
              v-if="!scope?.row?.builtin"
              size="small"
              text
              type="danger"
              @click="removeHubSource(scope?.row?.id)"
            >
              {{ t('common.delete') }}
</el-button>
          </template>
        </el-table-column>
      </el-table>

      <!-- 【inc-415】信任模型如实披露:启发式扫描拦已知攻击模式,不构成安全保证 -->
      <div class="dir-empty" style="margin-top: var(--space-sm);">
        {{ t('skillsView.sources.trustNote') }}
      </div>

      <!-- 【inc-417】元数据透明披露: 信号是事实不是评价,「不是声誉评分」写在用户看得见的地方 -->
      <div class="dir-empty" style="margin-top: var(--space-sm);">
        {{ t('skillsView.sources.metaNote') }}
      </div>

      <el-divider content-position="left">{{ t('skillsView.sources.addCustom') }}</el-divider>
      <el-form :model="sourceForm" label-width="88px" size="small">
        <el-form-item :label="t('common.name')">
          <el-input v-model="sourceForm.name" :placeholder="t('skillsView.sources.namePlaceholder')" />
        </el-form-item>
        <el-form-item :label="t('skillsView.sources.colRepo')">
          <el-input v-model="sourceForm.repo" :placeholder="t('skillsView.sources.repoPlaceholder')" />
        </el-form-item>
        <el-form-item :label="t('skillsView.sources.colBranch')">
          <el-input v-model="sourceForm.branch" placeholder="main" />
        </el-form-item>
        <el-form-item :label="t('skillsView.sources.colIndexUrl')">
          <el-input v-model="sourceForm.indexUrl" placeholder="https://raw.githubusercontent.com/.../index.json" />
        </el-form-item>
        <el-form-item :label="t('skillsView.sources.colIndexFormat')">
          <el-select v-model="sourceForm.kind" style="width: 100%;">
            <el-option :label="t('skillsView.sources.kindShelf')" value="shelf-index" />
            <el-option :label="t('skillsView.sources.kindMarketplace')" value="anthropic-marketplace" />
          </el-select>
        </el-form-item>
        <el-form-item>
          <el-button type="primary" :loading="sourceSaving" @click="addHubSource">{{ t('common.save') }}</el-button>
          <span class="dir-empty" style="margin-left: var(--space-sm);">
            {{ t('skillsView.sources.saveHint') }}
          </span>
        </el-form-item>
      </el-form>
    </el-dialog>

    <!--
      【M4-B】效果判定面板
      此前学习闭环收集的调用成败数据【没有任何读取方】—— 进了 skill-stats.json 就没人再看过。
      本面板是它的第一个读取方:把"这个工具/技能到底好不好用"变成能一眼看到的结论。

      【口径诚实】这里显示的是【绝对成功率】判定,不是边际效用。
      业界实测:真正有害的判据是"带该技能 vs 不带该技能"的差值,而非绝对成功率低。
      所以本面板只做【提示】,不做自动禁用/回滚 —— 自动处置需要对照数据。
    -->
    <el-collapse v-if="effectivenessRows.length > 0" class="effectiveness-panel">
      <el-collapse-item name="effectiveness">
        <template #title>
          <span class="effectiveness-title">
            {{ t('skillsView.effectiveness.title') }}
            <el-tag v-if="harmfulCount > 0" type="danger" size="small" style="margin-left: var(--space-sm);">
              {{ t('skillsView.effectiveness.harmfulCount', { count: harmfulCount }) }}
            </el-tag>
          </span>
        </template>
        <el-table :data="effectivenessRows" size="small" style="width: 100%">
          <el-table-column prop="skillName" :label="t('common.name')" min-width="160" />
          <el-table-column :label="t('common.type')" width="80">
            <template #default="{ row }">
              <el-tag size="small" :type="row.unitType === 'tool' ? 'info' : 'primary'" effect="plain">
                {{ row.unitType === 'tool' ? t('skillsView.effectiveness.typeTool') : t('skillsView.effectiveness.typeSkill') }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="calls" :label="t('skillsView.effectiveness.colCalls')" width="80" />
          <el-table-column :label="t('skillsView.effectiveness.colSuccessRate')" width="100">
            <template #default="{ row }">
              {{ row.successRate === undefined ? '—' : `${Math.round(row.successRate * 100)}%` }}
            </template>
          </el-table-column>
          <el-table-column :label="t('skillsView.effectiveness.colVerdict')" width="130">
            <template #default="{ row }">
              <el-tag size="small" :type="verdictTagType(row.verdict)">
                {{ verdictLabel(row.verdict) }}
              </el-tag>
            </template>
          </el-table-column>
        </el-table>
        <p class="effectiveness-note">
          {{ t('skillsView.effectiveness.note') }}
        </p>
      </el-collapse-item>
    </el-collapse>

    <!--
      【M4-D】边际效用 —— 「这个技能到底有没有用」
      效果统计面板给的是【绝对成功率】,而绝对成功率说明不了效用:
      用户可能专挑难活儿时才启用技能,那时绝对成功率低是任务难,不是技能没用。
      真正的判据是【同类别任务下】带它 vs 不带它的成功率差。

      【口径】这是【观察性对比】,不是受控实验 —— 「不带技能」的运行是自然发生的,
      存在混杂。因此只作提示,不做自动禁用/回滚。
    -->
    <el-collapse v-if="utilityRows.length > 0" class="effectiveness-panel">
      <el-collapse-item name="utility">
        <template #title>
          <span class="effectiveness-title">
            {{ t('skillsView.utility.title') }}
            <el-tag v-if="negativeUtilityCount > 0" type="danger" size="small" style="margin-left: var(--space-sm);">
              {{ t('skillsView.utility.negativeCount', { count: negativeUtilityCount }) }}
            </el-tag>
          </span>
        </template>
        <el-table :data="utilityRows" size="small" style="width: 100%">
          <el-table-column prop="skillName" :label="t('skillsView.utility.colSkill')" min-width="160" />
          <el-table-column :label="t('skillsView.utility.colWithSkill')" width="150">
            <template #default="{ row }">
              {{ row.withSkill.runs }} {{ t('skillsView.utility.times') }} ·
              {{ row.withSkill.rate === undefined ? '—' : `${Math.round(row.withSkill.rate * 100)}%` }}
            </template>
          </el-table-column>
          <el-table-column :label="t('skillsView.utility.colWithoutSkill')" width="150">
            <template #default="{ row }">
              {{ row.withoutSkill.runs }} {{ t('skillsView.utility.times') }} ·
              {{ row.withoutSkill.rate === undefined ? '—' : `${Math.round(row.withoutSkill.rate * 100)}%` }}
            </template>
          </el-table-column>
          <el-table-column :label="t('skillsView.utility.colDelta')" width="110">
            <template #default="{ row }">
              <el-tag v-if="row.delta === undefined" size="small" type="info">{{ t('skillsView.utility.insufficient') }}</el-tag>
              <el-tag v-else size="small" :type="row.delta < 0 ? 'danger' : row.delta > 0 ? 'success' : 'info'">
                {{ row.delta > 0 ? '+' : '' }}{{ Math.round(row.delta * 100) }}%
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column :label="t('skillsView.utility.colAcceptance')" width="120">
            <template #default="{ row }">
              <el-tag v-if="acceptanceOf(row.skillName) === undefined" size="small" type="info">{{ t('skillsView.utility.noSignal') }}</el-tag>
              <el-tag v-else size="small" :type="acceptanceOf(row.skillName)! >= 0.8 ? 'success' : 'warning'">
                {{ Math.round(acceptanceOf(row.skillName)! * 100) }}%
              </el-tag>
            </template>
          </el-table-column>
        </el-table>
        <p class="effectiveness-note">
          {{ t('skillsView.utility.noteIntro') }}<span class="note-strong">{{ t('skillsView.utility.noteStrong') }}</span>{{ t('skillsView.utility.noteMiddle') }}<br />
          {{ t('skillsView.utility.noteAcceptance') }}<b>{{ t('skillsView.utility.noteNotSatisfied') }}</b>{{ t('skillsView.utility.noteOutro') }}
        </p>
      </el-collapse-item>
    </el-collapse>

    <!--
      【M4-E】技能验证 —— 受控对照实验（技能作者的专家工具）。
      【设计审计 #P1-5】统计术语对普通用户是噪音 → 折叠进「技能作者工具」，默认收起。
      成本必须先告知: 每个任务跑两遍 → token 翻倍。
    -->
    <el-collapse class="skills-trial-collapse">
      <el-collapse-item name="trial">
        <template #title>
          <span class="trial-collapse-title">{{ t('skillsView.trial.title') }}</span>
        </template>
        <el-card class="skills-trial-card" shadow="never">
          <p class="dir-empty">
            {{ t('skillsView.trial.intro1') }}<b>{{ t('skillsView.trial.introBold1') }}</b>{{ t('skillsView.trial.intro2') }}<b>{{ t('skillsView.trial.introBold2') }}</b>
          </p>

      <el-form label-width="100px">
        <el-form-item :label="t('skillsView.trial.skillLabel')">
          <el-select v-model="trialSkillId" filterable style="width: 320px;" :placeholder="t('skillsView.trial.selectSkillPlaceholder')">
            <el-option v-for="s in skills" :key="s.id" :label="s.name" :value="s.id" />
          </el-select>
        </el-form-item>
        <el-form-item :label="t('skillsView.trial.taskLabel')">
          <el-input
            v-model="trialTasksText"
            type="textarea"
            :rows="4"
            :placeholder="t('skillsView.trial.taskPlaceholder')"
          />
          <div class="dir-empty">{{ t('skillsView.trial.taskHint') }}</div>
        </el-form-item>
        <!-- 【M4-AF】重复次数 —— 单次运行自带随机性，重复 + 归约能压掉噪声。
             成本按次数线性翻倍，所以默认 1，并在确认框里算进总调用数。 -->
        <!-- 【M4-AG】开跑前的样本量指引 —— 数字由主进程按功效公式算,不写死 -->
        <el-form-item v-if="trialGuidanceText">
          <span class="dir-empty">{{ trialGuidanceText }}</span>
        </el-form-item>
        <el-form-item :label="t('skillsView.trial.repeatsLabel')">
          <el-input-number v-model="trialRepeats" :min="1" :max="5" />
          <span class="dir-empty" style="margin-left: var(--space-sm);">
            {{ t('skillsView.trial.repeatsHint') }}
          </span>
        </el-form-item>
        <el-form-item>
          <el-button type="primary" :loading="trialRunning" @click="runTrial">{{ t('skillsView.trial.start') }}</el-button>
        </el-form-item>
        <!-- 【M4-V】裁判对照开关。
             默认关(D7:裁判层保持默认关闭)。门禁不通过时**禁用**并写明原因 ——
             不能让用户勾上一个必然被拦的开关,也不能只说"不可用"不说为什么。 -->
        <el-form-item :label="t('skillsView.trial.judgeLabel')">
          <el-checkbox
            v-model="trialEnableJudge"
            :disabled="judgeTrust !== null && !judgeTrust.trusted"
          >
            {{ t('skillsView.trial.judgeCheckbox') }}
          </el-checkbox>
          <div v-if="judgeTrust" class="dir-empty">
            <template v-if="judgeTrust.trusted">
              {{ t('skillsView.trial.judgeTrusted', { reason: judgeTrust.reason }) }}
            </template>
            <template v-else>
              <b>{{ t('skillsView.trial.judgeUntrusted') }}</b> —— {{ judgeTrust.reason }}
              <br />
              {{ t('skillsView.trial.judgeCalibration') }}
            </template>
          </div>
        </el-form-item>
      </el-form>

      <div v-if="trialResult" class="trial-result">
        <el-alert
          :type="trialVerdictType"
          :closable="false"
          show-icon
          :title="trialResult.summary.note"
        />
        <el-table :data="trialResult.pairs" size="small" style="width: 100%; margin-top: var(--space-sm);">
          <el-table-column :label="t('skillsView.trial.colTask')" min-width="220">
            <template #default="{ row }">{{ row.task.instruction }}</template>
          </el-table-column>
          <el-table-column :label="t('skillsView.trial.colWith')" width="100">
            <template #default="{ row }">
              <el-tag size="small" :type="row.withSkill.grade.passed ? 'success' : 'danger'">
                {{ row.withSkill.grade.passed ? t('common.success') : t('common.fail') }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column :label="t('skillsView.trial.colWithout')" width="110">
            <template #default="{ row }">
              <el-tag size="small" :type="row.withoutSkill.grade.passed ? 'success' : 'danger'">
                {{ row.withoutSkill.grade.passed ? t('common.success') : t('common.fail') }}
              </el-tag>
            </template>
          </el-table-column>
          <!-- 【M4-N】综合分差 —— 二元"成功/失败"看不出差别时,它能看出
               (一次错 1 个工具 vs 一次错 5 个,二元都是"失败") -->
          <el-table-column :label="t('skillsView.trial.colScoreDelta')" width="100">
            <template #default="{ row }">
              <span :style="{ color: row.scoreDelta > 0.001 ? 'var(--success)' : row.scoreDelta < -0.001 ? 'var(--danger)' : 'inherit' }">
                {{ row.scoreDelta > 0 ? '+' : '' }}{{ (row.scoreDelta * 100).toFixed(0) }}%
              </span>
            </template>
          </el-table-column>
          <!-- 【M4-N】pairwise 裁判(可选参考信号,不参与判定) -->
          <el-table-column v-if="trialResult.summary.pairwise" :label="t('skillsView.trial.colJudge')" width="110">
            <template #default="{ row }">
              <el-tag v-if="row.pairwise" size="small" :type="row.pairwise === 'with_better' ? 'success' : row.pairwise === 'without_better' ? 'danger' : 'info'">
                {{ row.pairwise === 'with_better' ? t('skillsView.trial.pairwiseWithBetter') : row.pairwise === 'without_better' ? t('skillsView.trial.pairwiseWithoutBetter') : row.pairwise === 'tie' ? t('skillsView.trial.pairwiseTie') : t('skillsView.trial.pairwiseUnstable') }}
              </el-tag>
              <span v-else>—</span>
            </template>
          </el-table-column>
        </el-table>
        <!-- 【M4-N】pairwise 裁判的说明**独立渲染** ——
             不靠拼进 summary.note(那是给人看结论的串)。
             这里装的是「这个裁判在这些配对上顺序敏感」这类**元信息**,
             藏起来等于没提示。 -->
        <p v-if="trialResult.summary.pairwise" class="dir-empty">
          {{ trialResult.summary.pairwise.note }}
        </p>
        <!-- 【M4-V】裁判对照的说明**独立渲染** ——
             门禁拦下时,这里必须写清楚"为什么没跑"。
             否则用户看到结果里没有裁判对照,会以为"这功能不存在"。 -->
        <el-alert
          v-if="trialResult.summary.judgeStatus"
          :type="trialResult.summary.judgeStatus.ran ? 'info' : 'warning'"
          :closable="false"
          show-icon
          :title="trialResult.summary.judgeStatus.reason"
        />
      </div>
        </el-card>
      </el-collapse-item>
    </el-collapse>

    <SkillImportDialog
      v-model="showImportDialog"
      @success="handleImportSuccess"
    />

    <!-- 技能提案详情对话框 -->
    <el-dialog
      v-model="showProposalDetail"
      :title="t('skillsView.proposal.detailTitle')"
      width="600px"
    >
      <div v-if="pendingProposal" class="proposal-detail">
        <div class="detail-section">
          <div class="detail-label">{{ t('skillsView.proposal.name') }}</div>
          <div class="detail-value">{{ pendingProposal.name }}</div>
        </div>

        <div class="detail-section">
          <div class="detail-label">{{ t('common.description') }}</div>
          <div class="detail-value">{{ pendingProposal.description }}</div>
        </div>

        <div class="detail-section">
          <div class="detail-label">{{ t('skillsView.proposal.trigger') }}</div>
          <div class="detail-value">{{ pendingProposal.triggerCondition || '-' }}</div>
        </div>

        <div class="detail-section">
          <div class="detail-label">{{ t('skillsView.proposal.keywords') }}</div>
          <div class="detail-value">
            <el-tag
              v-for="keyword in pendingProposal.keywords"
              :key="keyword"
              size="small"
              style="margin-right: var(--space-sm); margin-bottom: var(--space-sm);"
            >
              {{ keyword }}
            </el-tag>
          </div>
        </div>

        <div class="detail-section">
          <div class="detail-label">{{ t('skillsView.proposal.steps') }}</div>
          <div class="detail-value">
            <div v-for="(step, index) in pendingProposal.operationSteps" :key="index" class="step-item">
              {{ index + 1 }}. {{ step }}
            </div>
            <div v-if="!pendingProposal.operationSteps?.length" class="detail-empty">
              {{ t('skillsView.proposal.noSteps') }}
            </div>
          </div>
        </div>

        <!--
          【M4-C】证据链 —— 提案凭什么成立。
          业界实测「自生成技能的平均收益接近零甚至为负」,瓶颈在生成与验证。
          所以提案不能只给一个结论,必须把支撑它的真实执行记录摊开给用户看 ——
          人工编辑这一环才是价值真正产生的地方。
        -->
        <div v-if="pendingProposal.evidence" class="detail-section">
          <div class="detail-label">{{ t('skillsView.proposal.evidence') }}</div>
          <div class="detail-value">
            <div class="evidence-row">
              <el-tag size="small" type="info">{{ t('skillsView.proposal.observed', { count: pendingProposal.evidence.supportCount }) }}</el-tag>
              <el-tag size="small" type="success">{{ t('skillsView.proposal.successCount', { count: pendingProposal.evidence.successfulAttempts }) }}</el-tag>
              <el-tag v-if="pendingProposal.evidence.failedAttempts > 0" size="small" type="warning">
                {{ t('skillsView.proposal.failCount', { count: pendingProposal.evidence.failedAttempts }) }}
              </el-tag>
            </div>
            <div v-if="pendingProposal.evidence.toolsUsed?.length" class="evidence-sub">
              {{ t('skillsView.proposal.toolsUsed', { tools: pendingProposal.evidence.toolsUsed.join(listSeparator()) }) }}
            </div>
            <div class="evidence-sub">
              {{ t('skillsView.proposal.sampleInstruction', { instruction: pendingProposal.evidence.sampleInstruction }) }}
            </div>
            <div class="evidence-note">
              {{ t('skillsView.proposal.evidenceNote') }}
            </div>
          </div>
        </div>

        <div class="detail-section">
          <div class="detail-label">{{ t('skillsView.proposal.fullDoc') }}</div>
          <div class="detail-value">
            <el-input
              v-model="pendingProposal.fullInstructions"
              type="textarea"
              :rows="12"
              readonly
            />
          </div>
        </div>
      </div>

      <template #footer>
        <el-button @click="showProposalDetail = false">{{ t('common.close') }}</el-button>
        <el-button type="primary" @click="handleAcceptProposal">{{ t('skillsView.saveSkill') }}</el-button>
      </template>
    </el-dialog>

    <!-- 技能合并候选对话框 -->
    <el-dialog
      v-model="showMergeDialog"
      :title="t('skillsView.merge.title')"
      width="700px"
    >
      <div v-if="mergeCandidates.length > 0" class="merge-candidates">
        <div v-for="(candidate, index) in mergeCandidates" :key="index" class="candidate-item">
          <div class="candidate-info">
            <div class="candidate-skill">
              <div class="skill-label">{{ t('skillsView.merge.skill1') }}</div>
              <div class="skill-name">{{ candidate.skillName1 }}</div>
            </div>
            <div class="candidate-divider">
              <el-tag type="warning">{{ candidate.similarity }}{{ t('skillsView.merge.similar') }}</el-tag>
            </div>
            <div class="candidate-skill">
              <div class="skill-label">{{ t('skillsView.merge.skill2') }}</div>
              <div class="skill-name">{{ candidate.skillName2 }}</div>
            </div>
          </div>
          <el-button
            type="primary"
            size="small"
            @click="handleMerge(candidate)"
            :loading="mergingIndex === index"
          >
            {{ t('skillsView.merge.mergeBtn') }}
          </el-button>
        </div>
      </div>
      <div v-else class="no-candidates">
        <el-icon class="no-candidates-icon" :size="36" color="var(--el-color-success)"><SuccessFilled /></el-icon>
        <p>{{ t('skillsView.merge.none') }}</p>
      </div>

      <template #footer>
        <el-button @click="showMergeDialog = false">{{ t('common.close') }}</el-button>
      </template>
    </el-dialog>

    <SkillEvolutionDialog
      v-model="showSkillEvolution"
      :skill="evolutionSkill"
      @changed="loadSkills"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { Upload, Download, MagicStick, SuccessFilled, Plus, Refresh, Search } from '@element-plus/icons-vue';
import EmptyState from '@/components/common/EmptyState.vue';
import { ElMessage } from "element-plus/es/components/message/index"
// #007 H1: 提案超时阈值 (30 分钟, 订单既定)
const PROPOSAL_TIMEOUT_MS = 30 * 60 * 1000
import { ElMessageBox } from "element-plus/es/components/message-box/index";
import { useI18n } from 'vue-i18n';

// inc-424 i18n 二期: 视图文案全量走语言包; 索引更新时间跟随界面语言
const { t } = useI18n();
const formatHubTime = (v: string | number | Date): string => formatDateTime(v);

import SkillCard from '@/components/skills/SkillCard.vue';
import SkillImportDialog from '@/components/skills/SkillImportDialog.vue';
import SkillEvolutionDialog from '@/components/skills/SkillEvolutionDialog.vue';
import { useSkillHub } from '@/composables/useSkillHub';
import { describeSkillQualityIssues, describeSecurityIssues } from '@/utils/skillQuality';
import { listSeparator, clauseSeparator, formatDateTime } from '@/utils/localeFormat';

interface Skill {
  id: string;
  name: string;
  description: string;
  triggerKeywords: string[];
  enabled: boolean;
  usageCount: number;
  /** 【M4-D】null = 暂无使用记录(此前恒为 100,是编造的) */
  successRate: number | null;
  /** 【inc-83】高风险允许状态;false/缺失 = 默认门控(不进 L1 清单、load_skill 拒绝) */
  securityApproved?: boolean;
}

interface SkillProposal {
  id: string;
  name: string;
  description: string;
  triggerCondition: string;
  keywords: string[];
  operationSteps: string[];
  fullInstructions: string;
  createdAt: number;
  /** 【M4-C】证据链 —— 提案凭什么成立 */
  evidence?: {
    supportCount: number;
    trajectoryIds: string[];
    successfulAttempts: number;
    failedAttempts: number;
    commonSteps: string[];
    toolsUsed: string[];
    sampleInstruction: string;
  };
}

const skills = ref<Skill[]>([]);
const showImportDialog = ref(false);
const pendingProposal = ref<SkillProposal | null>(null);
const showProposalDetail = ref(false);
const showNeedsRestartNotice = ref(false);
const showMergeDialog = ref(false);
const mergeCandidates = ref<any[]>([]);
const loadingDeduplicate = ref(false);
const mergingIndex = ref<number | null>(null);
const showSkillEvolution = ref(false);
const evolutionSkill = ref<Skill | null>(null);

const enabledCount = computed(() => {
  return skills.value.filter(s => s.enabled).length;
});

// #007 H1: 提案年龄文案 (30 分钟超时已提示)
const proposalAgeText = computed(() => {
  if (!pendingProposal.value) return '';
  const ageMin = Math.floor((Date.now() - pendingProposal.value.createdAt) / 60000);
  return ageMin < 60 ? t('skillsView.age.minutes', { n: ageMin }) : t('skillsView.age.hours', { h: Math.floor(ageMin / 60), m: ageMin % 60 });
});

const loadSkills = async () => {
  try {
    const result = await (window as any).electronAPI?.skills?.list();
    if (result?.success && result?.data) {
      skills.value = result.data;
    }
  } catch (error) {
    console.error('加载技能失败', error);
  }
  loadEffectiveness();
  loadUtility();
};

/**
 * 【M4-B】拉取效果判定。
 * 数据源:SkillEffectivenessTracker(主进程)—— M4-B 起才有第一个写入方,
 * 此前收集的调用成败无任何读取方。
 */
const effectivenessRows = ref<any[]>([]);

const loadEffectiveness = async () => {
  try {
    const result = await (window as any).electronAPI?.skills?.getEffectiveness?.();
    if (result?.success && Array.isArray(result.data)) {
      effectivenessRows.value = result.data;
    }
  } catch (error) {
    console.error('加载效果统计失败', error);
  }
};

/**
 * 【M4-D】边际效用 —— 同类别任务下,带该技能 vs 不带该技能的成功率差。
 * 这是"这个技能到底有没有用"目前能给出的最强信号。
 */
// ══════════ 【M3-D】技能目录 ══════════
// 用户自己的技能目录也能被扫到。此前只有 userData/skills 一个目录。

const storageInfo = ref<any>(null);
const dirPreview = ref<any>(null);
/** 【inc-81/82】预览问题文本 —— 结构健康检查 + 安全扫描发现,与技能卡/导入对话框共享同一格式化口径 */
const previewIssueText = (s: any): string =>
  [describeSkillQualityIssues(s?.quality), describeSecurityIssues(s?.security)].filter(Boolean).join(clauseSeparator());

const loadStorageInfo = async (): Promise<void> => {
  try {
    const res = await (window as any).electronAPI?.skills?.getStorageInfo?.();
    if (res?.success && res.data) storageInfo.value = res.data;
  } catch (e) {
    console.error('读取技能存储信息失败', e);
  }
};

/** 选目录 → 预览 → 确认添加(两步:先让用户看见里面有什么) */
const addSkillDirectory = async (): Promise<void> => {
  try {
    const picked = await (window as any).electronAPI?.dialog?.openFile?.({
      properties: ['openDirectory', 'createDirectory'],
      title: t('skillsView.dir.pickTitle'),
    });
    if (!picked || picked.canceled || !picked.filePaths?.length) return;
    const dir = picked.filePaths[0];
    const res = await (window as any).electronAPI?.skills?.getDirectoryPreview?.(dir);
    if (res?.success) {
      dirPreview.value = res.data;
    } else {
      ElMessage.error(res?.error || t('skillsView.dir.readFailed'));
    }
  } catch (e) {
    console.error('选择技能目录失败', e);
  }
};

const confirmAddSkillDirectory = async (): Promise<void> => {
  if (!dirPreview.value) return;
  const res = await (window as any).electronAPI?.skills?.addCustomDir?.(dirPreview.value.path);
  if (res?.success) {
    ElMessage.success(t('skillsView.dir.added'));
    dirPreview.value = null;
    await loadStorageInfo();
    await loadSkills();
  } else {
    ElMessage.error(res?.error || t('skillsView.dir.addFailed'));
  }
};

const removeSkillDirectory = async (dir: string): Promise<void> => {
  const res = await (window as any).electronAPI?.skills?.removeCustomDir?.(dir);
  if (res?.success) {
    ElMessage.success(t('skillsView.dir.removed'));
    await loadStorageInfo();
    await loadSkills();
  }
};

const utilityRows = ref<any[]>([]);

/**
 * 【M4-F】用户接受度 —— 比「工具是否全成功」硬得多的信号。
 * key = 技能 id;value = 接受率(只算有明确信号的)。
 */
const acceptanceMap = ref<Record<string, number>>({});
const acceptanceOf = (skillId: string): number | undefined => acceptanceMap.value[skillId];

const loadAcceptance = async (): Promise<void> => {
  try {
    const res = await (window as any).electronAPI?.learning?.getAcceptance?.();
    if (res?.success && Array.isArray(res.data)) {
      const map: Record<string, number> = {};
      for (const row of res.data) {
        if (row && typeof row.skillId === 'string' && typeof row.rate === 'number') {
          map[row.skillId] = row.rate;
        }
      }
      acceptanceMap.value = map;
    }
  } catch (e) {
    console.warn('加载接受度失败', e);
  }
};

// ══════════ 【M4-E】技能验证(受控对照) ══════════
const trialSkillId = ref('');
const trialTasksText = ref('');
const trialRepeats = ref(1);
const trialGuidance = ref<{ minTasks: number; byEffect: Array<{ delta: number; pairs: number }> } | null>(null);

const trialGuidanceText = computed(() => {
  const g = trialGuidance.value;
  if (!g) return '';
  const pick = (d: number) => g.byEffect.find(x => Math.abs(x.delta - d) < 1e-9)?.pairs;
  const n30 = pick(0.3);
  const n20 = pick(0.2);
  const base = t('skillsView.trial.guidanceBase', { minTasks: g.minTasks });
  if (!n30 || !n20) return base;
  return base + t('skillsView.trial.guidanceMore', { n30, n20 });
});

const loadTrialGuidance = async (): Promise<void> => {
  try {
    const res = await (window as any).electronAPI?.skills?.trialGuidance?.();
    if (res?.success) trialGuidance.value = res.data ?? null;
  } catch (e) {
    console.error('loadTrialGuidance failed', e);
  }
};
const trialRunning = ref(false);
const trialResult = ref<any>(null);
// 【M4-V】是否请求 pairwise 裁判对照 —— 默认关(D7:裁判层保持默认关闭)
const trialEnableJudge = ref(false);
// 【M4-V】当前裁判的放行状态 —— 门禁不通过时勾选框禁用,并写明原因
const judgeTrust = ref<{ trusted: boolean; model: string; reason: string; basis?: string } | null>(null);

const loadJudgeTrust = async (): Promise<void> => {
  try {
    const res = await (window as any).electronAPI?.skills?.judgeTrust?.();
    if (res?.success) judgeTrust.value = res.data;
  } catch (e) {
    console.error('loadJudgeTrust failed', e);
  }
};

const trialVerdictType = computed(() => {
  const v = trialResult.value?.summary?.verdict;
  if (v === 'positive') return 'success';
  if (v === 'negative') return 'danger';
  if (v === 'insufficient_data') return 'warning';
  return 'info';
});

const runTrial = async (): Promise<void> => {
  if (!trialSkillId.value) {
    ElMessage.warning(t('skillsView.trial.pickSkillFirst'));
    return;
  }
  const tasks = trialTasksText.value
    .split('\n')
    .map(t => t.trim())
    .filter(Boolean)
    .map((t, i) => ({ id: `t${i}`, instruction: t }));

  if (tasks.length === 0) {
    ElMessage.warning(t('skillsView.trial.needTask'));
    return;
  }

  // 成本提示 —— 每个任务跑两遍,token 翻倍
  try {
    await ElMessageBox.confirm(
      trialRepeats.value > 1
        ? t('skillsView.trial.confirmBodyRepeat', { tasks: tasks.length, repeats: trialRepeats.value, total: tasks.length * 2 * trialRepeats.value })
        : t('skillsView.trial.confirmBody', { tasks: tasks.length, total: tasks.length * 2 * trialRepeats.value }),
      t('skillsView.trial.confirmTitle'),
      { confirmButtonText: t('skillsView.trial.startBtn'), cancelButtonText: t('common.cancel'), type: 'warning' },
    );
  } catch {
    return;
  }

  trialRunning.value = true;
  trialResult.value = null;
  try {
    const res = await (window as any).electronAPI?.skills?.runUtilityTrial?.({
      skillId: trialSkillId.value,
      tasks,
      // 【M4-V】裁判对照:默认不请求;请求了也要过主进程的校准门禁
      enableJudge: trialEnableJudge.value,
      // 【M4-AF】重复次数(主进程还会封顶到 5)
      repeats: trialRepeats.value,
    });
    if (res?.success) {
      trialResult.value = res.data;
    } else {
      ElMessage.error(res?.error || t('skillsView.trial.verifyFailed'));
    }
  } catch (e) {
    console.error('runTrial failed', e);
    ElMessage.error(t('skillsView.trial.verifyFailed'));
  } finally {
    trialRunning.value = false;
  }
};

// 技能库簇(useSkillHub):M4-X 开源技能库(搜索/推荐/刷新/安装前确认门/安装)+ M4-AD 来源管理
// —— M4-X/M4-AC 授权与确认门知识注释随代码迁入 composable;electronAPI 调用契约与模板
// 绑定名不变;skills 与 SkillsView 同一响应式源,reloadSkills 委托 loadSkills。
const {
  hubQuery, hubItems, hubIndex, hubRefreshing, hubInstalling, hubSearched, hubInstallError,
  onHubQueryInput, hubRating, isHubInstalled, searchHub, loadHubRecommend, refreshHubIndex, installHubSkill,
  sourcesDialog, sourceSaving, sourceForm, sourceRows,
  openSourcesDialog, addHubSource, removeHubSource,
} = useSkillHub({ skills, reloadSkills: loadSkills });

const loadUtility = async () => {
  try {
    const result = await (window as any).electronAPI?.skills?.getUtility?.();
    if (result?.success && Array.isArray(result.data)) {
      utilityRows.value = result.data;
    }
  } catch (error) {
    console.error('加载边际效用失败', error);
  }
};

const negativeUtilityCount = computed(() =>
  utilityRows.value.filter((r: any) => typeof r.delta === 'number' && r.delta < 0).length
);

const harmfulCount = computed(() =>
  effectivenessRows.value.filter((r: any) => r.verdict === 'harmful').length
);

const verdictLabel = (v: string): string => ({
  untested: t('skillsView.verdict.untested'),
  insufficient_data: t('skillsView.verdict.insufficientData'),
  healthy: t('skillsView.verdict.healthy'),
  degraded: t('skillsView.verdict.degraded'),
  harmful: t('skillsView.verdict.harmful'),
}[v] || v);

const verdictTagType = (v: string): any => ({
  untested: 'info',
  insufficient_data: 'info',
  healthy: 'success',
  degraded: 'warning',
  harmful: 'danger',
}[v] || 'info');

const handleToggleSkill = async (skillId: string, enabled: boolean) => {
  const skill = skills.value.find(s => s.id === skillId);
  if (skill) {
    skill.enabled = enabled;
    try {
      await (window as any).electronAPI?.skills?.toggle(skillId, enabled);
    } catch (error) {
      console.error('更新技能状态失败', error);
    }
  }
};

// 【inc-83】高风险技能允许/撤销 —— 用户显式动作;失败如实提示,不改本地状态
const handleApproveSecurity = async (skillId: string, approved: boolean) => {
  const skill = skills.value.find(s => s.id === skillId);
  if (!skill) return;
  try {
    const r = await (window as any).electronAPI?.skills?.setSecurityApproval(skillId, approved);
    if (r && r.success === false) {
      ElMessage.error(r.error || t('skillsView.securityApproveFailed'));
      return;
    }
    skill.securityApproved = approved;
    ElMessage.success(approved ? t('skillsView.securityApproved') : t('skillsView.securityRevoked'));
  } catch (error) {
    console.error('安全授权失败', error);
  }
};

// inc-178 重新扫描技能目录(skills:reload 转活)
// reload 真实重扫磁盘(loadAllSkills);响应数据为未富化的原始 SkillState,
// 界面列表一律经 loadSkills() 走 list() 取富化视图(usageCount/successRate 为真实账本数据),不直接用响应。
const rescanning = ref(false)
const handleRescan = async (): Promise<void> => {
  if (rescanning.value) return
  rescanning.value = true
  try {
    const result = await (window as any).electronAPI?.skills?.reload?.()
    if (result?.success) {
      await loadSkills()
      ElMessage.success(t('skillsView.rescanDone', { count: skills.value.length }))
    } else {
      ElMessage.error(result?.error || t('skillsView.rescanFailed'))
    }
  } catch (error) {
    ElMessage.error(`${t('skillsView.rescanFailed')}:${String(error)}`)
  } finally {
    rescanning.value = false
  }
}

// inc-178 删除技能(skills:remove 转活)
// removeSkill 真实删除磁盘目录(后端 allowedRoots + 越界拒绝兜底);确认门先行,
// 明示技能名、来源目录与不可恢复;仅停用请改用开关。
const handleDeleteSkill = async (skill: any): Promise<void> => {
  const name = skill?.name || skill?.id || t('skillsView.thisSkill')
  const source = skill?.sourceDir || ''
  try {
    await ElMessageBox.confirm(
      t('skillsView.deleteConfirmBody', { name, source: source ? `(${source})` : '' }),
      t('skillsView.deleteConfirmTitle'),
      { confirmButtonText: t('common.delete'), cancelButtonText: t('common.cancel'), type: 'warning' }
    )
  } catch {
    return
  }
  try {
    const result = await (window as any).electronAPI?.skills?.remove?.(skill?.id)
    if (result?.success) {
      ElMessage.success(t('skillsView.deleteDone', { name }))
      await loadSkills()
    } else {
      ElMessage.error(result?.error || t('skillsView.deleteFailed'))
    }
  } catch (error) {
    ElMessage.error(`${t('skillsView.deleteFailed')}:${String(error)}`)
  }
}

const openSkillEvolution = (skillId: string) => {
  evolutionSkill.value = skills.value.find((skill) => skill.id === skillId) ?? null;
  showSkillEvolution.value = Boolean(evolutionSkill.value);
};

const handleImportSuccess = (data?: any[]) => {
  if (data) {
    skills.value = data;
  } else {
    loadSkills();
  }
};

const handleNewProposal = (proposal: SkillProposal) => {
  // #007 H1 (订单 d④ 诚实文案): 提案超时 30 分钟未操作 → 提示"提案已超期自动忽略" (非静默丢弃)
  // v1 口径: 收到时判定 (createdAt 超期 → 拒绝 + 清 + 提示); 在屏期间无轮询 (H2 v2 备查扩),
  //          与订单"H1 定时器"差异已在设计稿 G4 段 + #007 §分析周期坐实
  if (Date.now() - proposal.createdAt > PROPOSAL_TIMEOUT_MS) {
    pendingProposal.value = null;
    (window as any).electronAPI?.learning?.clearPendingProposal?.();
    ElMessage.warning(t('skillsView.proposalExpired'));
    return;
  }
  pendingProposal.value = proposal;
};

const handleAcceptProposal = async () => {
  if (!pendingProposal.value) return;

  try {
    const result = await (window as any).electronAPI?.learning?.saveSkillProposal(pendingProposal.value);
    if (result?.success) {
      if (result?.data?.needsRestart) {
        showNeedsRestartNotice.value = true;
      }
      loadSkills();
      pendingProposal.value = null;
      showProposalDetail.value = false;
    }
  } catch (error) {
    console.error('接受技能提案失败', error);
  }
};

const handleDismissProposal = async () => {
  try {
    await (window as any).electronAPI?.learning?.clearPendingProposal();
    pendingProposal.value = null;
    showProposalDetail.value = false;
  } catch (error) {
    pendingProposal.value = null;
    showProposalDetail.value = false;
  }
};

/** 导出全部技能为 zip（含 references/scripts/assets），本地闭环，不上传任何服务器 */
async function handleExportSkills(): Promise<void> {
  try {
    const saved = await window.electronAPI.dialog.saveFile({
      title: t('skillsView.exportTitle'),
      defaultPath: 'newworld-skills.zip',
      filters: [{ name: t('skillsView.exportFilterName'), extensions: ['zip'] }],
    });
    if (saved?.canceled || !saved.filePath) return;
    const r = await window.electronAPI.backup.exportSkills(saved.filePath);
    if (!r?.success) throw new Error(r?.error || t('skillsView.exportFailed'));
    ElMessage.success(t('skillsView.exportDone', { count: r.data?.skillCount ?? 0, path: saved.filePath }));
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : String(e));
  }
}

const handleDeduplicate = async () => {
  loadingDeduplicate.value = true;
  try {
    const result = await (window as any).electronAPI?.skills?.mergeCandidates();
    if (result?.success) {
      mergeCandidates.value = result.data || [];
      showMergeDialog.value = true;
      if (mergeCandidates.value.length === 0) {
        ElMessage.success(t('skillsView.merge.noneToast'));
      }
    } else {
      ElMessage.error(result?.error || t('skillsView.merge.candidatesFailed'));
    }
  } catch (error) {
    ElMessage.error(t('skillsView.merge.candidatesFailed'));
  } finally {
    loadingDeduplicate.value = false;
  }
};

const handleMerge = async (candidate: any) => {
  try {
    await ElMessageBox.confirm(
      t('skillsView.merge.confirmBody', { a: candidate.skillName1, b: candidate.skillName2 }),
      t('skillsView.merge.confirmTitle'),
      {
        confirmButtonText: t('skillsView.merge.confirmBtn'),
        cancelButtonText: t('common.cancel'),
        type: 'warning'
      }
    );

    mergingIndex.value = mergeCandidates.value.indexOf(candidate);

    const result = await (window as any).electronAPI?.skills?.performMerge(
      candidate.skillId1,
      candidate.skillId2
    );

    if (result?.success) {
      ElMessage.success(t('skillsView.merge.success'));
      mergeCandidates.value = mergeCandidates.value.filter(c => c !== candidate);
      loadSkills();
    } else {
      ElMessage.error(result?.error || t('skillsView.merge.failed'));
    }
  } catch (error) {
    if (error !== 'cancel') {
      ElMessage.error(t('skillsView.merge.failed'));
    }
  } finally {
    mergingIndex.value = null;
  }
};

/**
 * 【M4-A 修复】订阅新技能提案。
 *
 * 此前用 `window.require('electron').ipcRenderer` 订阅 —— 但渲染窗口是
 * contextIsolation: true + nodeIntegration: false,window.require 是
 * undefined,订阅永远注册不上,提案横幅永远不会出现。
 * 现经 preload 暴露的 learning.onNewProposal 订阅,并在卸载时正确退订
 * (旧代码用 removeAllListeners,会误杀其他模块对同通道的监听)。
 */
let unsubscribeProposal: (() => void) | null = null;

onMounted(() => {
  loadSkills();
  loadStorageInfo();
  loadAcceptance();
  // 【M4-X】进技能页就拉一次开源技能库的推荐（断网时用本地缓存,不影响本页其它功能）
  loadHubRecommend();
  // 【M4-AG】拉一次样本量指引（开跑前就知道该写多少任务）
  loadTrialGuidance();
  // 【M4-V】查裁判门禁状态 —— 决定勾选框能不能勾
  loadJudgeTrust();

  const api = (window as any).electronAPI;
  if (api?.learning?.onNewProposal) {
    unsubscribeProposal = api.learning.onNewProposal((proposal: SkillProposal) => {
      handleNewProposal(proposal);
    });
  }

  // 【M4-A】补上"应用启动时已有待处理提案"的场景 ——
  // 提案可能在用户打开本页之前就生成了,只靠实时订阅会漏。
  api?.learning?.getPendingProposal?.().then((resp: any) => {
    if (resp?.success && resp.data) {
      handleNewProposal(resp.data as SkillProposal);
    }
  }).catch(() => { /* 无待处理提案是正常情况 */ });
});

onUnmounted(() => {
  unsubscribeProposal?.();
  unsubscribeProposal = null;
});
</script>

<style lang="scss" scoped src="./SkillsView.scss"></style>
