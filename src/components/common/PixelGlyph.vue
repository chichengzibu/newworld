<!--
  PixelGlyph - 像素块品牌族空态标记 (inc-422)

  把技能/定时/搜索三页的空态视觉语言统一到与首页 PixelGlobe 同一种像素
  语言: 同一像素块网格(13x13)、同一色彩纪律(主体 currentColor, 强调像素
  走 --accent-base), 取代各页此前自绘的线框 glyph。
  空态是静态锚点, 不需要旋转动画; shape-rendering crispEdges 保证像素边
  不糊, 与首页球体同一质感口径。
-->
<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 13 13"
    shape-rendering="crispEdges"
    aria-hidden="true"
  >
    <g fill="currentColor" opacity="0.85">
      <template v-if="variant === 'calendar'">
        <rect x="2" y="2" width="9" height="1" />
        <rect x="2" y="3" width="1" height="8" />
        <rect x="10" y="3" width="1" height="8" />
        <rect x="2" y="11" width="9" height="1" />
        <rect x="4" y="5" width="5" height="1" />
        <rect x="4" y="7" width="3" height="1" />
      </template>

      <template v-else>
        <rect x="4" y="1" width="5" height="1" />
        <rect x="2" y="2" width="2" height="1" />
        <rect x="9" y="2" width="2" height="1" />
        <rect x="1" y="3" width="3" height="1" />
        <rect x="8" y="3" width="4" height="1" />
        <rect x="1" y="4" width="2" height="2" />
        <rect x="5" y="4" width="3" height="1" />
        <rect x="10" y="4" width="2" height="3" />
        <rect x="1" y="6" width="4" height="1" />
        <rect x="6" y="6" width="3" height="2" />
        <rect x="1" y="7" width="2" height="2" />
        <rect x="4" y="7" width="2" height="1" />
        <rect x="10" y="8" width="2" height="1" />
        <rect x="2" y="9" width="3" height="1" />
        <rect x="6" y="9" width="4" height="1" />
        <rect x="2" y="10" width="2" height="1" />
        <rect x="9" y="10" width="2" height="1" />
        <rect x="4" y="11" width="5" height="1" />
      </template>
    </g>
    <g fill="var(--accent-base)">
      <template v-if="variant === 'calendar'">
        <rect x="6" y="5" width="1" height="1" />
        <rect x="6" y="7" width="1" height="1" />
      </template>
      <template v-else-if="variant === 'search'">
        <rect x="9" y="9" width="2" height="2" />
        <rect x="11" y="11" width="2" height="2" />
      </template>
      <template v-else>
        <rect x="5" y="5" width="1" height="1" />
        <rect x="7" y="8" width="1" height="1" />
      </template>
    </g>
  </svg>
</template>

<script setup lang="ts">
withDefaults(
  defineProps<{
    /** 像素块变体: globe 球体 / calendar 日历 / search 地球+放大镜 */
    variant?: 'globe' | 'calendar' | 'search'
    /** 边长(px), 随 13x13 网格等比缩放 */
    size?: number
  }>(),
  { variant: 'globe', size: 44 },
);
</script>
<style scoped>
/* 主体像素色钉在 fg-secondary: 空态容器可能带强调色(EmptyState mark 基座),
   继承会把整枚 glyph 染成赤陶; 强调像素组仍走 --accent-base。
   【修正】上一轮误把本块插进首个内层 </template> 之后(SVG 内部), 现移到文件尾。 */
svg {
  display: block;
  color: var(--fg-secondary);
}
</style>
