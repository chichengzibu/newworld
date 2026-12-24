<template>
  <!-- inc-462: catch-all 404 —— 未知地址曾只渲染图标栏加空白主区(实测 /im 等),
       无任何引导。现复用统一空态组件, 品牌基座 + 一句话现状 + 返回动作。 -->
  <div class="notfound-page">
    <EmptyState :icon="Compass" :title="t('notFound.title')" :description="t('notFound.desc')">
      <template #action>
        <el-button type="primary" data-testid="notfound-back" @click="router.push('/chat')">
          {{ t('notFound.back') }}
        </el-button>
      </template>
    </EmptyState>
  </div>
</template>

<script setup lang="ts">
import { useRouter } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { Compass } from '@element-plus/icons-vue';
import EmptyState from '@/components/common/EmptyState.vue';

const { t } = useI18n();
const router = useRouter();
</script>

<style lang="scss" scoped>
.notfound-page {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 60vh;
}
</style>
