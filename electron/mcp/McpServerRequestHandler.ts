import * as fs from 'node:fs'
import * as path from 'node:path'
import { pathToFileURL } from 'node:url'
import { LogManager } from '../core/LogManager'
import type {
  JsonRpcErrorResponse,
  JsonRpcRequest,
  JsonRpcSuccessResponse,
  McpClientRoot,
  McpClientCapabilitiesConfig,
  McpElicitationPrimitive,
  McpElicitationPropertySchema,
  McpElicitationRequestedSchema,
  McpElicitationResponse,
} from './types'
import type {
  LlmImage,
  LlmMessage,
  LlmRequest,
  LlmResponse,
} from '../llm/types'

const log = LogManager.getInstance()

const DEFAULT_SAMPLING_REQUESTS_PER_MINUTE = 10
const DEFAULT_SAMPLING_CONCURRENT = 1
const DEFAULT_SAMPLING_MAX_TOKENS = 1024
const HARD_SAMPLING_MAX_TOKENS = 4096
const MAX_SAMPLING_MESSAGES = 50
const MAX_SAMPLING_CONTENT_PARTS = 64
const MAX_SAMPLING_TEXT_CHARS = 256_000
const MAX_SAMPLING_IMAGES = 4
const MAX_SAMPLING_IMAGE_CHARS = 8 * 1024 * 1024
const MAX_SAMPLING_RESPONSE_CHARS = 1_000_000
const DEFAULT_ELICITATION_REQUESTS_PER_MINUTE = 3
const DEFAULT_ELICITATION_CONCURRENT = 1
const DEFAULT_ELICITATION_TIMEOUT_MS = 120_000
const MAX_ELICITATION_TIMEOUT_MS = 300_000
const DEFAULT_ELICITATION_MAX_FIELDS = 16
const HARD_ELICITATION_MAX_FIELDS = 32
const MAX_ELICITATION_MESSAGE_CHARS = 2_000
const MAX_ELICITATION_VALUE_CHARS = 4_096
const MAX_ELICITATION_TOTAL_CHARS = 32_768

export interface McpServerRequestAuditEvent {
  server: string
  method: string
  outcome: 'allowed' | 'denied' | 'error'
  detail?: string
}

export interface McpServerRequestHandlerOptions {
  serverName: string
  capabilities?: McpClientCapabilitiesConfig
  roots?: string[]
  /** 注入模型调用，测试无需启动真实 provider。 */
  sample?: (request: LlmRequest) => Promise<LlmResponse>
  /** 注入安全 UI；生产环境通过主进程 broker 等待用户选择。 */
  elicit?: (request: {
    server: string
    message: string
    requestedSchema: McpElicitationRequestedSchema
  }) => Promise<McpElicitationResponse>
  /** 审计写失败不会让 roots 读取失败，但 sampling 必须失败关闭。 */
  audit?: (event: McpServerRequestAuditEvent) => void
}

interface NormalizedSamplingPolicy {
  enabled: boolean
  maxRequestsPerMinute: number
  maxConcurrent: number
  maxTokens: number
}

interface SamplingInput {
  messages: LlmMessage[]
  maxTokens: number
  temperature?: number
  stopSequences?: string[]
}

interface NormalizedElicitationPolicy {
  enabled: boolean
  maxRequestsPerMinute: number
  maxConcurrent: number
  timeoutMs: number
  maxFields: number
}

class McpRequestError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message)
  }
}

function clampInteger(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.floor(value)))
}

function plainRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function isPrimitive(value: unknown): value is McpElicitationPrimitive {
  return typeof value === 'string'
    || (typeof value === 'number' && Number.isFinite(value))
    || typeof value === 'boolean'
}

function primitiveMatchesType(
  value: McpElicitationPrimitive,
  type: McpElicitationPropertySchema['type'],
): boolean {
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value)
  return typeof value === type
}

function sanitizeSchemaText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  return value.trim().slice(0, maxLength)
}

