/**
 * New World - 配置存储管理器
 *
 * 职责：
 * 1. 管理应用配置（JSON文件存储）
 * 2. 配置的读取、写入、持久化
 */

import { getHost } from '../platform/runtime'
import { join } from 'path';
import { existsSync, mkdirSync } from 'fs';
import { LogManager } from './LogManager';
import {
  assertPlainRecord,
  mergeWithDefaults,
  preserveJsonFile,
  readVersionedJson,
  sanitizeJsonValue,
  writeVersionedJson,
  type PersistenceHealth,
} from './persistedJson';

export const CONFIG_SCHEMA_VERSION = 2
const BLOCKED_CONFIG_KEYS = new Set(['__proto__', 'prototype', 'constructor'])

/** inc-353: 配置变更记录 —— key 为变更的配置键; '*' 表整体替换(reset/importAll)。
 *  (VS Code IConfigurationChangeEvent.affectsConfiguration 等价: 键级过滤基座)。 */
export interface ConfigChangeRecord {
  key: string
}

export class ConfigStore {
  // 单例实例
  private static instance: ConfigStore;

  // 日志管理器
  private log = LogManager.getInstance();

  // 配置文件路径
  private configPath: string;

  // 内存中的配置数据
  private config: Record<string, any> = {};

  private writeBlocked = false

  private health: PersistenceHealth | null = null

  // inc-353: 配置变更监听基座(VS Code onDidChangeConfiguration 等价) ——
  // set/delete/reset/importAll 变更成功后触发; 单监听器异常 catch 后单独记日志。
  private changeListeners = new Set<(change: ConfigChangeRecord) => void>()

  // 私有构造函数（单例模式）
  private constructor() {
    // 配置文件路径：用户数据目录下的config.json
    const userDataPath = getHost().getPath('userData');
    this.configPath = join(userDataPath, 'config.json');

    this.loadConfig();
  }

  /**
   * 获取单例实例
   */
  public static getInstance(): ConfigStore {
    if (!ConfigStore.instance) {
      ConfigStore.instance = new ConfigStore();
    }
    return ConfigStore.instance;
  }

  /**
   * 加载配置文件
   */
  private loadConfig(): void {
    const dir = getHost().getPath('userData');
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }

    const result = readVersionedJson(this.configPath, CONFIG_SCHEMA_VERSION)
    if (result.kind === 'missing') {
      this.config = this.getDefaultConfig()
      try {
        this.saveConfig()
      } catch (error) {
        this.recordWriteError(error)
      }
      this.log.info('使用默认配置', { path: this.configPath })
      return
    }

    if (result.kind === 'future-schema') {
      this.config = this.getDefaultConfig()
      this.writeBlocked = true
      this.health = {
        status: 'protected',
        filePath: this.configPath,
        schemaVersion: CONFIG_SCHEMA_VERSION,
        sourceSchemaVersion: result.sourceSchemaVersion,
        preservedPath: result.preservedPath,
        error: result.error,
        detectedAt: Date.now(),
      }
      this.log.error('配置来自更高版本，本次只读保护，拒绝覆盖', this.health)
      return
    }

    if (result.kind === 'corrupt') {
      this.config = this.getDefaultConfig()
      try {
        this.saveConfig()
      } catch (error) {
        this.recordWriteError(error)
      }
      this.health = {
        status: 'recovered',
        filePath: this.configPath,
        schemaVersion: CONFIG_SCHEMA_VERSION,
        preservedPath: result.preservedPath,
        error: result.error,
        detectedAt: Date.now(),
      }
      this.log.error('配置损坏，已保留原文件并恢复默认配置', this.health)
      return
    }

