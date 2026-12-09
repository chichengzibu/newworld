/**
 * New World - Channel 域入口 (W7.1)
 */

export { ChannelRouter } from './ChannelRouter'
export type {
  ChannelMetadata,
  ChannelKind,
  RouteRule,
  ChannelAuditEntry,
  ProcessedMessage,
} from './ChannelTypes'
export type { StoredMessage } from './IMMessageStore'
export { IMConfigStore } from './IMConfigStore'
export type { IMConfig } from './IMConfigStore'
export { IMMessageStore } from './IMMessageStore'
export { IMInboundGuard } from './IMInboundGuard'
export type {
  IMInboundGuardDecision,
  IMInboundGuardOptions,
  IMInboundGuardReason,
} from './IMInboundGuard'
export {
  FileIMInboundGuardPersistence,
  IM_INBOUND_GUARD_SCHEMA_VERSION,
} from './IMInboundGuardStore'
export type {
  IMInboundGuardPersistence,
  IMInboundGuardState,
} from './IMInboundGuardStore'
export { IMPermissionManager } from './IMPermissionManager'
export { IMSecurityManager } from './IMSecurityManager'
export { IMMessageRouter } from './IMMessageRouter'
export type { RouteDecision } from './IMMessageRouter'
