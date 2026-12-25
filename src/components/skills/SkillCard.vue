<template>
  <div class="skill-card" :class="{ disabled: !skill.enabled }">
    <!-- inc-435: 图标瓦片统一赤陶软底 + 赤陶图标(效果图语言), 退役逐技能彩色色阶 -->
    <div class="skill-icon">
      <el-icon class="icon-emoji" :size="28"><Box /></el-icon>
    </div>

    <div class="skill-content">
      <div class="skill-header">
        <div class="skill-title">
          <h3 class="skill-name">{{ skill.name }}</h3>
          <!-- inc-79: 结构健康检查徽标 —— errors 为结构缺陷,warnings 为结构提示;quality 缺失(旧数据)不渲染。
               inc-81 修正:该版本 el-tag 根节点是 Transition、title 不透传(attr 静默丢失),
               提示说明改由原生 span 包裹层承载。 -->
          <span v-if="qualityIssues.length > 0" class="quality-tag" :title="qualityIssueText">
            <el-tag size="small" :type="hasQualityErrors ? 'danger' : 'warning'">
              <el-icon><Warning /></el-icon>
              {{ t(hasQualityErrors ? 'skillsView.structDefect' : 'skillsView.structHint') }}
            </el-tag>
          </span>
          <!-- inc-82: 安全扫描徽标 —— danger = 安全风险,warn-only = 安全提示;
               title 由原生 span 承载(inc-81 同一修正:el-tag 不透传 attr)。 -->
          <span v-if="securityFindings.length > 0" class="quality-tag" :title="securityIssueText">
            <el-tag size="small" :type="hasSecurityDanger ? 'danger' : 'warning'">
              <el-icon><Warning /></el-icon>
              {{ securityBadgeText }}
            </el-tag>
          </span>
          <!-- inc-82: 权限预览 —— 技能声明了 allowed-tools 时显示「工具受限」徽标,title 列出工具名 -->
          <span v-if="allowedToolsText" class="quality-tag" :title="allowedToolsText">
            <el-tag size="small" effect="plain">{{ t('skillsView.toolsRestricted') }}</el-tag>
          </span>
        </div>
        <div class="skill-actions">
          <!-- inc-83: 高风险技能允许入口 —— 拦截 ≠ 隐藏,允许权在用户 -->
          <el-button
            v-if="hasSecurityDanger"
            size="small"
            :type="isSecurityGated ? 'warning' : 'default'"
            :title="t(isSecurityGated ? 'skillsView.securityAllowTitle' : 'skillsView.securityRevokeTitle')"
            @click="handleApproveSecurity"
          >
            {{ t(isSecurityGated ? 'skillsView.securityAllow' : 'skillsView.securityRevoke') }}
          </el-button>
          <el-button
            size="small"
            text
            :title="t('skillsView.revisionHistoryTitle')"
            @click="handleManage"
          >
            <el-icon><Clock /></el-icon>
            {{ t('skillsView.revisionVersion') }}
          </el-button>
          <!-- inc-178:删除入口 —— 确认门在宿主视图(SkillsView),本卡片只抛事件 -->
          <el-button
            size="small"
            text
            type="danger"
            :title="t('skillsView.deleteSkillTitle')"
            @click="handleDelete"
          >
            <el-icon><Delete /></el-icon>
            {{ t('common.delete') }}
          </el-button>
          <el-switch
            v-model="isEnabled"
            size="small"
            @change="handleToggle"
          />
        </div>
      </div>

      <p class="skill-description">{{ skill.description }}</p>

      <div class="skill-keywords">
        <el-tag
          v-for="keyword in skill.triggerKeywords"
          :key="keyword"
          size="small"
          type="info"
        >
          {{ keyword }}
        </el-tag>
      </div>

      <div class="skill-stats">
        <span class="stat-item">
          <el-icon><View /></el-icon>
          {{ t('skillsView.usageCount', { n: skill.usageCount }) }}
        </span>
        <!--
          【M4-D】无数据时显示 "—" 而非 100%。
          此前写这两个字段的 recordSkillUsage() 零调用方 → 永远显示
          「0 次使用 / 100% 成功率」—— 那不是"还没数据",那是编造的。
        -->
        <span class="stat-item" :title="skill.successRate === null ? t('skillsView.noUsageRecord') : ''">
          <el-icon><CircleCheck /></el-icon>
          {{ skill.successRate === null || skill.successRate === undefined ? '—' : `${skill.successRate}%` }} {{ t('skillsView.successRate') }}
        </span>
        <span class="stat-item" v-if="skill.fileSize !== undefined">
          <el-icon><Document /></el-icon>
          {{ formatFileSize(skill.fileSize) }}
        </span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';

const { t } = useI18n();

import { ref, computed } from 'vue';
import { View, CircleCheck, Document, Box, Clock, Warning, Delete } from '@element-plus/icons-vue';
import { ElMessage } from "element-plus/es/components/message/index";
import { listSeparator, clauseSeparator } from '@/utils/localeFormat';

