<template>
  <div class="im-accounts" :class="{ 'is-embedded': embedded }">
    <h2 v-if="!embedded">{{ t('nav.imAccounts') }}</h2>
    <p class="im-hint">{{ t('imAccounts.hint') }}</p>

    <el-tabs v-model="activeTab" class="im-tabs">
      <el-tab-pane :label="t('imAccounts.feishu')" name="feishu">
        <el-form :model="feishu" label-width="120px">
          <el-form-item :label="t('imAccounts.appId')">
            <el-input v-model="feishu.appId" placeholder="cli_xxx" />
          </el-form-item>
          <el-form-item :label="t('imAccounts.appSecret')">
            <el-input v-model="feishu.appSecret" type="password" placeholder="xxx" />
          </el-form-item>
          <el-form-item :label="t('imAccounts.feishuVerificationToken')">
            <el-input v-model="feishu.callbackToken" type="password" :placeholder="t('imAccounts.feishuCallbackTokenPlaceholder')" />
          </el-form-item>
          <el-form-item :label="t('imAccounts.feishuEncryptKey')">
            <el-input v-model="feishu.callbackEncryptKey" type="password" :placeholder="t('imAccounts.feishuEncryptKeyPlaceholder')" />
          </el-form-item>
          <el-form-item :label="t('imAccounts.callbackPort')">
            <el-input-number
              v-model="feishu.callbackPort"
              :min="0"
              :max="65535"
              :step="1"
              :controls="false"
              :placeholder="t('imAccounts.callbackPortPlaceholder')"
            />
          </el-form-item>
          <el-form-item>
            <el-switch v-model="feishu.enabled" :active-text="t('common.enable')" :inactive-text="t('common.disable')" />
            <el-button @click="testConnection('im-feishu', feishu)" :loading="testing['im-feishu']">
              {{ t('imAccounts.testConnection') }}
            </el-button>
          </el-form-item>
          <el-form-item v-if="testResults['im-feishu']">
            <el-alert :type="testResults['im-feishu'].ok ? 'success' : 'error'" :title="testResults['im-feishu'].message" :closable="false" />
          </el-form-item>
        </el-form>
      </el-tab-pane>

      <el-tab-pane :label="t('imAccounts.dingtalk')" name="dingtalk">
        <el-form :model="dingtalk" label-width="120px">
          <el-form-item :label="t('imAccounts.appKey')">
            <el-input v-model="dingtalk.appKey" placeholder="xxx" />
          </el-form-item>
          <el-form-item :label="t('imAccounts.appSecret')">
            <el-input v-model="dingtalk.appSecret" type="password" />
          </el-form-item>
          <el-form-item :label="t('imAccounts.webhook')">
            <el-input v-model="dingtalk.webhookUrl" placeholder="https://oapi.dingtalk.com/robot/send?access_token=xxx" />
          </el-form-item>
          <el-form-item :label="t('imAccounts.callbackPort')">
            <el-input-number
              v-model="dingtalk.callbackPort"
              :min="0"
              :max="65535"
              :step="1"
              :controls="false"
              :placeholder="t('imAccounts.callbackPortPlaceholder')"
            />
          </el-form-item>
          <el-form-item>
            <el-switch v-model="dingtalk.enabled" :active-text="t('common.enable')" :inactive-text="t('common.disable')" />
            <el-button @click="testConnection('im-dingtalk', dingtalk)" :loading="testing['im-dingtalk']">
              {{ t('imAccounts.testConnection') }}
            </el-button>
          </el-form-item>
          <el-form-item v-if="testResults['im-dingtalk']">
            <el-alert :type="testResults['im-dingtalk'].ok ? 'success' : 'error'" :title="testResults['im-dingtalk'].message" :closable="false" />
          </el-form-item>
        </el-form>
      </el-tab-pane>

      <el-tab-pane :label="t('imAccounts.wechatwork')" name="wechatwork">
        <el-form :model="wechatwork" label-width="120px">
          <el-form-item :label="t('imAccounts.corpId')">
            <el-input v-model="wechatwork.corpId" placeholder="wwxxx" />
          </el-form-item>
          <el-form-item :label="t('imAccounts.corpSecret')">
            <el-input v-model="wechatwork.corpSecret" type="password" />
          </el-form-item>
          <el-form-item :label="t('imAccounts.agentId')">
            <el-input v-model="wechatwork.agentId" placeholder="1000002" />
          </el-form-item>
          <el-form-item :label="t('imAccounts.callbackToken')">
            <el-input v-model="wechatwork.callbackToken" type="password" :placeholder="t('imAccounts.vendorCallbackTokenPlaceholder')" />
          </el-form-item>
          <el-form-item :label="t('imAccounts.callbackEncodingAesKey')">
            <el-input v-model="wechatwork.callbackEncodingAesKey" type="password" :placeholder="t('imAccounts.encodingAesKeyPlaceholder')" />
          </el-form-item>
          <el-form-item :label="t('imAccounts.callbackPort')">
            <el-input-number
              v-model="wechatwork.callbackPort"
              :min="0"
              :max="65535"
              :step="1"
              :controls="false"
              :placeholder="t('imAccounts.callbackPortPlaceholder')"
            />
          </el-form-item>
          <el-form-item>
            <el-switch v-model="wechatwork.enabled" :active-text="t('common.enable')" :inactive-text="t('common.disable')" />
            <el-button @click="testConnection('im-wechat-work', wechatwork)" :loading="testing['im-wechat-work']">
              {{ t('imAccounts.testConnection') }}
            </el-button>
          </el-form-item>
          <el-form-item v-if="testResults['im-wechat-work']">
            <el-alert :type="testResults['im-wechat-work'].ok ? 'success' : 'error'" :title="testResults['im-wechat-work'].message" :closable="false" />
          </el-form-item>
        </el-form>
      </el-tab-pane>

      <el-tab-pane :label="t('imAccounts.wechat')" name="wechat">
        <el-form :model="wechat" label-width="120px">
          <el-form-item :label="t('imAccounts.appId')">
            <el-input v-model="wechat.appId" placeholder="wx..." />
          </el-form-item>
          <el-form-item :label="t('imAccounts.appSecret')">
            <el-input v-model="wechat.appSecret" type="password" />
          </el-form-item>
          <el-form-item :label="t('imAccounts.callbackToken')">
            <el-input v-model="wechat.callbackToken" type="password" :placeholder="t('imAccounts.vendorCallbackTokenPlaceholder')" />
          </el-form-item>
          <el-form-item :label="t('imAccounts.callbackEncodingAesKey')">
            <el-input v-model="wechat.callbackEncodingAesKey" type="password" :placeholder="t('imAccounts.encodingAesKeyPlaceholder')" />
          </el-form-item>
          <el-form-item :label="t('imAccounts.callbackPort')">
            <el-input-number
              v-model="wechat.callbackPort"
              :min="0"
              :max="65535"
              :step="1"
              :controls="false"
              :placeholder="t('imAccounts.callbackPortPlaceholder')"
            />
          </el-form-item>
          <el-form-item>
            <el-switch v-model="wechat.enabled" :active-text="t('common.enable')" :inactive-text="t('common.disable')" />
            <el-button @click="testConnection('im-wechat', wechat)" :loading="testing['im-wechat']">
              {{ t('imAccounts.testConnection') }}
            </el-button>
          </el-form-item>
          <el-form-item v-if="testResults['im-wechat']">
            <el-alert :type="testResults['im-wechat'].ok ? 'success' : 'error'" :title="testResults['im-wechat'].message" :closable="false" />
          </el-form-item>
        </el-form>
      </el-tab-pane>

      <el-tab-pane :label="t('imAccounts.whatsapp')" name="whatsapp">
        <el-form :model="whatsapp" label-width="120px">
          <el-form-item :label="t('imAccounts.phoneNumberId')">
            <el-input v-model="whatsapp.phoneNumberId" placeholder="102290129302442" />
          </el-form-item>
          <el-form-item :label="t('imAccounts.accessToken')">
            <el-input v-model="whatsapp.botToken" type="password" />
          </el-form-item>
          <el-form-item :label="t('imAccounts.whatsappVerifyToken')">
            <el-input v-model="whatsapp.callbackToken" type="password" :placeholder="t('imAccounts.whatsappCallbackTokenPlaceholder')" />
          </el-form-item>
          <el-form-item :label="t('imAccounts.appSecret')">
            <el-input v-model="whatsapp.appSecret" type="password" :placeholder="t('imAccounts.whatsappAppSecretPlaceholder')" />
          </el-form-item>
          <el-form-item :label="t('imAccounts.callbackPort')">
            <el-input-number
              v-model="whatsapp.callbackPort"
              :min="0"
              :max="65535"
              :step="1"
              :controls="false"
              :placeholder="t('imAccounts.callbackPortPlaceholder')"
            />
          </el-form-item>
          <el-form-item>
            <el-switch v-model="whatsapp.enabled" :active-text="t('common.enable')" :inactive-text="t('common.disable')" />
            <el-button @click="testConnection('im-whatsapp', whatsapp)" :loading="testing['im-whatsapp']">
              {{ t('imAccounts.testConnection') }}
            </el-button>
          </el-form-item>
          <el-form-item v-if="testResults['im-whatsapp']">
            <el-alert :type="testResults['im-whatsapp'].ok ? 'success' : 'error'" :title="testResults['im-whatsapp'].message" :closable="false" />
          </el-form-item>
        </el-form>
      </el-tab-pane>
    </el-tabs>

    <div class="im-actions">
      <el-button type="primary" @click="saveAll" :loading="isSaving">{{ t('imAccounts.saveAll') }}</el-button>
    </div>

    <el-card class="im-flow">
      <h3>{{ t('imAccounts.usageFlow') }}</h3>
      <ol class="im-steps">
        <li v-html="t('imAccounts.step1')"></li>
        <li>{{ t('imAccounts.step2') }}</li>
        <li v-html="t('imAccounts.step3')"></li>
        <li v-html="t('imAccounts.step4')"></li>
        <li>{{ t('imAccounts.step5') }}</li>
        <li>{{ t('imAccounts.step6') }}</li>
      </ol>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, onMounted } from 'vue';