function normalizeElicitationSchema(
  value: unknown,
  maxFields: number,
): McpElicitationRequestedSchema {
  const schema = plainRecord(value)
  if (!schema || schema.type !== 'object') {
    throw new McpRequestError(-32602, 'elicitation schema must be an object')
  }
  const rawProperties = plainRecord(schema.properties)
  if (!rawProperties) {
    throw new McpRequestError(-32602, 'elicitation schema properties are required')
  }
  const entries = Object.entries(rawProperties)
  if (entries.length === 0) {
    throw new McpRequestError(-32602, 'elicitation schema must contain at least one field')
  }
  if (entries.length > maxFields) {
    throw new McpRequestError(-32602, 'too many elicitation fields')
  }

  const properties: Record<string, McpElicitationPropertySchema> = {}
  for (const [key, rawProperty] of entries) {
    if (
      key.length === 0
      || key.length > 64
      || Array.from(key).some(character => character.charCodeAt(0) < 32)
      || key === '__proto__'
      || key === 'prototype'
      || key === 'constructor'
    ) {
      throw new McpRequestError(-32602, 'elicitation field name is invalid')
    }
    const property = plainRecord(rawProperty)
    if (!property) {
      throw new McpRequestError(-32602, `elicitation field ${key} is invalid`)
    }
    if (
      property.type !== 'string'
      && property.type !== 'number'
      && property.type !== 'integer'
      && property.type !== 'boolean'
    ) {
      throw new McpRequestError(-32602, `unsupported elicitation field type: ${String(property.type)}`)
    }

    const title = sanitizeSchemaText(property.title, 120)
    const description = sanitizeSchemaText(property.description, 500)
    const normalized: McpElicitationPropertySchema = {
      type: property.type,
      ...(title ? { title } : {}),
      ...(description ? { description } : {}),
    }

    if (Array.isArray(property.enum)) {
      if (property.enum.length === 0 || property.enum.length > 32) {
        throw new McpRequestError(-32602, `elicitation field ${key} enum is invalid`)
      }
      const seen = new Set<string>()
      const values: McpElicitationPrimitive[] = []
      for (const enumValue of property.enum) {
        if (!isPrimitive(enumValue) || !primitiveMatchesType(enumValue, normalized.type)) {
          throw new McpRequestError(-32602, `elicitation field ${key} enum value is invalid`)
        }
        const identity = `${typeof enumValue}:${String(enumValue)}`
        if (seen.has(identity)) {
          throw new McpRequestError(-32602, `elicitation field ${key} enum contains duplicates`)
        }
        seen.add(identity)
        values.push(enumValue)
      }
      normalized.enum = values
    }

    if (property.default !== undefined) {
      if (
        !isPrimitive(property.default)
        || !primitiveMatchesType(property.default, normalized.type)
      ) {
        throw new McpRequestError(-32602, `elicitation field ${key} default is invalid`)
      }
      normalized.default = property.default
    }

    if (normalized.type === 'string') {
      const minLength = Number.isInteger(property.minLength)
        ? Math.max(0, Math.min(MAX_ELICITATION_VALUE_CHARS, Number(property.minLength)))
        : 0
      const maxLength = Number.isInteger(property.maxLength)
        ? Math.max(0, Math.min(MAX_ELICITATION_VALUE_CHARS, Number(property.maxLength)))
        : MAX_ELICITATION_VALUE_CHARS
      if (minLength > maxLength) {
        throw new McpRequestError(-32602, `elicitation field ${key} length range is invalid`)
      }
      if (minLength > 0) normalized.minLength = minLength
      if (maxLength < MAX_ELICITATION_VALUE_CHARS) normalized.maxLength = maxLength
      if (
        typeof property.format === 'string'
        && ['email', 'uri', 'date', 'date-time', 'password'].includes(property.format)
      ) {
        normalized.format = property.format
      }
    } else if (normalized.type === 'number' || normalized.type === 'integer') {
      const minimum = typeof property.minimum === 'number' && Number.isFinite(property.minimum)
        ? property.minimum
        : undefined
      const maximum = typeof property.maximum === 'number' && Number.isFinite(property.maximum)
        ? property.maximum
        : undefined
      if (minimum !== undefined && maximum !== undefined && minimum > maximum) {
        throw new McpRequestError(-32602, `elicitation field ${key} numeric range is invalid`)
      }
      if (minimum !== undefined) normalized.minimum = minimum
      if (maximum !== undefined) normalized.maximum = maximum
    }

    if (normalized.default !== undefined) {
      try {
        validateElicitationValue(key, normalized.default, normalized)
      } catch {
        throw new McpRequestError(-32602, `elicitation field ${key} default is invalid`)
      }
    }
    properties[key] = normalized
  }

  if (
    schema.required !== undefined
    && (!Array.isArray(schema.required)
      || schema.required.some(item => typeof item !== 'string'))
  ) {
    throw new McpRequestError(-32602, 'elicitation required fields are invalid')
  }
  const required = Array.isArray(schema.required) ? schema.required as string[] : []
  if (required.length !== new Set(required).size) {
    throw new McpRequestError(-32602, 'elicitation required fields contain duplicates')
  }
  if (required.some(key => !Object.prototype.hasOwnProperty.call(properties, key))) {
    throw new McpRequestError(-32602, 'elicitation required field is not defined')
  }
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
  }
}