    let migrationSnapshot: string | undefined
    try {
      if (result.kind === 'legacy') {
        try {
          migrationSnapshot = preserveJsonFile(this.configPath, 'pre-migration', 1, false)
        } catch (error) {
          this.log.warn('配置迁移前快照失败，继续使用原子写迁移', error)
        }
      }

      assertPlainRecord(result.value, '配置')
      this.config = mergeWithDefaults(this.getDefaultConfig(), result.value, '配置')
      this.config.schemaVersion = CONFIG_SCHEMA_VERSION
      this.config.version = getHost().getVersion()

      if (result.kind === 'legacy') {
        this.saveConfig()
      }

      this.health = {
        status: result.kind === 'legacy' ? 'migrated' : 'healthy',
        filePath: this.configPath,
        schemaVersion: CONFIG_SCHEMA_VERSION,
        sourceSchemaVersion: result.kind === 'legacy' ? 1 : result.sourceSchemaVersion,
        preservedPath: migrationSnapshot,
        detectedAt: Date.now(),
      }
      this.log.info(result.kind === 'legacy' ? '配置已完成 schema 迁移' : '配置加载成功', {
        path: this.configPath,
        schemaVersion: CONFIG_SCHEMA_VERSION,
      });
    } catch (error) {
      let preservedPath = result.preservedPath
      try {
        preservedPath = preserveJsonFile(this.configPath, 'corrupt')
      } catch {
        // Keep the original file if isolation is not possible.
      }
      this.config = this.getDefaultConfig()
      this.health = {
        status: 'recovered',
        filePath: this.configPath,
        schemaVersion: CONFIG_SCHEMA_VERSION,
        preservedPath,
        error: error instanceof Error ? error.message : String(error),
        detectedAt: Date.now(),
      }
      this.log.error('配置结构无效，已隔离并恢复默认配置', this.health);
      try {
        this.saveConfig()
      } catch (saveError) {
        this.recordWriteError(saveError)
      }
    }
  }

  /**
   * 保存配置文件
   */
  private saveConfig(): void {
    if (this.writeBlocked) {
      throw new Error('配置由更高版本写入，当前版本不会覆盖该文件')
    }
    try {
      this.config = writeVersionedJson(
        this.configPath,
        CONFIG_SCHEMA_VERSION,
        mergeWithDefaults(this.getDefaultConfig(), this.config, '配置'),
      )
      this.config.version = getHost().getVersion()
      this.log.debug('配置已保存', { path: this.configPath });
    } catch (error) {
      this.health = {
        status: 'write-error',
        filePath: this.configPath,
        schemaVersion: CONFIG_SCHEMA_VERSION,
        error: error instanceof Error ? error.message : String(error),
        detectedAt: Date.now(),
      }
      this.log.error('配置保存失败', error);
      throw error
    }
  }

  private recordWriteError(error: unknown): void {
    this.health = {
      status: 'write-error',
      filePath: this.configPath,
      schemaVersion: CONFIG_SCHEMA_VERSION,
      error: error instanceof Error ? error.message : String(error),
      detectedAt: Date.now(),
    }
  }

  /**
   * 获取默认配置
   */
  private getDefaultConfig(): Record<string, any> {
    return {
      schemaVersion: CONFIG_SCHEMA_VERSION,

      // 应用设置
      app: {
        theme: 'dark',
        language: 'zh-CN',
        startMinimized: false,
        // autoLaunch 仍为预留键无消费方——开机自启以 OS 登录项为真源(inc-169),不落 ConfigStore 避免双真源
        autoLaunch: false,
        // inc-169: 设置页「显示思维链」开关(ThinkingBlock 渲染门)
        showThinking: true
      },

      // 窗口设置
      window: {
        width: 1280,
        height: 800,
        x: undefined,
        y: undefined,
        isMaximized: false
      },

      // 网络抓取(inc-158):web_fetch SSRF 显式放行开关;默认 false = 拒绝回环/内网/链路本地等非公网地址
      network: {
        webFetchAllowPrivateNetwork: false
      },

      // 网关设置（预留）
      gateway: {
        port: 18789,
        autoStart: true,
        logLevel: 'info'
      },

      // 模型配置（预留）
      models: [],

      // 权限配置（预留）
      permissions: {
        enabled: true,
        template: 'safe'
      },

      // 首次运行标记
      firstRun: true,

      // 版本信息
      version: getHost().getVersion()
    };
  }

  /**
   * 获取配置项
   */
  public get(key: string): any {
    const keys = this.parseConfigKey(key);
    let value = this.config;

    for (const k of keys) {
      if (value && typeof value === 'object' && k in value) {
        value = value[k];
      } else {
        return undefined;
      }
    }

    return value;
  }

  /**
   * 设置配置项
   */
  public set(key: string, value: any): void {
    const keys = this.parseConfigKey(key);
    let target = this.config;

    for (let i = 0; i < keys.length - 1; i++) {
      const k = keys[i];
      if (!(k in target) || typeof target[k] !== 'object') {
        target[k] = {};
      }
      target = target[k];
    }

    target[keys[keys.length - 1]] = sanitizeJsonValue(value, `配置项 ${key}`);
    this.saveConfig();
    this.emitChange(key);
  }

  /**
   * inc-353: 配置变更监听基座 —— set/delete/reset/importAll 变更成功并持久化后
   * 触发; 返回退订函数。单监听器异常 catch 后单独记日志, 不阻塞其他监听器与
   * 配置写入本身。
   */
  public onDidChange(listener: (change: ConfigChangeRecord) => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  private emitChange(key: string): void {
    if (this.changeListeners.size === 0) return;
    const change: ConfigChangeRecord = { key };
    for (const listener of [...this.changeListeners]) {
      try {
        listener(change);
      } catch (error) {
        this.log.warn('配置变更监听器异常', error);
      }
    }
  }

  /** 删除配置项。用于敏感数据迁出后清除旧明文。 */
  public delete(key: string): void {
    const keys = this.parseConfigKey(key);
    let target = this.config;

    for (let i = 0; i < keys.length - 1; i++) {
      const k = keys[i];
      if (!target || typeof target[k] !== 'object') return;
      target = target[k];
    }

    const last = keys[keys.length - 1];
    if (!Object.prototype.hasOwnProperty.call(target, last)) return;
    delete target[last];
    this.saveConfig();
    this.emitChange(key);
  }

  private parseConfigKey(key: string): string[] {
    if (typeof key !== 'string') throw new Error('配置键非法')
    const keys = key.split('.')
    if (
      keys.length === 0 ||
      keys.some(segment => !segment || BLOCKED_CONFIG_KEYS.has(segment))
    ) {
      throw new Error('配置键非法')
    }
    return keys
  }

  /**
   * 获取所有配置
   */
  public getAll(): Record<string, any> {
    return sanitizeJsonValue(this.config, '配置');
  }

  /**
   * 【本地备份】从备份数据整体恢复配置。
   * 与 reset() 的区别：reset 丢掉用户设置；这里是把备份里的设置写回来。
   * 未知键保留（允许新版本向前兼容），缺失键用默认值补齐。
   */
  public importAll(data: Record<string, any>): void {
    const normalized = this.normalizeSnapshot(data)
    this.config = normalized
    this.saveConfig();
    this.emitChange('*');
    this.log.info('配置已从本地备份恢复');
  }

  /** 纯校验，不修改内存或磁盘；供备份恢复先完成全量预检。 */
  public normalizeSnapshot(data: unknown): Record<string, unknown> {
    assertPlainRecord(data, '备份配置')
    return mergeWithDefaults(this.getDefaultConfig(), data, '备份配置')
  }

  public getPersistenceHealth(): PersistenceHealth | null {
    return this.health ? { ...this.health } : null
  }

  /**
   * 重置配置
   */
  public reset(): void {
    this.config = this.getDefaultConfig();
    this.saveConfig();
    this.emitChange('*');
    this.log.info('配置已重置');
  }

  /**
   * 销毁实例
   */
  public destroy(): void {
    ConfigStore.instance = null as any;
  }
}
