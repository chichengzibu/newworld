<template>
  <div class="clawhub-page">
    <div class="page-header">
      <div class="header-left">
        <h1 class="page-title">{{ t('clawhub.title') }}</h1>
        <p class="page-desc">
          {{ t('clawhub.desc') }}
        </p>
      </div>
    </div>

    <!--
      【M4-X 清理】本页原先有 5 个页签,其中 4 个是**本地演示**:
      「浏览市场(本地)」「发布技能(本地)」「审核队列(本地)」「技能模板」。
      审计结论(逐条查过读写路径):
      - 本地市场的"下载"按钮是 **stub**(只弹 toast,什么都不装)
      - 本地市场"审核通过"的条目**永远装不上** —— 它只写 userData/clawhub-skills.json
      - 「一键实例化」把技能写到 `userData/templates/` —— **SkillLoader 从不扫这个目录**
        (它只扫技能目录 + 用户自加目录),所以模板实例化出来的东西**不是技能**;
        且 SelfLearner 也不读模板 → 整条链是死的
      故这 4 个页签连同其后端(ClawHubManager)一并删除 —— M3-F 已有先例:
      「零生产调用方的 CRUD 是负担,静默的空转比缺功能更难查」。

      留下的这一页是**远程仓库** —— 唯一真正走网络、且**信任模型不同**的能力:
      自建仓库的包由作者私钥签名、应用验签(公开可校验);
      与「开源技能库」那些无签名的公开 SKILL.md 集合不是一回事。
    -->
    <!-- inc-435: 语义说明改左竖线安静 note(效果图 .note 语言), 退役 el-alert 彩条 -->
    <div class="clawhub-note">
      <span class="clawhub-note__bar" aria-hidden="true"></span>
      <p class="clawhub-note__text">{{ t('clawhub.alert') }}</p>
    </div>

    <!-- Voice 同族 band 分节 (循 inc-435/438 分节语言): 整页 el-card 外框退役, border-top 发丝线 + 11px 大写 0.08em 分节小标 -->
    <section class="clawhub-band">
      <div class="clawhub-band-head">{{ t('clawhub.bands.registry') }}</div>

      <div class="registry-header">
        <el-input
          v-model="registryBaseUrl"
          :placeholder="t('clawhub.basePlaceholder')"
          clearable
          class="registry-input"
        />
        <el-button type="primary" :loading="registryLoading" @click="loadRegistry">
          {{ registryList.length ? t('clawhub.checkUpdates') : t('clawhub.connect') }}
        </el-button>
        <span v-if="registryList.length" class="registry-meta">
          {{ t('clawhub.registryMeta', { count: registryList.length, updatable: registryList.filter((r) => r.hasUpdate && !r.revoked).length }) }}
        </span>
        <span v-else-if="!registryLoading" class="registry-meta registry-meta--muted">
          {{ t('clawhub.offlineHint') }}
        </span>
      </div>

      <div v-if="registryList.length === 0 && registryLoading" class="empty-state">
        <el-skeleton :rows="3" animated />
      </div>

      <div v-else-if="registryList.length === 0" class="empty-hint">
        <!-- 【设计审计 #P1-5】环境变量/文件路径是运维细节 → 用户视角一句话, 细节收进 hover -->
        <p :title="t('clawhub.opsTooltip')">
          {{ t('clawhub.emptyHint') }}
        </p>
      </div>

      <el-row v-else :gutter="16" class="registry-grid">
        <el-col v-for="r in registryList" :key="r.id" :xs="24" :sm="12" :md="8" :lg="6">
          <el-card class="registry-card" shadow="never">
            <div class="registry-card-header">
              <h4>{{ r.name }}</h4>
              <el-tag size="small" type="info">{{ r.category }}</el-tag>
            </div>
            <!-- inc-85: 已撤销条目 fail-closed —— 如实显示「已撤销」并隐藏安装入口;
                 title 由原生 span 承载(与 SkillCard 徽标同一修正:el-tag 不透传 attr)。 -->
            <div v-if="r.revoked" class="registry-revoked">
              <span :title="revokedTitle(r)">
                <el-tag size="small" type="danger">{{ t('clawhub.revoked') }}</el-tag>
              </span>
            </div>
            <p class="registry-desc">{{ r.description }}</p>
            <!-- inc-82: 来源与签名可见 —— 作者 + 签名包徽标;
                 title 由原生 span 承载(与 SkillCard 徽标同一修正:el-tag 不透传 attr)。 -->
            <div class="registry-author">
              <span v-if="r.author">{{ t('clawhub.author') }}: {{ r.author }}</span>
              <span class="registry-sig" :title="t('clawhub.sigTooltip')">
                <el-tag size="small" type="success" effect="plain">{{ t('clawhub.signed') }}</el-tag>
              </span>
            </div>
            <div class="registry-tags">
              <el-tag v-for="tag in r.tags" :key="tag" size="small" effect="plain">{{ tag }}</el-tag>
            </div>
            <div class="registry-version">
              <span>{{ t('clawhub.remote') }} v{{ r.version }}</span>
              <span v-if="r.installedVersion">
                · {{ t('clawhub.installedVer') }} v{{ r.installedVersion }}
                <el-tag v-if="r.hasUpdate" size="small" type="warning">{{ t('clawhub.updatable') }}</el-tag>
                <el-tag v-else size="small" type="success">{{ t('clawhub.upToDate') }}</el-tag>
              </span>
              <span v-else>· {{ t('clawhub.notInstalled') }}</span>
            </div>
            <el-button
              v-if="!r.revoked"
              type="primary"
              size="small"
              class="registry-install-btn"
              :loading="installingId === r.id"
              @click="installFromRegistry(r)"
            >
              {{ r.installedVersion ? (r.hasUpdate ? t('clawhub.update') : t('clawhub.reinstall')) : t('clawhub.install') }}
            </el-button>
          </el-card>
        </el-col>
      </el-row>
    </section>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { useI18n } from 'vue-i18n';
