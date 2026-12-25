<!--
  SideNav - 60px icon-only rail（v5 信息架构，inc-471 对齐已审批原型）

  设计（原型 .tmp-build-logs/ui-prototype-2026-12-25/ 的 buildRail 三段式）:
  - 主组:对话 / 模型管理 / 技能 / 定时任务 / 设置(五个常驻入口,无分隔线)
  - 弹性 spacer:把次组与主题按钮压到轨底(原型 .rail-spacer)
  - 次组:语音朗读 / 私有仓库
  - 底部:主题切换按钮(浅色/深色循环,appStore 接线)

  本组件完全由 nav-config.ts 驱动,分组的增删改都在那个文件里。

  兼容性(重要):
  - `nav.sidenav > a.nav-icon[href$="#/xxx"]` 仍是核心入口的选择器,
    既有 e2e 的 gotoBySideNav 无需改动即可继续工作
  - 主组五项与次组两项都是 nav.sidenav 的直接子元素 `a.nav-icon`
  - 配置入口在设置页 `a.settings-link[href$="#/xxx"]`,由 helper 的兜底分支访问
-->
<template>
  <nav class="sidenav" data-testid="side-nav">
    <!-- 主组:对话 / 模型 / 技能 / 定时任务 / 设置 -->
    <router-link
      v-for="item in PRIMARY_NAV"
      :key="item.path"
      :to="item.path"
      class="nav-icon"
      :class="{ active: isActive(item.path) }"
      :aria-label="t(item.titleKey)"
      :title="t(item.titleKey)"
    >
      <el-icon :size="18"><component :is="item.icon" /></el-icon>
      <span
        v-if="badgeCount(item) > 0"
        class="nav-badge"
        :aria-label="t('schedule.notify.badge', { count: badgeCount(item) })"
      >{{ badgeLabel(badgeCount(item)) }}</span>
    </router-link>

    <!-- 弹性 spacer:主组居顶,次组与主题按钮居底 -->
    <div class="nav-spacer" aria-hidden="true" />

    <!-- 次组:语音朗读 / 私有仓库 -->
    <router-link
      v-for="item in MIDDLE_NAV"
      :key="item.path"
      :to="item.path"
      class="nav-icon"
      :class="{ active: isExactActive(item.path) }"
      :aria-label="t(item.titleKey)"
      :title="t(item.titleKey)"
    >
      <el-icon :size="18"><component :is="item.icon" /></el-icon>
    </router-link>

    <!-- 底部:主题切换(浅色/深色循环;appStore 接线) -->
    <button
      type="button"
      class="nav-icon"
      :title="themeToggleLabel"
      :aria-label="themeToggleLabel"
      @click="appStore.toggleTheme()"
    >
      <el-icon :size="18"><component :is="isDark ? Sunny : Moon" /></el-icon>
    </button>
  </nav>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { Sunny, Moon } from '@element-plus/icons-vue'
import {
  PRIMARY_NAV, MIDDLE_NAV, SETTINGS_PATH, SETTINGS_LINKS,
} from './nav-config'
import type { PrimaryNavItem } from './nav-config'
import { useScheduleNotificationsStore } from '@/stores/scheduleNotifications'
import { useAppStore } from '@/stores/app'

const { t } = useI18n()
const route = useRoute()
const scheduleNotifications = useScheduleNotificationsStore()
const appStore = useAppStore()

/** 实际主题(解析 system 后的 light/dark) */
const isDark = computed(() => appStore.currentTheme === 'dark')

/** 主题按钮文案:描述动作本身,而非当前状态(inc-470: 主题键收进 nav 命名空间) */
const themeToggleLabel = computed(() =>
  isDark.value ? t('nav.themeToLight') : t('nav.themeToDark'),
)

/**
 * 主组 active 判定:设置项用前缀匹配 —— /settings/im-accounts 等设置子页、
 * 以及同样渲染在设置壳里的 SETTINGS_LINKS 深链路由(/im-management、
 * /permissions)都点亮设置图标(原型 syncRail 同语义);其余主项精确匹配。
 */
const isActive = (path: string): boolean => {
  if (path === SETTINGS_PATH) {
    return (
      route.path === SETTINGS_PATH ||
      route.path.startsWith(`${SETTINGS_PATH}/`) ||
      SETTINGS_LINKS.some((link) => link.path === route.path)
    )
  }
  return route.path === path
}

/** 精确匹配:设置子页不应反向点亮次组项 */
const isExactActive = (path: string): boolean => route.path === path

/**
 * 【inc-429】导航角标计数:按 nav item 的 badge 类型取同源计数。目前仅 scheduleFail
 * (定时任务近 24h 失败,与 Schedule.vue 顶部横幅读同一 store 字段,保证「同源」)。
 */
function badgeCount(item: PrimaryNavItem): number {
  if (item.badge === 'scheduleFail') return scheduleNotifications.failCount24h
  return 0
}

/** 角标文案:超过 99 收敛为 99+(rail 宽度有限,完整数字进 aria-label)。 */
function badgeLabel(count: number): string {
  return count > 99 ? '99+' : String(count)
}
</script>

<style lang="scss" scoped>
.sidenav {
  width: 60px;
  flex-shrink: 0;
  /* 历史层级守卫:早期「更多」面板需浮在 main-content 之上;面板虽退役,
     层级保留以免与后渲染元素产生新的叠放回归 */
  position: relative;
  z-index: 20;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 12px 0;
  background: var(--bg-base);
  border-right: 1px solid var(--border-subtle);
}

.nav-spacer {
  /* 原型 .rail-spacer:弹性占位,主组居顶、次组与主题按钮居底 */
  flex: 1;
}

.nav-icon {
  width: 36px;
  height: 36px;
  flex-shrink: 0;
  border-radius: var(--radius-sm);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--fg-tertiary);
  background: transparent;
  text-decoration: none;
  position: relative;
  transition: background-color 120ms var(--ease-standard),
    color 120ms var(--ease-standard);

  /* 作为 <button> 使用时抹掉原生样式,与 <a> 完全一致 */
  appearance: none;
  border: 0;
  padding: 0;
  font: inherit;
  cursor: pointer;

  &:hover {
    background: var(--bg-hover);
    color: var(--fg-primary);
  }

  /* 定向指示器: 激活项在轨左缘显现强调色短条, 弹簧进/退出 ——
     「我在哪」一眼可见, 切换时的位移感让导航连续而非跳变。 */
  &::after {
    content: "";
    position: absolute;
    left: -6px;
    top: 50%;
    width: 3px;
    height: 16px;
    border-radius: 0 3px 3px 0;
    background: var(--accent-base);
    transform: translateY(-50%) scaleY(0);
    opacity: 0;
    transition: transform 180ms var(--ease-spring-soft), opacity 120ms var(--ease-standard);
  }

  &.active::after {
    transform: translateY(-50%) scaleY(1);
    opacity: 1;
  }
  &.active {
    color: var(--accent-base);
    background: var(--accent-soft);
  }
}

  /* 【inc-429】失败角标:rail 图标右上角红点计数,与顶部横幅同源(failCount24h,
     专用持久失败日志派生,独立于推送开关)。 */
.nav-badge {
  position: absolute;
  top: 2px;
  right: 2px;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: var(--radius-md);
  background: var(--danger);
  color: var(--fg-on-accent);
  font-size: var(--font-size-caption-2);
  line-height: 16px;
  font-weight: var(--font-weight-semibold);
  text-align: center;
  pointer-events: none;
}
</style>