import { ElMessage } from "element-plus/es/components/message/index";
import { useI18n } from 'vue-i18n';

/** v4.9：内嵌进设置页配置中心时隐藏自带标题，交由外层滚动 */
defineProps<{ embedded?: boolean }>();

const { t } = useI18n();

const activeTab = ref('feishu');

const feishu = reactive({ appId: '', appSecret: '', callbackToken: '', callbackEncryptKey: '', callbackPort: 0, enabled: false });
const dingtalk = reactive({ appKey: '', appSecret: '', webhookUrl: '', callbackPort: 0, enabled: false });
const wechatwork = reactive({ corpId: '', corpSecret: '', agentId: '', callbackToken: '', callbackEncodingAesKey: '', callbackPort: 0, enabled: false });
const wechat = reactive({ appId: '', appSecret: '', callbackToken: '', callbackEncodingAesKey: '', callbackPort: 0, enabled: false });
const whatsapp = reactive({ phoneNumberId: '', botToken: '', callbackToken: '', appSecret: '', callbackPort: 0, enabled: false });

const testing = reactive<Record<string, boolean>>({});
const testResults = reactive<Record<string, { ok: boolean; message: string } | null>>({});
const isSaving = ref(false);

async function loadConfigs(): Promise<void> {
  try {
    const result = await (window as any).electronAPI.channelConfig.get();
    const configs: any[] = result && result.success && Array.isArray(result.data) ? result.data : [];
    const feishuConfig = configs.find((c: any) => c.channelKind === 'im-feishu');
    if (feishuConfig) {
      feishu.appId = feishuConfig.appId ?? '';
      feishu.appSecret = feishuConfig.appSecret ?? '';
      feishu.callbackToken = feishuConfig.callbackToken ?? '';
      feishu.callbackEncryptKey = feishuConfig.callbackEncryptKey ?? '';
      feishu.callbackPort = typeof feishuConfig.callbackPort === 'number' ? feishuConfig.callbackPort : 0;
      feishu.enabled = feishuConfig.enabled ?? false;
    }
    const dingtalkConfig = configs.find((c: any) => c.channelKind === 'im-dingtalk');
    if (dingtalkConfig) {
      dingtalk.appKey = dingtalkConfig.appKey ?? '';
      dingtalk.appSecret = dingtalkConfig.appSecret ?? '';
      dingtalk.webhookUrl = dingtalkConfig.webhookUrl ?? '';
      dingtalk.callbackPort = typeof dingtalkConfig.callbackPort === 'number' ? dingtalkConfig.callbackPort : 0;
      dingtalk.enabled = dingtalkConfig.enabled ?? false;
    }
    const wechatConfig = configs.find((c: any) => c.channelKind === 'im-wechat-work');
    if (wechatConfig) {
      wechatwork.corpId = wechatConfig.corpId ?? '';
      wechatwork.corpSecret = wechatConfig.corpSecret ?? '';
      wechatwork.agentId = wechatConfig.agentId ?? '';
      wechatwork.callbackToken = wechatConfig.callbackToken ?? '';
      wechatwork.callbackEncodingAesKey = wechatConfig.callbackEncodingAesKey ?? '';
      wechatwork.callbackPort = typeof wechatConfig.callbackPort === 'number' ? wechatConfig.callbackPort : 0;
      wechatwork.enabled = wechatConfig.enabled ?? false;
    }
    const wechatMpConfig = configs.find((c: any) => c.channelKind === 'im-wechat');
    if (wechatMpConfig) {
      wechat.appId = wechatMpConfig.appId ?? '';
      wechat.appSecret = wechatMpConfig.appSecret ?? '';
      wechat.callbackToken = wechatMpConfig.callbackToken ?? '';
      wechat.callbackEncodingAesKey = wechatMpConfig.callbackEncodingAesKey ?? '';
      wechat.callbackPort = typeof wechatMpConfig.callbackPort === 'number' ? wechatMpConfig.callbackPort : 0;
      wechat.enabled = wechatMpConfig.enabled ?? false;
    }
    const whatsappConfig = configs.find((c: any) => c.channelKind === 'im-whatsapp');
    if (whatsappConfig) {
      whatsapp.phoneNumberId = whatsappConfig.phoneNumberId ?? '';
      whatsapp.botToken = whatsappConfig.botToken ?? '';
      whatsapp.callbackToken = whatsappConfig.callbackToken ?? '';
      whatsapp.appSecret = whatsappConfig.appSecret ?? '';
      whatsapp.callbackPort = typeof whatsappConfig.callbackPort === 'number' ? whatsappConfig.callbackPort : 0;
      whatsapp.enabled = whatsappConfig.enabled ?? false;
    }
  } catch (e) {
    console.warn('loadConfigs failed', e);
  }
}