import { clauseSeparator, formatDateTime } from '@/utils/localeFormat';

// inc-424 i18n 二期: 视图文案全量走语言包
const { t } = useI18n();

/**
 * 私有技能仓库（自建、带签名）。
 *
 * 【与「开源技能库」的区别 —— 信任模型不同,不是同一件事的两种 UI】
 * - 开源技能库(SkillHub,技能页内):公开的 SKILL.md 集合,**无签名**,
 *   靠"公开可校验"取信 —— 拿到的就是上游仓库里那份字节。
 * - 私有仓库(本页):自建托管,**每个 zip 由作者私钥签名、应用验签**,
 *   改一个字节就装不上。
 * 两者可以并存:公开的找开源库,自建的走本页。
 */
/** 【inc-85】撤销原因 tooltip —— 原因与时间, 有则展示 */
const revokedTitle = (r: any): string => {
  const parts: string[] = [t('clawhub.revokedTitle')]
  if (r?.revokedReason) parts.push(t('clawhub.revokedReason', { reason: r.revokedReason }))
  if (typeof r?.revokedAt === 'number' && r.revokedAt > 0) {
    parts.push(t('clawhub.revokedAt', { time: formatDateTime(r.revokedAt) }))
  }
  return parts.join(clauseSeparator())
}

const registryList = ref<any[]>([]);
const registryLoading = ref(false);
const registryBaseUrl = ref('');
const installingId = ref<string | null>(null);

async function loadRegistry(): Promise<void> {
  registryLoading.value = true;
  try {
    const r = await (window as any).electronAPI.channel.clawhubRegistryList(
      registryBaseUrl.value.trim() || undefined,
    );
    if (r?.success) {
      registryList.value = r.data || [];
      if (registryList.value.length === 0) {
        ElMessage.info(t('clawhub.registryEmpty'));
      }
    } else {
      ElMessage.error(`${t('clawhub.connectFailed')}: ${r?.error || t('clawhub.unknownError')}`);
    }
  } catch (e) {
    ElMessage.error(`${t('clawhub.connectFailed')}: ${String(e)}`);
  } finally {
    registryLoading.value = false;
  }
}

