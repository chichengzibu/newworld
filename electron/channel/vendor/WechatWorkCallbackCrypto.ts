/**
 * New World - Channel / vendor / WechatWorkCallbackCrypto
 *
 * 企业微信回调加解密内核 —— 纯函数实现已上移到 ./WXBizMsgCrypt(企业微信与
 * 微信公众号共享的腾讯 WXBizMsgCrypt 官方谱系内核),本文件只做带厂商命名的
 * 再导出,保持既有导入路径(WechatWorkCallbackServer / 单测)零改动。
 *
 * 【企业微信 receiveid 语义】自建应用回调 = corpid,第三方套件事件 = suiteid,
 * 个人主体第三方应用 = 空串;校验目标由 WechatWorkCallbackServer 传入。
 * 公众号(appId)走同一内核,见 WechatMpCallbackServer。
 *
 * 【验证】官方文档《加解密方案说明》(developer.work.weixin.qq.com 文档 90968)
 * 示例的已知答案测试(KAT)向量见 tests/unit/wechat-work-callback-crypto.test.ts:
 * 签名哈希、密文解密、receiveid 校验与明文结构逐项与官方示例对照。
 *
 * 【边界】本内核只含纯函数(无 HTTP/IO/配置读取)。回调端点、URL 验证
 * 挑战、字段映射、重试语义与媒体下载是 WechatWorkCallbackServer 的职责;
 * 密文大小限制由接入层负责(与 IMWebhookServer maxBodyBytes 同口径)。
 */

export {
  deriveAesKey as deriveWechatWorkAesKey,
  computeMsgSignature as computeWechatWorkSignature,
  verifyMsgSignature as verifyWechatWorkSignature,
  decryptCallbackMessage as decryptWechatWorkCallback,
  encryptPassiveReply as encryptWechatWorkPassiveReply,
  buildPassiveReplyXml as buildWechatWorkPassiveReplyXml,
  ENCODING_AES_KEY_LENGTH as WECHAT_WORK_ENCODING_AES_KEY_LENGTH,
  AES_KEY_BYTES as WECHAT_WORK_AES_KEY_BYTES,
  BLOCK_SIZE as WECHAT_WORK_BLOCK_SIZE,
  MAX_PLAINTEXT_BYTES as WECHAT_WORK_MAX_PLAINTEXT_BYTES,
} from './WXBizMsgCrypt'

export type {
  WXBizDecryptParams as WechatWorkDecryptParams,
  WXBizDecryptFailureReason as WechatWorkDecryptFailureReason,
  WXBizDecryptResult as WechatWorkDecryptResult,
  WXBizEncryptParams as WechatWorkEncryptParams,
  WXBizEncryptedReply as WechatWorkEncryptedReply,
} from './WXBizMsgCrypt'