async function testConnection(platform: string, config: any): Promise<void> {
  testing[platform] = true;
  testResults[platform] = null;
  try {
    const result = await (window as any).electronAPI.channelConfig.test({ platform, config });
    testResults[platform] = { ok: !!result.success, message: result.message ?? '' };
  } catch (e) {
    testResults[platform] = { ok: false, message: String(e) };
  } finally {
    testing[platform] = false;
  }
}

async function saveAll(): Promise<void> {
  isSaving.value = true;
  try {
    await Promise.all([
      (window as any).electronAPI.channelConfig.save({ platform: 'im-feishu', config: feishu }),
      (window as any).electronAPI.channelConfig.save({ platform: 'im-dingtalk', config: dingtalk }),
      (window as any).electronAPI.channelConfig.save({ platform: 'im-wechat-work', config: wechatwork }),
      (window as any).electronAPI.channelConfig.save({ platform: 'im-wechat', config: wechat }),
      (window as any).electronAPI.channelConfig.save({ platform: 'im-whatsapp', config: whatsapp }),
    ]);
    ElMessage.success(t('imAccounts.saved'));
  } catch (e) {
    ElMessage.error(t('imAccounts.saveFailed', { error: String(e) }));
  } finally {
    isSaving.value = false;
  }
}

onMounted(loadConfigs);
</script>

<style lang="scss" scoped>
.im-accounts {
  padding: var(--content-padding);
  max-width: var(--content-max-width);
  margin: 0 auto;
}
/* v4.9 内嵌态：设置页已提供留白 */
.im-accounts.is-embedded {
  padding: 0;
  max-width: none;
  margin: 0;
}

.im-hint {
  color: var(--text-secondary, #666);
  font-size: var(--font-size-body, 14px);
  margin-bottom: var(--space-lg, 24px);
}

.im-tabs {
  margin-bottom: var(--space-lg, 24px);
}

.im-actions {
  display: flex;
  justify-content: flex-end;
  margin-bottom: var(--space-lg, 24px);
}

.im-flow {
  margin-top: var(--space-lg, 24px);
}

.im-steps {
  padding-left: var(--space-lg, 24px);
  font-size: var(--font-size-body, 14px);
  line-height: 1.8;
}

code {
  background: var(--card-bg, #f5f5f5);
  padding: 2px 6px;
  border-radius: var(--radius-sm, 4px);
  font-family: var(--font-family-mono, monospace);
  font-size: var(--font-size-caption-1, 11px);
}
</style>