function validateElicitationValue(
  key: string,
  value: unknown,
  property: McpElicitationPropertySchema,
): McpElicitationPrimitive {
  if (!isPrimitive(value) || !primitiveMatchesType(value, property.type)) {
    throw new McpRequestError(-32602, `elicitation value ${key} has the wrong type`)
  }
  if (property.enum && !property.enum.some(item => Object.is(item, value))) {
    throw new McpRequestError(-32602, `elicitation value ${key} is outside enum`)
  }
  if (typeof value === 'string') {
    const length = value.length
    if (
      length > MAX_ELICITATION_VALUE_CHARS
      || (property.minLength !== undefined && length < property.minLength)
      || (property.maxLength !== undefined && length > property.maxLength)
    ) {
      throw new McpRequestError(-32602, `elicitation value ${key} length is invalid`)
    }
  }
  if (typeof value === 'number') {
    if (property.minimum !== undefined && value < property.minimum) {
      throw new McpRequestError(-32602, `elicitation value ${key} is below minimum`)
    }
    if (property.maximum !== undefined && value > property.maximum) {
      throw new McpRequestError(-32602, `elicitation value ${key} is above maximum`)
    }
  }
  return value
}

export interface McpRootsUpdate {
  changed: boolean
  previous: McpClientRoot[]
  current: McpClientRoot[]
}

function rootIdentity(resolvedPath: string): string {
  return process.platform === 'win32' ? resolvedPath.toLowerCase() : resolvedPath
}

function normalizeRoots(paths: string[] | undefined): McpClientRoot[] {
  const roots: McpClientRoot[] = []
  const seen = new Set<string>()
  for (const raw of paths ?? []) {
    if (typeof raw !== 'string' || !raw.trim()) {
      throw new McpRequestError(-32602, 'MCP roots must be non-empty directory paths')
    }
    let resolved: string
    try {
      resolved = fs.realpathSync(path.resolve(raw))
    } catch {
      throw new McpRequestError(-32602, 'MCP root is not an existing directory')
    }
    if (!fs.statSync(resolved).isDirectory()) {
      throw new McpRequestError(-32602, 'MCP root is not a directory')
    }
    const key = rootIdentity(resolved)
    if (seen.has(key)) continue
    seen.add(key)
    roots.push({
      uri: pathToFileURL(resolved).toString(),
      name: path.basename(resolved) || resolved,
    })
  }
  return roots
}

function textFromContent(content: unknown): {
  text: string
  images: LlmImage[]
  imageChars: number
} {
  const parts = Array.isArray(content) ? content : [content]
  if (parts.length > MAX_SAMPLING_CONTENT_PARTS) {
    throw new McpRequestError(-32602, 'too many sampling content parts')
  }
  const text: string[] = []
  const images: LlmImage[] = []
  let imageChars = 0
  for (const part of parts) {
    const record = plainRecord(part)
    if (!record) throw new McpRequestError(-32602, 'sampling content is invalid')
    if (record.type === 'text') {
      if (typeof record.text !== 'string') {
        throw new McpRequestError(-32602, 'sampling text content is invalid')
      }
      text.push(record.text)
      continue
    }
    if (record.type === 'image') {
      if (
        typeof record.data !== 'string'
        || typeof record.mimeType !== 'string'
        || !/^image\/[a-zA-Z0-9.+-]+$/.test(record.mimeType)
      ) {
        throw new McpRequestError(-32602, 'sampling image content is invalid')
      }
      imageChars += record.data.length
      if (imageChars > MAX_SAMPLING_IMAGE_CHARS) {
        throw new McpRequestError(-32602, 'sampling images exceed the input budget')
      }
      images.push({
        dataUrl: `data:${record.mimeType};base64,${record.data}`,
      })
      if (images.length > MAX_SAMPLING_IMAGES) {
        throw new McpRequestError(-32602, 'too many sampling images')
      }
      continue
    }
    throw new McpRequestError(-32602, `unsupported sampling content type: ${String(record.type)}`)
  }
  return { text: text.join('\n'), images, imageChars }
}

