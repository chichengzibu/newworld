/**
 * New World - 聊天配置管理器
 * 
 * 职责：
 * 1. 会话和消息的持久化存储
 * 2. 聊天设置的存储
 */


import { join } from 'path';
import { getHost } from '../platform/runtime'
import { existsSync, mkdirSync } from 'fs';
import { LogManager } from '../core/LogManager';
import { Conversation, ChatMessage, ChatSettings, DEFAULT_CHAT_SETTINGS } from './ChatTypes';
import { searchConversations, type ConversationSearchHit, type ConversationSearchOptions } from './ConversationSearch';
import {
  assertPlainRecord,
  mergeWithDefaults,
  preserveJsonFile,
  readVersionedJson,
  sanitizeJsonValue,
  writeVersionedJson,
  type PersistenceHealth,
} from '../core/persistedJson';

export const CHAT_SCHEMA_VERSION = 2

export class ChatConfig {
  private static instance: ChatConfig;
  private log = LogManager.getInstance();
  private configPath: string;
  private conversations: Map<string, Conversation> = new Map();
  private settings: ChatSettings = { ...DEFAULT_CHAT_SETTINGS };
  private lastProviderId: string | null = null;
  private lastModelId: string | null = null;
  private writeBlocked = false;
  private health: PersistenceHealth | null = null;

  private constructor() {
    const userDataPath = getHost().getPath('userData');
    this.configPath = join(userDataPath, 'chat.json');
    this.loadConfig();
  }

  public static getInstance(): ChatConfig {
    if (!ChatConfig.instance) {
      ChatConfig.instance = new ChatConfig();
    }
    return ChatConfig.instance;
  }

  private loadConfig(): void {
    const dir = getHost().getPath('userData');
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }

    const result = readVersionedJson(this.configPath, CHAT_SCHEMA_VERSION)
    if (result.kind === 'missing') {
      this.initDefault();
      try {
        this.saveConfig();
      } catch (error) {
        this.recordWriteError(error);
      }
      this.log.info('初始化默认聊天配置');
      return
    }

    if (result.kind === 'future-schema') {
      this.initDefault();
      this.writeBlocked = true;
      this.health = {
        status: 'protected',
        filePath: this.configPath,
        schemaVersion: CHAT_SCHEMA_VERSION,
        sourceSchemaVersion: result.sourceSchemaVersion,
        preservedPath: result.preservedPath,
        error: result.error,
        detectedAt: Date.now(),
      }
      this.log.error('聊天配置来自更高版本，本次只读保护，拒绝覆盖', this.health);
      return
    }

    if (result.kind === 'corrupt') {
      this.initDefault();
      try {
        this.saveConfig();
      } catch (error) {
        this.recordWriteError(error);
      }
      this.health = {
        status: 'recovered',
        filePath: this.configPath,
        schemaVersion: CHAT_SCHEMA_VERSION,
        preservedPath: result.preservedPath,
        error: result.error,
        detectedAt: Date.now(),
      }
      this.log.error('聊天配置损坏，已保留原文件并恢复默认值', this.health);
      return
    }

