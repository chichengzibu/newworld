<!--
  EmptyState - 统一空态组件(v4.10 UI 重构)

  替代 el-empty 默认灰色插画: 品牌强调色圆角基座 + 图标标记、标题、
  引导文案与可选动作区。入场用 nw-scale-in(克制的显形动画, 语义是
"空态接管视口", 与对话框显形同一语言, 非装饰性弹跳)。
  主题感知: 颜色全走令牌, light/dark 自适应;
  prefers-reduced-motion 由 global.scss 全局守卫压缩。

  用法:
    <EmptyState :icon="Cpu" :title="t('models.noProviders')">
      <template #action>
        <el-button type="primary">添加供应商</el-button>
      </template>
    </EmptyState>
-->
<template>
  <div class="empty-state" data-testid="empty-state">
    <div class="empty-state__mark" :class="{ 'empty-state__mark--glyph': !!glyph }" aria-hidden="true">
      <PixelGlyph v-if="glyph" :variant="glyph" :size="44" />
      <el-icon v-else :size="22"><component :is="icon" /></el-icon>
    </div>
    <div class="empty-state__title">{{ title }}</div>
    <div v-if="description" class="empty-state__desc">{{ description }}</div>
    <div v-if="$slots.action" class="empty-state__action">
      <slot name="action" />
    </div>
  </div>
</template>

<script setup lang="ts">
import type { Component } from 'vue'
import PixelGlyph from './PixelGlyph.vue'

defineProps<{
  /** 图标组件(@element-plus/icons-vue), 渲染于强调色圆角基座内; 提供 glyph 时可不传 */
  icon?: Component
  /** 像素块品牌族空态标记(inc-422): globe / calendar / search */
  glyph?: 'globe' | 'calendar' | 'search'
  /** 空态标题: 一句话说清现状, 不复读页面标题 */
  title: string
  /** 引导文案: 告诉用户下一步做什么, 限宽保证可读行长 */
  description?: string
}>()
</script>

<style lang="scss" scoped>
@use "@/styles/variables.scss" as *;

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: var(--space-3xl) var(--space-xl);
  text-align: center;
  animation: nw-scale-in var(--motion-enter) var(--ease-enter) both;
}

.empty-state__mark {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  margin-bottom: var(--space-md);
  border-radius: var(--radius-lg);
  background: var(--accent-soft);
  color: var(--accent-base);
}

/* 【inc-422】像素块标记不套强调色基座, 与首页球体同族同质感 */
.empty-state__mark--glyph {
  background: transparent;
}

.empty-state__title {
  font-size: var(--font-size-title-3);
  font-weight: var(--font-weight-semibold);
  line-height: 1.4;
  color: var(--fg-primary);
}

.empty-state__desc {
  margin-top: var(--space-2);
  max-width: 420px;
  font-size: var(--font-size-callout);
  line-height: var(--line-height-relaxed);
  color: var(--fg-tertiary);
}

.empty-state__action {
  margin-top: var(--space-lg);
}
</style>