export class McpServerRequestHandler {
  private readonly serverName: string
  private readonly capabilities: McpClientCapabilitiesConfig
  private roots: McpClientRoot[]
  private readonly sampling: NormalizedSamplingPolicy
  private readonly elicitation: NormalizedElicitationPolicy
  private readonly sample?: (request: LlmRequest) => Promise<LlmResponse>
  private readonly elicit?: McpServerRequestHandlerOptions['elicit']
  private readonly audit?: (event: McpServerRequestAuditEvent) => void
  private samplingActive = 0
  private samplingTimestamps: number[] = []
  private elicitationActive = 0
  private elicitationTimestamps: number[] = []

  constructor(options: McpServerRequestHandlerOptions) {
    this.serverName = options.serverName
    this.capabilities = options.capabilities ?? {}
    this.roots = this.capabilities.roots?.enabled
      ? normalizeRoots(options.roots)
      : []
    const sampling = options.capabilities?.sampling
    this.sampling = {
      enabled: sampling?.enabled === true,
      maxRequestsPerMinute: clampInteger(
        sampling?.maxRequestsPerMinute,
        DEFAULT_SAMPLING_REQUESTS_PER_MINUTE,
        1,
        120,
      ),
      maxConcurrent: clampInteger(
        sampling?.maxConcurrent,
        DEFAULT_SAMPLING_CONCURRENT,
        1,
        4,
      ),
      maxTokens: clampInteger(
        sampling?.maxTokens,
        DEFAULT_SAMPLING_MAX_TOKENS,
        1,
        HARD_SAMPLING_MAX_TOKENS,
      ),
    }
    const elicitation = options.capabilities?.elicitation
    this.elicitation = {
      enabled: elicitation?.enabled === true,
      maxRequestsPerMinute: clampInteger(
        elicitation?.maxRequestsPerMinute,
        DEFAULT_ELICITATION_REQUESTS_PER_MINUTE,
        1,
        20,
      ),
      maxConcurrent: clampInteger(
        elicitation?.maxConcurrent,
        DEFAULT_ELICITATION_CONCURRENT,
        1,
        2,
      ),
      timeoutMs: clampInteger(
        elicitation?.timeoutMs,
        DEFAULT_ELICITATION_TIMEOUT_MS,
        5_000,
        MAX_ELICITATION_TIMEOUT_MS,
      ),
      maxFields: clampInteger(
        elicitation?.maxFields,
        DEFAULT_ELICITATION_MAX_FIELDS,
        1,
        HARD_ELICITATION_MAX_FIELDS,
      ),
    }
    this.sample = options.sample
    this.elicit = options.elicit
    this.audit = options.audit
  }

  getClientCapabilities(): Record<string, unknown> {
    return {
      ...(this.capabilities.roots?.enabled
        ? { roots: { listChanged: true } }
        : {}),
      ...(this.sampling.enabled ? { sampling: {} } : {}),
      ...(this.elicitation.enabled ? { elicitation: {} } : {}),
    }
  }

  updateRoots(paths: string[]): McpRootsUpdate {
    if (!this.capabilities.roots?.enabled) {
      throw new McpRequestError(-32601, 'roots is disabled for this MCP server')
    }
    const previous = this.roots
    const current = normalizeRoots(paths)
    const previousKeys = new Set(previous.map(root => root.uri))
    const changed = current.length !== previous.length
      || current.some(root => !previousKeys.has(root.uri))
    if (changed) this.roots = current
    return { changed, previous, current: this.roots }
  }

  supportsRootsListChanged(): boolean {
    return this.capabilities.roots?.enabled === true
  }

  restoreRoots(snapshot: McpClientRoot[]): void {
    this.roots = snapshot.map(root => ({ ...root }))
  }

  async handle(request: JsonRpcRequest): Promise<JsonRpcSuccessResponse | JsonRpcErrorResponse> {
    try {
      switch (request.method) {
        case 'roots/list':
          if (!this.capabilities.roots?.enabled) {
            throw new McpRequestError(-32601, 'roots is disabled for this MCP server')
          }
          return this.success(request.id, { roots: this.roots })
        case 'sampling/createMessage':
          return this.success(request.id, await this.createMessage(request.params))
        case 'elicitation/create':
          return this.success(request.id, await this.createElicitation(request.params))
        default:
          this.recordAudit(request.method, 'denied', 'method not declared by client')
          return this.error(request.id, -32601, `method not supported by client: ${request.method}`)
      }
    } catch (error) {
      const err = error instanceof McpRequestError
        ? error
        : new McpRequestError(-32603, error instanceof Error ? error.message : String(error))
      this.recordAudit(request.method, 'error', err.message)
      return this.error(request.id, err.code, err.message)
    }
  }