    let migrationSnapshot: string | undefined
    try {
      if (result.kind === 'legacy') {
        try {
          migrationSnapshot = preserveJsonFile(this.configPath, 'pre-migration', 1, false)
        } catch (error) {
          this.log.warn('聊天配置迁移前快照失败，继续使用原子写迁移', error)
        }
      }

      const parsed = this.parseStoredConfig(result.value)
      this.conversations.clear()
      for (const conv of parsed.conversations) this.conversations.set(conv.id, conv)
      this.settings = parsed.settings
      this.lastProviderId = parsed.lastProviderId
      this.lastModelId = parsed.lastModelId
      this.health = {
        status: result.kind === 'legacy' ? 'migrated' : 'healthy',
        filePath: this.configPath,
        schemaVersion: CHAT_SCHEMA_VERSION,
        sourceSchemaVersion: result.kind === 'legacy' ? 1 : result.sourceSchemaVersion,
        preservedPath: migrationSnapshot,
        detectedAt: Date.now(),
      }
      if (result.kind === 'legacy') this.saveConfig()
      this.log.info('聊天配置加载成功', { count: this.conversations.size })
    } catch (error) {
      let preservedPath = result.preservedPath
      try {
        preservedPath = preserveJsonFile(this.configPath, 'corrupt')
      } catch {
        // Keep the original file if isolation is not possible.
      }
      this.initDefault();
      this.health = {
        status: 'recovered',
        filePath: this.configPath,
        schemaVersion: CHAT_SCHEMA_VERSION,
        preservedPath,
        error: error instanceof Error ? error.message : String(error),
        detectedAt: Date.now(),
      }
      this.log.error('聊天配置加载失败，已隔离并恢复默认值', this.health);
      try {
        this.saveConfig()
      } catch (saveError) {
        this.recordWriteError(saveError)
      }
    }
  }

  private initDefault(): void {
    this.conversations.clear();
    this.settings = { ...DEFAULT_CHAT_SETTINGS };
    this.lastProviderId = null;
    this.lastModelId = null;
  }

  private saveConfig(): void {
    if (this.writeBlocked) {
      throw new Error('聊天配置由更高版本写入，当前版本不会覆盖该文件')
    }
    try {
      writeVersionedJson(this.configPath, CHAT_SCHEMA_VERSION, {
        version: getHost().getVersion(),
        conversations: Array.from(this.conversations.values()),
        settings: this.settings,
        lastProviderId: this.lastProviderId,
        lastModelId: this.lastModelId
      });
      this.log.debug('聊天配置已保存');
    } catch (error) {
      this.recordWriteError(error)
      this.log.error('聊天配置保存失败', error);
      throw error
    }
  }

  private recordWriteError(error: unknown): void {
    this.health = {
      status: 'write-error',
      filePath: this.configPath,
      schemaVersion: CHAT_SCHEMA_VERSION,
      error: error instanceof Error ? error.message : String(error),
      detectedAt: Date.now(),
    }
  }

  private parseStoredConfig(data: unknown): {
    conversations: Conversation[]
    settings: ChatSettings
    lastProviderId: string | null
    lastModelId: string | null
  } {
    assertPlainRecord(data, '聊天配置')
    const rawConversations = data.conversations ?? []
    if (!Array.isArray(rawConversations)) {
      throw new Error('聊天配置 conversations 必须是数组')
    }

    const conversations: Conversation[] = []
    const ids = new Set<string>()
    for (const [index, raw] of rawConversations.entries()) {
      assertPlainRecord(raw, `聊天会话[${index}]`)
      if (typeof raw.id !== 'string' || !raw.id.trim()) {
        throw new Error(`聊天会话[${index}] 缺少合法 id`)
      }
      if (ids.has(raw.id)) throw new Error(`聊天会话 id 重复: ${raw.id}`)
      ids.add(raw.id)
      if (raw.messages !== undefined && !Array.isArray(raw.messages)) {
        throw new Error(`聊天会话 ${raw.id} 的 messages 必须是数组`)
      }

      const safe = sanitizeJsonValue(raw, `聊天会话 ${raw.id}`) as Record<string, unknown>
      conversations.push({
        ...safe,
        id: raw.id,
        title: typeof raw.title === 'string' && raw.title ? raw.title : '新对话',
        messages: Array.isArray(raw.messages) ? safe.messages as ChatMessage[] : [],
        providerId: typeof raw.providerId === 'string' ? raw.providerId : undefined,
        modelId: typeof raw.modelId === 'string' ? raw.modelId : undefined,
        permissionSetId: typeof raw.permissionSetId === 'string' ? raw.permissionSetId : undefined,
        createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
        updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
        status: raw.status === 'archived' ? 'archived' : 'active',
        pinned: raw.pinned === true,
      } as Conversation)
    }

    const rawSettings = data.settings ?? {}
    assertPlainRecord(rawSettings, '聊天设置')
    const settings = mergeWithDefaults(DEFAULT_CHAT_SETTINGS, rawSettings, '聊天设置')

    const nullableId = (value: unknown): string | null =>
      typeof value === 'string' && value ? value : null

    return {
      conversations,
      settings,
      lastProviderId: nullableId(data.lastProviderId),
      lastModelId: nullableId(data.lastModelId),
    }
  }

  public getAllConversations(): Conversation[] {
    return Array.from(this.conversations.values())
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  public getActiveConversations(): Conversation[] {
    return this.getAllConversations()
      .filter(c => c.status === 'active');
  }

  public getConversation(id: string): Conversation | undefined {
    return this.conversations.get(id);
  }

  public searchConversations(
    query: string,
    options?: ConversationSearchOptions,
  ): ConversationSearchHit[] {
    return searchConversations(Array.from(this.conversations.values()), query, options);
  }

  public getMessage(conversationId: string, messageId: string): ChatMessage | undefined {
    const conversation = this.conversations.get(conversationId);
    if (!conversation) return undefined;
    return conversation.messages.find(m => m.id === messageId);
  }

  public createConversation(data?: {
    title?: string;
    providerId?: string;
    modelId?: string;
    permissionSetId?: string;
    messages?: ChatMessage[];
  }): Conversation {
    const id = `conv_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const now = Date.now();
    
    const conversation: Conversation = {
      id,
      title: data?.title || `新对话 ${new Date().toLocaleString('zh-CN')}`,
      messages: data?.messages || [],
      providerId: data?.providerId || this.lastProviderId || undefined,
      modelId: data?.modelId || this.lastModelId || undefined,
      permissionSetId: data?.permissionSetId,
      createdAt: now,
      updatedAt: now,
      status: 'active',
      pinned: false
    };

    this.conversations.set(id, conversation);
    this.saveConfig();
    return conversation;
  }

  public updateConversation(id: string, updates: Partial<Conversation>): Conversation | null {
    const conversation = this.conversations.get(id);
    if (!conversation) {
      return null;
    }

    const updated: Conversation = {
      ...conversation,
      ...updates,
      id: conversation.id,
      createdAt: conversation.createdAt,
      updatedAt: Date.now()
    };

    this.conversations.set(id, updated);
    this.saveConfig();
    return updated;
  }

  public addMessage(conversationId: string, message: ChatMessage): ChatMessage | null {
    const conversation = this.conversations.get(conversationId);
    if (!conversation) {
      return null;
    }

    // 如果消息没有完整属性，补充它们
    const fullMessage: ChatMessage = {
      ...message,
      id: message.id || `msg_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      timestamp: message.timestamp || Date.now(),
      status: message.status || 'sent'
    };

    conversation.messages.push(fullMessage);
    conversation.updatedAt = Date.now();

    if (conversation.messages.length === 1) {
      conversation.title = this.generateTitle(fullMessage.content);
    }

    this.saveConfig();
    return fullMessage;
  }

  public updateMessage(conversationId: string, messageId: string, updates: Partial<ChatMessage>): ChatMessage | null {
    const conversation = this.conversations.get(conversationId);
    if (!conversation) {
      return null;
    }

    const msgIndex = conversation.messages.findIndex(m => m.id === messageId);
    if (msgIndex === -1) {
      return null;
    }

    conversation.messages[msgIndex] = {
      ...conversation.messages[msgIndex],
      ...updates
    };

    conversation.updatedAt = Date.now();
    this.saveConfig();
    return conversation.messages[msgIndex];
  }

  public removeMessage(conversationId: string, messageId: string): boolean {
    const conversation = this.conversations.get(conversationId);
    if (!conversation) {
      return false;
    }

    const msgIndex = conversation.messages.findIndex(m => m.id === messageId);
    if (msgIndex === -1) {
      return false;
    }

    conversation.messages.splice(msgIndex, 1);
    conversation.updatedAt = Date.now();
    this.saveConfig();
    return true;
  }

  public createStreamingMessage(conversationId: string, message: ChatMessage): ChatMessage | null {
    const conversation = this.conversations.get(conversationId);
    if (!conversation) {
      return null;
    }

    // 如果消息已经有 ID（从 ChatManager 传入），直接使用；否则生成新 ID
    const fullMessage: ChatMessage = {
      ...message,
      id: message.id || `msg_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      timestamp: Date.now(),
      status: 'streaming'
    };

    conversation.messages.push(fullMessage);
    conversation.updatedAt = Date.now();
    return fullMessage;
  }

  public appendStreamingContent(conversationId: string, messageId: string, content: string, thinking?: string): void {
    const conversation = this.conversations.get(conversationId);
    if (!conversation) return;

    const msg = conversation.messages.find(m => m.id === messageId);
    if (!msg) return;

    if (thinking !== undefined) {
      msg.thinking = thinking;
    }
    if (content !== undefined) {
      msg.content = content;
    }
    msg.timestamp = Date.now();
  }

  public finalizeStreamingMessage(conversationId: string, messageId: string, status: 'sent' | 'error', error?: string): ChatMessage | null {
    const conversation = this.conversations.get(conversationId);
    if (!conversation) return null;

    const msg = conversation.messages.find(m => m.id === messageId);
    if (!msg) return null;

    msg.status = status;
    msg.timestamp = Date.now();
    if (error) msg.error = error;

    conversation.updatedAt = Date.now();
    this.saveConfig();
    return msg;
  }

  public deleteMessage(conversationId: string, messageId: string): boolean {
    const conversation = this.conversations.get(conversationId);
    if (!conversation) {
      return false;
    }

    const msgIndex = conversation.messages.findIndex(m => m.id === messageId);
    if (msgIndex === -1) {
      return false;
    }

    conversation.messages.splice(msgIndex, 1);
    conversation.updatedAt = Date.now();
    this.saveConfig();
    return true;
  }

  public deleteConversation(id: string): boolean {
    const deleted = this.conversations.delete(id);
    if (deleted) {
      this.saveConfig();
    }
    return deleted;
  }

  public archiveConversation(id: string): Conversation | null {
    return this.updateConversation(id, { status: 'archived' });
  }

  public pinConversation(id: string, pinned: boolean): Conversation | null {
    return this.updateConversation(id, { pinned });
  }

  private generateTitle(content: string): string {
    const firstLine = content.split('\n')[0].trim();
    if (firstLine.length <= 30) {
      return firstLine;
    }
    return firstLine.substring(0, 27) + '...';
  }

  public getSettings(): ChatSettings {
    return { ...this.settings };
  }

  /** 【本地备份】聊天设置快照。故意不含 conversations —— 备份的是配置，不是会话历史。 */
  public exportSnapshot(): {
    schemaVersion: number
    settings: ChatSettings
    lastProviderId: string | null
    lastModelId: string | null
  } {
    return {
      schemaVersion: CHAT_SCHEMA_VERSION,
      settings: this.getSettings(),
      lastProviderId: this.lastProviderId,
      lastModelId: this.lastModelId,
    };
  }

  /** 纯校验，不修改当前聊天设置或会话。 */
  public normalizeSnapshot(data: unknown): {
    settings: ChatSettings
    lastProviderId: string | null
    lastModelId: string | null
  } {
    assertPlainRecord(data, '备份聊天设置')
    if (!data.settings || typeof data.settings !== 'object' || Array.isArray(data.settings)) {
      throw new Error('备份聊天设置格式错误：settings 必须是对象')
    }
    const rawSettings = data.settings as Record<string, unknown>
    const nullableId = (value: unknown): string | null =>
      typeof value === 'string' && value ? value : null
    return {
      settings: mergeWithDefaults(DEFAULT_CHAT_SETTINGS, rawSettings, '备份聊天设置'),
      lastProviderId: nullableId(data.lastProviderId),
      lastModelId: nullableId(data.lastModelId),
    }
  }

  /** 【本地备份】恢复聊天设置，保留当前会话历史不动 */
  public importSnapshot(data: unknown): void {
    const normalized = this.normalizeSnapshot(data)
    const previousSettings = this.settings
    const previousProvider = this.lastProviderId
    const previousModel = this.lastModelId
    try {
      this.settings = normalized.settings
      this.lastProviderId = normalized.lastProviderId
      this.lastModelId = normalized.lastModelId
      this.saveConfig()
    } catch (error) {
      this.settings = previousSettings
      this.lastProviderId = previousProvider
      this.lastModelId = previousModel
      throw error
    }
  }

  public getPersistenceHealth(): PersistenceHealth | null {
    return this.health ? { ...this.health } : null
  }

  public updateSettings(updates: Partial<ChatSettings>): ChatSettings {
    this.settings = { ...this.settings, ...updates };
    this.saveConfig();
    return this.settings;
  }

  public setLastProvider(providerId: string): void {
    this.lastProviderId = providerId;
    this.saveConfig();
  }

  public getLastProvider(): string | null {
    return this.lastProviderId;
  }

  public setLastModel(modelId: string): void {
    this.lastModelId = modelId;
    this.saveConfig();
  }

  public getLastModel(): string | null {
    return this.lastModelId;
  }

  public destroy(): void {
    ChatConfig.instance = null as any;
  }
}
