<!--
  SideNav - 60px icon-only rail（v4.7 信息架构语义重组）

  设计:
  - rail 只常驻 3 个「工作对象」(对话 / 技能 / 定时任务),不再有配置类页面
  - 输入能力(搜索 / 语音)已下沉到 ChatInput 工具条
  - 配置类页面(模型 / IM / 权限 / 远程 / 账号)已收编进设置页的「配置中心」
  - v4.8: 「更多」抽屉退役,内容浏览(私有技能仓库)直接上 rail
  - 设置固定底部(大厂惯例:配置与工作视图分层)
  - 命令面板 Ctrl+K 是所有页面的兜底入口
  - 不删除任何路由,只把入口放回它该在的容器

  本组件完全由 nav-config.ts 驱动,四层分组的增删改都在那个文件里。

  兼容性(重要):
  - `nav.sidenav > a.nav-icon[href$="#/xxx"]` 仍是核心入口与设置的选择器,
    既有 e2e 的 gotoBySideNav 无需改动即可继续工作
  - 内容浏览入口与主导航同为 `a.nav-icon[href$="#/xxx"]`(v4.8 抽屉退役)
  - 配置入口在设置页 `a.settings-link[href$="#/xxx"]`,由 helper 的兜底分支访问
-->
<template>
  <nav class="sidenav" data-testid="side-nav">
    <div class="nav-primary">
      <router-link
        v-for="item in primaryFirst"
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

      <div class="nav-divider" role="separator" aria-orientation="horizontal" />

      <router-link
        v-for="item in primarySecond"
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
    </div>

    <router-link
      v-for="item in BROWSE_NAV"
      :key="item.path"
      :to="item.path"
      class="nav-icon"
      :class="{ active: isExactActive(item.path) }"
      :aria-label="t(item.titleKey)"
      :title="t(item.titleKey)"
    >
      <el-icon :size="18"><component :is="item.icon" /></el-icon>
    </router-link>


    <router-link
      :to="SETTINGS_PATH"
      class="nav-icon"
      :class="{ active: isExactActive(SETTINGS_PATH) }"
      :aria-label="t('nav.settings')"
      :title="t('nav.settings')"
    >
      <el-icon :size="18"><Setting /></el-icon>
    </router-link>
  </nav>
</template>

<script setup lang="ts">
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { Setting } from '@element-plus/icons-vue'
import {
  PRIMARY_NAV, PRIMARY_DIVIDER_AFTER, BROWSE_NAV, SETTINGS_PATH,
} from './nav-config'
import type { PrimaryNavItem } from './nav-config'
import { useScheduleNotificationsStore } from '@/stores/scheduleNotifications'

const { t } = useI18n()
const route = useRoute()
const scheduleNotifications = useScheduleNotificationsStore()

const primaryFirst = PRIMARY_NAV.slice(0, PRIMARY_DIVIDER_AFTER)
const primarySecond = PRIMARY_NAV.slice(PRIMARY_DIVIDER_AFTER)

const isActive = (path: string): boolean =>
  route.path === path || route.path.startsWith(path + '/')

/** 精确匹配:/settings/im-accounts 不应把底部「设置」也点亮 */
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
  /* 「更多」面板要浮在 main-content 之上;不抬层级会被会话栏的「新建」
     按钮等后渲染元素盖住(实测深色/浅色截图都出现半截青色按钮压在面板上) */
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

.nav-primary {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  width: 100%;
}

.nav-divider {
  width: 22px;
  height: 1px;
  margin: 6px 0;
  background: var(--border-subtle);
  flex-shrink: 0;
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