  private async createElicitation(params: unknown): Promise<McpElicitationResponse> {
    if (!this.elicitation.enabled) {
      throw new McpRequestError(-32601, 'elicitation is disabled for this MCP server')
    }
    if (!this.elicit) {
      throw new McpRequestError(-32000, 'elicitation UI is unavailable')
    }
    const record = plainRecord(params)
    const message = typeof record?.message === 'string' ? record.message.trim() : ''
    if (!message || message.length > MAX_ELICITATION_MESSAGE_CHARS) {
      throw new McpRequestError(-32602, 'elicitation message is required')
    }
    const requestedSchema = normalizeElicitationSchema(
      record?.requestedSchema,
      this.elicitation.maxFields,
    )
    this.consumeElicitationBudget()
    this.elicitationActive++
    try {
      const response = await this.elicitWithTimeout({
        server: this.serverName,
        message,
        requestedSchema,
      })
      if (
        response.action !== 'accept'
        && response.action !== 'decline'
        && response.action !== 'cancel'
      ) {
        throw new McpRequestError(-32000, 'elicitation UI returned an invalid action')
      }
      let content: Record<string, McpElicitationPrimitive> | undefined
      if (response.action === 'accept') {
        const rawContent = plainRecord(response.content)
        if (!rawContent) {
          throw new McpRequestError(-32000, 'elicitation content is required')
        }
        if (Object.keys(rawContent).length > this.elicitation.maxFields) {
          throw new McpRequestError(-32000, 'elicitation content has too many fields')
        }
        const normalizedContent: Record<string, McpElicitationPrimitive> = {}
        let totalChars = 0
        for (const [key, rawValue] of Object.entries(rawContent)) {
          const property = requestedSchema.properties[key]
          if (!property) {
            throw new McpRequestError(-32000, `elicitation content contains unknown field: ${key}`)
          }
          const value = validateElicitationValue(key, rawValue, property)
          if (typeof value === 'string') totalChars += value.length
          if (totalChars > MAX_ELICITATION_TOTAL_CHARS) {
            throw new McpRequestError(-32000, 'elicitation content exceeds the total text budget')
          }
          normalizedContent[key] = value
        }
        for (const key of requestedSchema.required ?? []) {
          if (!Object.prototype.hasOwnProperty.call(normalizedContent, key)) {
            throw new McpRequestError(-32000, `elicitation content is missing required field: ${key}`)
          }
        }
        content = normalizedContent
      }
      const action = response.action
      this.recordAudit(
        'elicitation/create',
        action === 'accept' ? 'allowed' : 'denied',
        `action=${action} fields=${Object.keys(requestedSchema.properties).length}`,
        true,
      )
      return {
        action,
        ...(content ? { content } : {}),
      }
    } finally {
      this.elicitationActive--
    }
  }