interface SkillProps {
  skill: {
    id: string;
    name: string;
    description: string;
    triggerKeywords: string[];
    enabled: boolean;
    usageCount: number;
    /** 【M4-D】null = 暂无使用记录(此前恒为 100,是编造的) */
    successRate: number | null;
    fileSize?: number;
    /** 【inc-79】结构健康检查(inc-78 验证器已安装技能宽松口径);undefined = 无数据不渲染徽标 */
    quality?: {
      valid: boolean;
      errors: Array<{ code: string; message: string }>;
      warnings: Array<{ code: string; message: string }>;
    };
    /** 【inc-82】安全扫描(SkillSecurityScan 启发式规则集);undefined = 无数据不渲染徽标 */
    security?: {
      findings: Array<{ code: string; severity: 'danger' | 'warn'; message: string }>;
      hasDanger: boolean;
      hasWarn: boolean;
    };
    /** 【inc-82】frontmatter allowed-tools 工具限制声明;undefined/空 = 未声明,不渲染 */
    allowedTools?: string[];
    /** 【inc-83】高风险允许状态;false/缺失 = 默认门控(不进 L1 清单、load_skill 拒绝) */
    securityApproved?: boolean;
  };
}

const formatFileSize = (bytes: number): string => {
  if (bytes < 1024) return bytes + ' B';
  else if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  else return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
};

const props = defineProps<SkillProps>();
const emit = defineEmits(['toggle', 'manage', 'approve-security', 'delete']);

const isEnabled = ref(props.skill.enabled);

// inc-79: 结构健康检查徽标数据 —— errors 是结构缺陷,warnings 是质量提示
const qualityIssues = computed(() => {
  const q = props.skill.quality;
  if (!q) return [];
  return [...q.errors, ...q.warnings];
});

const hasQualityErrors = computed(() => Boolean(props.skill.quality && !props.skill.quality.valid));

const qualityIssueText = computed(() => qualityIssues.value.map(i => i.message).join(clauseSeparator()));

// inc-82: 安全扫描徽标数据 —— danger = 安全风险(红),仅 warn = 安全提示(黄)
const securityFindings = computed(() => props.skill.security?.findings ?? []);
const hasSecurityDanger = computed(() => securityFindings.value.some(f => f.severity === 'danger'));
const securityIssueText = computed(() => securityFindings.value.map(f => f.message || f.code).join(clauseSeparator()));

// inc-83: 高风险门 —— 未允许的 danger 技能不进 agent 可用清单,load_skill 拒绝加载
const isSecurityGated = computed(() => hasSecurityDanger.value && !props.skill.securityApproved);
const securityBadgeText = computed(() => {
  if (!hasSecurityDanger.value) return t('skillsView.securityHint');
  return t(isSecurityGated.value ? 'skillsView.highRiskNotAllowed' : 'skillsView.highRiskAllowed');
});
const handleApproveSecurity = () => {
  // 语义:当前被门控 → 点击是「允许」(true);已允许 → 点击是「撤销」(false)
emit('approve-security', props.skill.id, isSecurityGated.value);
};

// inc-82: 权限预览 —— allowed-tools 声明进 title,不占额外布局
const allowedToolsText = computed(() => {
  const tools = props.skill.allowedTools;
  return tools && tools.length > 0 ? t('skillsView.toolsRestrictedNote', { tools: tools.join(listSeparator()) }) : '';
});

const handleToggle = (value: boolean) => {
  isEnabled.value = value;
  emit('toggle', props.skill.id, value);
  ElMessage.success(t(value ? 'skillsView.skillEnabled' : 'skillsView.skillDisabled'));
};

const handleManage = () => {
  emit('manage', props.skill.id);
};

// inc-178:删除入口 —— 确认门在宿主视图(SkillsView),本卡片只抛事件携带技能对象
const handleDelete = () => {
  emit('delete', props.skill);
};
</script>

<style lang="scss" scoped>
.skill-card {
  display: flex;
  gap: 16px;
  padding: 20px;
  background: var(--bg-elevated);
  border: 1px solid var(--border-base);
  border-radius: var(--radius-lg);
  transition: border-color var(--duration-base) var(--ease-standard), box-shadow var(--duration-base) var(--ease-standard);
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.04);

  &:hover {
    border-color: var(--el-color-primary-light-5);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.08);
  }

  &.disabled {
    opacity: 0.5;
    filter: grayscale(0.5);
  }
}

.skill-icon {
  width: 56px;
  height: 56px;
  border-radius: var(--radius-lg);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  background: var(--accent-soft);

  .icon-emoji {
    color: var(--accent-base);
  }
}

.icon-emoji {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.skill-content {
  flex: 1;
  min-width: 0;
}

.skill-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
  gap: 12px;
}

.skill-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.quality-tag {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.skill-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.skill-name {
  font-size: var(--font-size-title-3);
  font-weight: 600;
  color: var(--fg-primary);
  margin: 0;
}

.skill-description {
  font-size: var(--font-size-body);
  color: var(--fg-secondary);
  margin: 0 0 12px 0;
  line-height: 1.6;
}

.skill-keywords {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

.skill-stats {
  display: flex;
  gap: 16px;
}

.stat-item {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: var(--font-size-callout);
  color: var(--fg-secondary);
}

.stat-item .el-icon {
  font-size: var(--icon-size-sm);
}
</style>