async function installFromRegistry(entry: any): Promise<void> {
  installingId.value = entry.id;
  try {
    const r = await (window as any).electronAPI.channel.clawhubRegistryInstall(
      entry.id,
      registryBaseUrl.value.trim() || undefined,
    );
    if (r?.success) {
      ElMessage.success(t('clawhub.installedToast', { name: entry.name }));
      await loadRegistry();
    } else {
      ElMessage.error(`${t('clawhub.installFailed')}: ${r?.error || t('clawhub.unknownError')}`);
    }
  } catch (e) {
    ElMessage.error(`${t('clawhub.installFailed')}: ${String(e)}`);
  } finally {
    installingId.value = null;
  }
}
</script>

<style lang="scss" scoped>

/* inc-435: 左竖线安静 note(效果图 .note) */
.clawhub-note {
  display: flex;
  gap: 10px;
  align-items: stretch;
  margin-bottom: var(--space-md);
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-elevated);

  &__bar {
    flex: 0 0 2px;
    border-radius: 1px;
    background: var(--accent-base);
    opacity: 0.55;
  }

  &__text {
    margin: 0;
    font-size: var(--font-size-caption-1);
    line-height: 1.65;
    color: var(--fg-secondary);
  }
}
/* Voice 同族 band 分节 (循 inc-435/438 分节语言): border-top 发丝线 + 小标循 .voice-band-head */
.clawhub-band {
  border-top: 1px solid var(--border-subtle);
}
.clawhub-band-head {
  font-size: var(--font-size-caption-2);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--fg-tertiary);
  padding: 20px 0 8px;
}
.clawhub-page {
  padding: var(--space-lg);
}
.page-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  margin-bottom: var(--space-lg);
}
.header-left {
  min-width: 0;
}
.page-title {
  font-size: var(--font-size-title-1);
  font-weight: var(--font-weight-semibold);
  margin: 0 0 4px;
}
.page-desc {
  color: var(--fg-tertiary);
  font-size: var(--font-size-callout);
  margin: 0;
}
.registry-header {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
  margin-bottom: 16px;
}
/* registry 基址输入: 内联 width:420px 退役为 class —— 260px 起弹性伸缩, 至多 420px */
.registry-input {
  flex: 1 1 260px;
  min-width: 0;
  max-width: 420px;
}
.registry-meta {
  font-size: var(--font-size-caption-1);
  color: var(--fg-tertiary);
}
.registry-meta--muted {
  opacity: 0.75;
}
.empty-hint {
  color: var(--fg-tertiary);
  font-size: var(--font-size-callout);
  padding: var(--space-md) 0;
}
.registry-grid {
  margin-top: 8px;
}
.registry-card {
  margin-bottom: 16px;
  /* min-height 取代固定高: 内容多时自然长高, 卡内不再嵌套滚动 */
  min-height: 230px;
  display: flex;
  flex-direction: column;
  /* 外框走 tokens: 抬升底 + 发丝描边, 阴影退役 (模板 shadow="never") */
  background: var(--bg-elevated);
  border: 1px solid var(--border-base);
  box-shadow: none;
}
.registry-card :deep(.el-card__body) {
  display: flex;
  flex-direction: column;
  flex-grow: 1;
  padding: 14px;
}
.registry-card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}
.registry-card-header h4 {
  margin: 0;
  font-size: var(--font-size-body);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.registry-desc {
  font-size: var(--font-size-caption-1);
  color: var(--fg-tertiary);
  margin: 0 0 8px;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.registry-revoked {
  margin: 0 0 8px;
}
.registry-revoked > span {
  display: inline-flex;
}
.registry-author {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--font-size-caption-1);
  color: var(--fg-tertiary);
  margin: 0 0 8px;
}
.registry-sig {
  display: inline-flex;
  flex-shrink: 0;
}
.registry-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-bottom: 8px;
}
.registry-version {
  margin-top: auto;
  font-size: var(--font-size-caption-1);
  color: var(--fg-tertiary);
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}
.registry-install-btn {
  width: 100%;
}
</style>