  private async elicitWithTimeout(request: {
    server: string
    message: string
    requestedSchema: McpElicitationRequestedSchema
  }): Promise<McpElicitationResponse> {
    let timer: NodeJS.Timeout | undefined
    try {
      return await Promise.race([
        this.elicit!(request),
        new Promise<McpElicitationResponse>((resolve) => {
          timer = setTimeout(
            () => resolve({ action: 'cancel' }),
            this.elicitation.timeoutMs,
          )
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  private async createMessage(params: unknown): Promise<Record<string, unknown>> {
    if (!this.sampling.enabled) {
      throw new McpRequestError(-32601, 'sampling is disabled for this MCP server')
    }
    if (!this.sample) {
      throw new McpRequestError(-32000, 'sampling model is unavailable')
    }
    this.consumeSamplingBudget()
    this.samplingActive++
    try {
      const input = this.normalizeSamplingInput(params)
      this.recordAudit(
        'sampling/createMessage',
        'allowed',
        `maxTokens=${input.maxTokens}`,
        true,
      )
      const response = await this.sample({
        model: '',
        messages: input.messages,
        maxTokens: input.maxTokens,
        ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
        ...(input.stopSequences ? { stop: input.stopSequences } : {}),
      })
      if (!response.ok) {
        throw new McpRequestError(-32000, response.error || 'sampling model failed')
      }
      if (response.content.length > MAX_SAMPLING_RESPONSE_CHARS) {
        throw new McpRequestError(-32000, 'sampling response exceeds the output budget')
      }
      return {
        role: 'assistant',
        content: { type: 'text', text: response.content },
        model: response.model,
        ...(response.finishReason ? { stopReason: response.finishReason } : {}),
      }
    } finally {
      this.samplingActive--
    }
  }

  private normalizeSamplingInput(params: unknown): SamplingInput {
    const record = plainRecord(params)
    if (!record || !Array.isArray(record.messages) || record.messages.length === 0) {
      throw new McpRequestError(-32602, 'sampling messages are required')
    }
    if (record.messages.length > MAX_SAMPLING_MESSAGES) {
      throw new McpRequestError(-32602, 'too many sampling messages')
    }

    const messages: LlmMessage[] = []
    let totalText = typeof record.systemPrompt === 'string' ? record.systemPrompt.length : 0
    let totalImageChars = 0
    if (typeof record.systemPrompt === 'string' && record.systemPrompt) {
      messages.push({ role: 'system', content: record.systemPrompt })
    }

    for (const rawMessage of record.messages) {
      const message = plainRecord(rawMessage)
      if (!message || (message.role !== 'user' && message.role !== 'assistant')) {
        throw new McpRequestError(-32602, 'sampling message role is invalid')
      }
      const content = textFromContent(message.content)
      totalText += content.text.length
      totalImageChars += content.imageChars
      if (totalText > MAX_SAMPLING_TEXT_CHARS) {
        throw new McpRequestError(-32602, 'sampling text exceeds the input budget')
      }
      if (totalImageChars > MAX_SAMPLING_IMAGE_CHARS) {
        throw new McpRequestError(-32602, 'sampling images exceed the input budget')
      }
      messages.push({
        role: message.role,
        content: content.text,
        ...(content.images.length > 0 ? { images: content.images } : {}),
      })
    }

    const requestedMaxTokens = typeof record.maxTokens === 'number'
      ? record.maxTokens
      : this.sampling.maxTokens
    const maxTokens = clampInteger(
      requestedMaxTokens,
      this.sampling.maxTokens,
      1,
      this.sampling.maxTokens,
    )
    const temperature = typeof record.temperature === 'number' && Number.isFinite(record.temperature)
      ? Math.min(2, Math.max(0, record.temperature))
      : undefined
    const stopSequences = Array.isArray(record.stopSequences)
      ? record.stopSequences
          .filter((value): value is string => typeof value === 'string' && value.length > 0)
          .slice(0, 8)
          .map(value => value.slice(0, 256))
      : []

    return {
      messages,
      maxTokens,
      temperature,
      ...(stopSequences.length > 0 ? { stopSequences } : {}),
    }
  }

  private consumeSamplingBudget(): void {
    const now = Date.now()
    const cutoff = now - 60_000
    this.samplingTimestamps = this.samplingTimestamps.filter(ts => ts > cutoff)
    if (this.samplingActive >= this.sampling.maxConcurrent) {
      throw new McpRequestError(-32000, 'sampling concurrency limit reached')
    }
    if (this.samplingTimestamps.length >= this.sampling.maxRequestsPerMinute) {
      throw new McpRequestError(-32000, 'sampling rate limit reached')
    }
    this.samplingTimestamps.push(now)
  }

  private consumeElicitationBudget(): void {
    const now = Date.now()
    const cutoff = now - 60_000
    this.elicitationTimestamps = this.elicitationTimestamps.filter(ts => ts > cutoff)
    if (this.elicitationActive >= this.elicitation.maxConcurrent) {
      throw new McpRequestError(-32000, 'elicitation concurrency limit reached')
    }
    if (this.elicitationTimestamps.length >= this.elicitation.maxRequestsPerMinute) {
      throw new McpRequestError(-32000, 'elicitation rate limit reached')
    }
    this.elicitationTimestamps.push(now)
  }

  private success(id: string | number, result: unknown): JsonRpcSuccessResponse {
    return { jsonrpc: '2.0', id, result }
  }

  private error(id: string | number, code: number, message: string): JsonRpcErrorResponse {
    return { jsonrpc: '2.0', id, error: { code, message } }
  }

  private recordAudit(
    method: string,
    outcome: McpServerRequestAuditEvent['outcome'],
    detail?: string,
    failClosed = false,
  ): void {
    try {
      this.audit?.({ server: this.serverName, method, outcome, detail })
    } catch (error) {
      log.warn(`[mcp:${this.serverName}] server-request audit failed: ${String(error)}`)
      if (failClosed) {
        throw new McpRequestError(-32000, 'sampling audit is unavailable')
      }
    }
  }
}
