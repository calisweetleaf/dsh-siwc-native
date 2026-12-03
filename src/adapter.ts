/**
 * The harness-facing adapter: an `LlmAdapter` that serves model calls
 * from the public Responses API (`POST /v1/responses`) with the signed-in
 * account's SIWC plan token.
 *
 * The adapter never signs anyone in — interactive login belongs to the
 * CLI and the settings surface. It only uses stored credentials:
 * the core engine client's auth gate refreshes a near-expiry token
 * non-interactively, and a missing/revoked credential fails as an `AUTH`
 * LlmError naming the fix. Plan usage is checked from the account's granted
 * scopes before any request is sent; identity alone never enables a call.
 *
 * M6: the auth gate, catalog cache/bootstrap, resolveModel data, admission
 * classification and request-header construction live in the host-free core
 * engine client (`core/engine/client.ts`); this adapter is the host shell that
 * wires the real store/oauth/dsh-llm mechanisms into it by reference, builds the
 * wire body, and maps core data/events/errors onto the harness vocabulary.
 *
 * Stream translation: Responses SSE events are lifted into the portable
 * core translator (`core/stream/translator.ts`), which emits `SiwcEvent`s;
 * this adapter maps them to harness StreamChunks — text and reasoning
 * deltas open text/reasoning blocks, function-call argument deltas open
 * tool-call blocks, `response.completed` yields usage (input tokens
 * reported uncached, per the TokenUsage contract) and the finish chunk.
 * Provider failures — including the `subscription_sharing_*` family,
 * before or mid-stream — surface as LlmErrors carrying the plain-language
 * explanation from errors.ts.
 *
 * @module dsh-chatgpt-siwc/adapter
 */

import { attributionHeaders, CONTEXT_WINDOW_EXCEEDED_CODE, EMPTY_RESPONSE_CODE, IMAGE_OFFLOAD_REQUIRED_CODE, isContextWindowExceededError, isQuotaExceededError, LlmAdapter, LlmError, ProviderRequestId, QUOTA_EXCEEDED_CODE, ReasoningEffortId, requiredImageOffload, resolveRetryPolicy, ToolCallId } from '@deepseek-ai/dsh-llm'
import type {
  ContentBlock,
  GenerateOptions,
  ImageBlock,
  LlmModelInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  ModelModality,
  ReplayEnvelope,
  ResolvedRetryPolicy,
  RetryPolicyConfig,
  StreamChunk,
  TokenUsage,
} from '@deepseek-ai/dsh-llm'
import { tokenApiUrl } from './api-origin.ts'
import { API_BASE_URL } from 'siwc-core/constants'
import { describeSubscriptionError, isSubscriptionError, isUsageLimitError, SiwcError } from 'siwc-core/errors'
import { ensureAccessToken, fetchModels, modelCatalogEndpoint } from './oauth.ts'
import { replayKey, SERIALIZABLE_INPUT_MODALITIES, serializeRequest } from './serialize.ts'
import type { SerializeImages } from './serialize.ts'
import { assertImageRef, ImageInputError, MAX_REQUEST_IMAGE_BASE64_BYTES, MAX_REQUEST_IMAGES, prepareImageVersions, siwcImageRequestTarget } from './images.ts'
import type { SiwcImageReader, SiwcImageRef } from './images.ts'
import { SiwcClient } from 'siwc-core/core/engine/client'
import type { SiwcAdmissionFailure } from 'siwc-core/core/engine/client'
import { ResponsesTranslator } from 'siwc-core/core/stream/translator'
import type { SiwcEvent, SiwcFinalBlock, SiwcUsage } from 'siwc-core/core/stream/events'
import type { SiwcReplayRecord } from 'siwc-core/core/ir'
import { PrefixCacheTracker } from './prefix-fingerprint.ts'
import type { PrefixCacheRecord } from './prefix-fingerprint.ts'
import { parseSseEvents, SseIdleTimeoutError } from './sse.ts'
import { isSignedIn, planGranted } from './store.ts'
import type { AccountRecord, AccountsStore, CatalogModel, UsageWindowBucket, UsageWindowSnapshot } from './store.ts'

/** One user-declared metadata correction for a model id (design §2.4). */
export interface ModelOverride {
  /** Context window declared when the catalog does not disclose one. */
  contextWindow?: number
  /** Efforts offered when the catalog does not disclose any. */
  efforts?: string[]
}

export interface SiwcAdapterOptions {
  /** Account store holding SIWC registrations; a provider keeps it live with config. */
  store: AccountsStore | (() => AccountsStore)
  /** Public API base; a provider keeps it live. Defaults to the documented production base. */
  apiBaseUrl?: string | (() => string | undefined)
  /** Reasoning effort materialized when a call names none; a provider keeps it live. */
  reasoningEffort?: string | (() => string | undefined)
  /** Per-model metadata corrections; fills catalog silences, never contradicts a disclosed fact. */
  modelOverrides?: Record<string, ModelOverride> | (() => Record<string, ModelOverride> | undefined)
  /** Service tier preference (`'default'` omits `service_tier`; `'priority'` gates on model support). */
  serviceTier?: 'default' | 'priority' | (() => 'default' | 'priority' | undefined)
  /** Global context budget cap in tokens (clamped to catalog `contextWindow`). */
  contextBudget?: number | (() => number | undefined)
  /** Whether read-time model listing includes `visibility: 'hide'` entries. */
  includeHiddenModels?: boolean | (() => boolean | undefined)
  /** Maximum silence between stream bytes. Defaults to two minutes. */
  streamIdleTimeoutMs?: number | (() => number | undefined)
  /** Test/embedding seam: override fetch. */
  fetchFn?: typeof fetch
  /** Diagnostic sink: per-request prefix fingerprint + cached_tokens; never alters the wire body or stream. */
  prefixLog?: (record: PrefixCacheRecord) => void
  /** Provider-owned request-retry policy; the host (dsh-llm-retry) executes it. Omission selects the normal defaults. */
  retryPolicy?: RetryPolicyConfig
  /**
   * The host attachment service (`ctx.attachments`), resolved per call. Image
   * bytes are read from it only for a model whose catalog discloses image
   * input; absent, such a request fails with a clear UNSUPPORTED_CONTENT.
   */
  attachments?: () => SiwcImageReader | undefined
}

/** Surface (non-nested) image occurrences of user messages, in request order. */
function surfaceUserImages(messages: GenerateOptions['messages']): ImageBlock[] {
  const images: ImageBlock[] = []
  for (const message of messages) {
    if (message.role !== 'user') continue
    for (const block of message.content) if (block.type === 'image') images.push(block)
  }
  return images
}

/** Any image anywhere in the request, nested tool results included. */
function requestHasImage(messages: GenerateOptions['messages']): boolean {
  const walk = (blocks: readonly unknown[]): boolean => blocks.some(raw => {
    const block = raw as { type?: unknown; content?: unknown }
    return block.type === 'image' || (block.type === 'tool-result' && Array.isArray(block.content) && walk(block.content))
  })
  return messages.some(message => walk(message.content as readonly unknown[]))
}

/** Display name of the one provider route this adapter serves. */
export const PROVIDER_DISPLAY_NAME = 'ChatGPT (Sign in with ChatGPT)'

// Wire payload + block-state types moved to core/stream/translator.ts (M5).

/** Map this plugin's own SiwcError codes onto the harness failure taxonomy.
 * Unmapped codes become UNKNOWN; the original SiwcError (with its code) is
 * preserved as the cause. */
function siwcFailureCode(code: string): 'ABORTED' | 'AUTH' | 'INVALID_CONFIG' | 'INVALID_CATALOG' | 'INVALID_CREDENTIAL' | 'MISSING_CREDENTIAL' | 'SERVER' | 'TIMEOUT' | 'TRANSPORT' | 'UNKNOWN' {
  switch (code) {
    case 'ABORTED': return 'ABORTED'
    case 'INVALID_CONFIG': return 'INVALID_CONFIG'
    case 'NETWORK_TIMEOUT': return 'TIMEOUT'
    case 'INVALID_MODEL_CATALOG': return 'INVALID_CATALOG'
    case 'INVALID_ID_TOKEN':
    case 'IDENTITY_MISMATCH':
    case 'CLIENT_ID_MISMATCH': return 'INVALID_CREDENTIAL'
    case 'JWKS_FETCH_FAILED': return 'TRANSPORT'
    case 'TOKEN_EXCHANGE_FAILED': return 'AUTH'
    case 'REFRESH_NOT_READY': return 'SERVER'
    case 'UNKNOWN_ACCOUNT': return 'MISSING_CREDENTIAL'
    default: return 'UNKNOWN'
  }
}

/** Classify a provider wire code / HTTP status into the harness taxonomy so
 * the host retry policy can route on it. 5xx/408 map to retryable SERVER; other
 * unclassified statuses keep the canonical `HTTP_<status>` form; the wire code
 * stays in the message fallback. */
function providerFailureCode(code: string | undefined, status?: number): 'RATE_LIMIT' | 'SERVER' | 'MALFORMED_RESPONSE' | 'UNKNOWN' | `HTTP_${number}` {
  if (code === 'rate_limit_exceeded') return 'RATE_LIMIT'
  if (code === 'server_error') return 'SERVER'
  if (code === 'MALFORMED_TOOL_CALL') return 'MALFORMED_RESPONSE'
  if (status !== undefined) return status >= 500 || status === 408 ? 'SERVER' : `HTTP_${status}`
  return 'UNKNOWN'
}

/** Whether a raw failure is a transport/network fault the host should retry (F1). */
function isTransportError(err: unknown): boolean {
  if (err instanceof TypeError) return true
  const codes = [(err as { code?: unknown })?.code, (err as { cause?: { code?: unknown } })?.cause?.code]
  return codes.some(c => typeof c === 'string' && (/^UND_ERR_/u.test(c) || ['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN'].includes(c)))
}

/** Combine the caller's signal with an internal deadline, losing neither. */
function composeSignal(caller: AbortSignal | undefined, internal: AbortSignal): AbortSignal {
  return caller === undefined ? internal : AbortSignal.any([caller, internal])
}

/**
 * A fetch that failed before any HTTP header arrived. Whether the POST reached
 * the provider is unknown, so it is never retried: a second send could spend
 * plan usage twice. The only distinction the caller needs is whether the wait
 * expired or the connection itself failed.
 */
function preHeaderFailure(err: unknown, timedOut: boolean, timeoutMs: number): LlmError {
  return timedOut
    ? new LlmError(`timed out after ${timeoutMs} ms waiting for the Responses HTTP headers`, 'TIMEOUT', { cause: err })
    : new LlmError('could not connect to the Responses API before receiving HTTP headers', 'TRANSPORT', { cause: err })
}

/** Map any failure onto the harness error vocabulary. */
function toLlmError(err: unknown): LlmError {
  if (err instanceof LlmError) return err
  if (err instanceof SseIdleTimeoutError) {
    return new LlmError(err.message, 'TIMEOUT', { cause: err })
  }
  if (err instanceof SiwcError) {
    if (err.code === 'PLAN_NOT_GRANTED') {
      // The account is signed in but plan usage was not granted: an
      // authorization failure whose fix is a sign-in that approves plan usage.
      return new LlmError(err.message, 'AUTH', { cause: err })
    }
    if (err.code === 'REAUTH_REQUIRED' || err.code === 'MISSING_CREDENTIAL') {
      return new LlmError(
        'ChatGPT sign-in is missing or no longer valid. Run `dsh-chatgpt-siwc login` (or sign in from the harness settings) and try again.',
        'AUTH',
        { cause: err },
      )
    }
    return new LlmError(err.message, siwcFailureCode(err.code), {
      cause: err,
      ...(err.retryAfterMs !== undefined ? { providerRetryAfterMs: err.retryAfterMs } : {}),
    })
  }
  if (isTransportError(err)) return new LlmError(err instanceof Error ? err.message : String(err), 'TRANSPORT', { cause: err })
  return new LlmError(err instanceof Error ? err.message : String(err), 'UNKNOWN', { cause: err })
}

/** A provider-side failure (Responses error body or stream error event). */
function providerError(code: string | undefined, message: string | undefined, status?: number): LlmError {
  if (isSubscriptionError(code)) {
    return new LlmError(
      describeSubscriptionError(code, message),
      isUsageLimitError(code) ? 'QUOTA' : 'AUTH',
      status ? { status } : undefined,
    )
  }
  if (isContextWindowExceededError([code, message].filter(part => part !== undefined && part.length > 0).join(' '))) {
    return new LlmError(
      message || 'the request exceeded the model context window',
      CONTEXT_WINDOW_EXCEEDED_CODE,
      status ? { status } : undefined,
    )
  }
  if (isQuotaExceededError([code, message].filter(part => part !== undefined && part.length > 0).join(' '))) {
    return new LlmError(
      message || 'the account quota or balance is exhausted',
      QUOTA_EXCEEDED_CODE,
      status ? { status } : undefined,
    )
  }
  return new LlmError(
    message || (code ? `the provider reported an error (${code})` : 'the provider reported an error'),
    providerFailureCode(code, status),
    status ? { status } : undefined,
  )
}

/** Core raw usage → harness TokenUsage (input tokens are uncached-only). */
function mapUsage(u: SiwcUsage): TokenUsage {
  // The native stream accumulator rejects own properties containing undefined.
  return {
    inputTokens: Math.max(0, u.inputTokens - u.cachedInputTokens),
    outputTokens: u.outputTokens,
    ...(u.totalTokens !== undefined ? { totalTokens: u.totalTokens } : {}),
    cacheReadTokens: u.cachedInputTokens,
    ...(u.reasoningTokens !== undefined ? { reasoningTokens: u.reasoningTokens } : {}),
  }
}

/** A core stream terminal failure → the harness error vocabulary (M5). The two
 * structural codes bypass providerError exactly as the pre-extraction adapter did;
 * every other code (raw wire codes included) routes through providerError, where an
 * empty code/message behaves identically to undefined. */
function streamErrorToLlm(err: SiwcError): LlmError {
  if (err.code === 'EMPTY_RESPONSE') return new LlmError(err.message, EMPTY_RESPONSE_CODE)
  if (err.code === 'PROVIDER_ERROR') return new LlmError(err.message, 'TRANSPORT')
  return providerError(err.code, err.message)
}

/** A core admission descriptor → the harness LlmError (M6). Mechanical: the core
 * already ran the load-bearing branch order with the real host predicates; this
 * attaches the same facts with NO cause, exactly as the pre-extraction admissionError. */
function admissionFailureToLlm(failure: SiwcAdmissionFailure): LlmError {
  return new LlmError(failure.message, failure.code, {
    ...(failure.status !== undefined ? { status: failure.status } : {}),
    ...(failure.requestId !== undefined ? { requestId: ProviderRequestId(failure.requestId) } : {}),
    ...(failure.retryAfterMs !== undefined ? { providerRetryAfterMs: failure.retryAfterMs } : {}),
  })
}

/** A core final block → the harness ContentBlock. */
function toContentBlock(block: SiwcFinalBlock): ContentBlock {
  switch (block.kind) {
    case 'text': return { type: 'text', text: block.text }
    case 'reasoning': return { type: 'reasoning', text: block.text }
    case 'tool-call': return { type: 'tool-call', id: ToolCallId(block.callId), name: block.name, arguments: block.arguments }
  }
}

/** A core replay record → the harness ReplayEnvelope (response/blocks split). */
function toReplayEnvelope(record: SiwcReplayRecord): ReplayEnvelope {
  return { response: { v: record.v, key: record.key }, blocks: record.blocks }
}

/** The SiwcEvent → StreamChunk mapper for the non-terminal events. Usage and
 * finish carry host side-effects (spend, prefix instrument, replay) and are
 * handled in the stream loop; diagnostic/reserved/unknown events are dropped
 * here, which is what lets core add events in a minor version (lane8 §2.2.6). */
function toStreamChunk(ev: SiwcEvent): StreamChunk | undefined {
  switch (ev.type) {
    case 'block.start': return { type: 'block-start', index: ev.index, blockType: ev.kind }
    case 'text.delta': return { type: 'text-delta', index: ev.index, text: ev.text }
    case 'reasoning.delta': return { type: 'reasoning-delta', index: ev.index, text: ev.text }
    case 'tool-call.delta': return { type: 'tool-call-delta', index: ev.index, id: ToolCallId(ev.callId), ...(ev.name !== undefined ? { name: ev.name } : {}), argumentsDelta: ev.argumentsDelta }
    case 'block.end': return { type: 'block-end', index: ev.index, block: toContentBlock(ev.block) }
    default: return undefined
  }
}

function isServiceTierError(rawText: string): boolean {
  if (rawText.length === 0) return false
  let parsed: { error?: { param?: unknown; code?: unknown; message?: unknown }; detail?: unknown } | undefined
  try {
    parsed = JSON.parse(rawText) as { error?: { param?: unknown; code?: unknown; message?: unknown }; detail?: unknown }
  } catch {
    parsed = undefined
  }
  if (parsed?.error?.param === 'service_tier') return true
  const candidates = [parsed?.error?.code, parsed?.error?.message, parsed?.detail, rawText]
  return candidates.some(v => typeof v === 'string' && /\bservice_tier\b/iu.test(v))
}

function isSecretShapedHeaderValue(value: string): boolean {
  const trimmed = value.trim()
  return /^(?:Bearer\s+|eyJ|sk-|oaiapp_)/iu.test(trimmed)
}

function parseHeaderNumber(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  const num = Number(trimmed)
  return Number.isFinite(num) ? num : undefined
}

function parseHeaderResetAt(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  if (/^\d+(?:\.\d+)?$/u.test(trimmed)) {
    const sec = Number(trimmed)
    if (Number.isFinite(sec) && sec > 0) return new Date(sec * 1000).toISOString()
  }
  return trimmed
}

function parseUsageWindowBucket(headers: Record<string, string>, prefix: 'x-codex-primary-' | 'x-codex-secondary-'): UsageWindowBucket | undefined {
  const usedPercent = parseHeaderNumber(headers[`${prefix}used-percent`])
  const windowMinutes = parseHeaderNumber(headers[`${prefix}window-minutes`])
  const resetAfterSeconds = parseHeaderNumber(headers[`${prefix}reset-after-seconds`])
  const resetAt = parseHeaderResetAt(headers[`${prefix}reset-at`])
  if (usedPercent === undefined && windowMinutes === undefined && resetAfterSeconds === undefined && resetAt === undefined) {
    return undefined
  }
  return {
    ...(usedPercent !== undefined ? { usedPercent } : {}),
    ...(windowMinutes !== undefined ? { windowMinutes } : {}),
    ...(resetAfterSeconds !== undefined ? { resetAfterSeconds } : {}),
    ...(resetAt !== undefined ? { resetAt } : {}),
  }
}

function extractUsageWindowSnapshot(headers: Headers | undefined): UsageWindowSnapshot | undefined {
  if (headers === undefined || typeof headers.forEach !== 'function') return undefined
  const captured: Record<string, string> = {}
  headers.forEach((value, key) => {
    const lowerKey = key.toLowerCase()
    if (lowerKey === 'x-codex-turn-state') return
    if (!/^(?:x-codex-primary-|x-codex-secondary-|x-ratelimit-)/u.test(lowerKey)) return
    if (isSecretShapedHeaderValue(value)) return
    captured[lowerKey] = value
  })
  if (Object.keys(captured).length === 0) return undefined
  const primary = parseUsageWindowBucket(captured, 'x-codex-primary-')
  const secondary = parseUsageWindowBucket(captured, 'x-codex-secondary-')
  return {
    capturedAt: new Date().toISOString(),
    ...(primary !== undefined ? { primary } : {}),
    ...(secondary !== undefined ? { secondary } : {}),
    headers: captured,
  }
}

/**
 * The modalities one catalog row can actually be sent: the listing's
 * advertised set intersected with what the serializer carries. Only a row that
 * discloses `image` is image-capable; a silent listing yields text-only as a
 * derived floor, not a provider assertion.
 */
export function derivedInputModalities(row: CatalogModel | undefined): readonly ModelModality[] {
  const advertised = row?.inputModalities?.filter(
    (modality): modality is ModelModality => modality === 'text' || modality === 'image')
  const derived = advertised?.filter(modality => SERIALIZABLE_INPUT_MODALITIES.includes(modality)) ?? []
  return derived.length > 0 ? derived : ['text']
}

export class ChatGptSiwcAdapter extends LlmAdapter {
  private readonly storeSource: SiwcAdapterOptions['store']
  private readonly baseUrlSource: () => string
  private readonly effortSource: () => string | undefined
  private readonly modelOverridesSource: () => Record<string, ModelOverride>
  private readonly serviceTierSource: () => 'default' | 'priority'
  private readonly contextBudgetSource: () => number | undefined
  private readonly includeHiddenModelsSource: () => boolean
  private readonly streamIdleTimeoutSource: () => number
  private readonly fetchFn: typeof fetch
  private readonly prefixLog?: (record: PrefixCacheRecord) => void
  private readonly prefixTracker?: PrefixCacheTracker
  private readonly retryPolicyConfig?: RetryPolicyConfig
  private readonly attachmentsSource: () => SiwcImageReader | undefined
  private readonly client: SiwcClient
  public lastUsageWindow?: UsageWindowSnapshot

  constructor(options: SiwcAdapterOptions) {
    super()
    this.storeSource = options.store
    this.baseUrlSource = () => {
      const base = typeof options.apiBaseUrl === 'function' ? options.apiBaseUrl() : options.apiBaseUrl
      return base === undefined || base.length === 0 ? API_BASE_URL : base
    }
    this.effortSource = () => {
      const effort = typeof options.reasoningEffort === 'function'
        ? options.reasoningEffort()
        : options.reasoningEffort
      return effort === undefined || effort.length === 0 ? undefined : effort
    }
    this.modelOverridesSource = () => {
      const overrides = typeof options.modelOverrides === 'function' ? options.modelOverrides() : options.modelOverrides
      return overrides ?? {}
    }
    this.serviceTierSource = () => {
      const tier = typeof options.serviceTier === 'function' ? options.serviceTier() : options.serviceTier
      return tier === 'priority' ? 'priority' : 'default'
    }
    this.contextBudgetSource = () => {
      return typeof options.contextBudget === 'function' ? options.contextBudget() : options.contextBudget
    }
    this.includeHiddenModelsSource = () => {
      const include = typeof options.includeHiddenModels === 'function'
        ? options.includeHiddenModels()
        : options.includeHiddenModels
      return include === true
    }
    this.streamIdleTimeoutSource = () => {
      const timeout = typeof options.streamIdleTimeoutMs === 'function'
        ? options.streamIdleTimeoutMs()
        : options.streamIdleTimeoutMs
      return timeout === undefined ? 300_000 : timeout
    }
    this.fetchFn = options.fetchFn ?? fetch
    this.prefixLog = options.prefixLog
    this.prefixTracker = options.prefixLog !== undefined ? new PrefixCacheTracker() : undefined
    this.retryPolicyConfig = options.retryPolicy
    this.attachmentsSource = options.attachments ?? (() => undefined)
    // The host shell wires the REAL store/oauth/dsh-llm mechanisms into the
    // host-free core client by reference (no namesake copies).
    this.client = new SiwcClient({
      host: {
        ensureAccessToken,
        fetchModels,
        modelCatalogEndpoint,
        isSignedIn,
        planGranted,
        attributionHeaders,
        isContextWindowExceeded: isContextWindowExceededError,
        isQuotaExceeded: isQuotaExceededError,
        contextWindowExceededCode: CONTEXT_WINDOW_EXCEEDED_CODE,
        quotaExceededCode: QUOTA_EXCEEDED_CODE,
      },
      store: () => this.store,
      apiBaseUrl: this.baseUrlSource,
      defaultEffort: this.effortSource,
      modelOverrides: this.modelOverridesSource,
      contextBudget: this.contextBudgetSource,
      includeHiddenModels: this.includeHiddenModelsSource,
      fetchFn: this.fetchFn,
    })
  }

  /** The account store as currently configured (a live source resolves per call). */
  private get store(): AccountsStore {
    return typeof this.storeSource === 'function' ? this.storeSource() : this.storeSource
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: PROVIDER_DISPLAY_NAME }
  }

  /** The resolved request-retry policy the host executes for this route (P3 engine-owned retries). */
  override providerRetryPolicy(provider: string): ResolvedRetryPolicy {
    return resolveRetryPolicy(this.retryPolicyConfig, `siwc.${provider}.retryPolicy`)
  }

  /**
   * The request version this route asks the attachment store for: the
   * normalized image's own dimensions, encoded bytes capped at MAX_IMAGE_BYTES
   * (the store walks its quality ladder to fit). The token meter reads the
   * same target, so estimate and wire agree.
   */
  override imageRequestTarget(_provider: string, _model: string, image: SiwcImageRef): { width: number; height: number; maxBytes: number } {
    return siwcImageRequestTarget(image)
  }

  /**
   * Read, validate and budget every surface user image for an image-capable
   * model. Fails before the request is sent: bad media type / bytes / size as
   * UNSUPPORTED_CONTENT, an unreadable attachment as UNSUPPORTED_CONTENT with
   * the store's message withheld, and a request over the image budget as
   * IMAGE_OFFLOAD_REQUIRED naming how many oldest occurrences to offload.
   * Never logs; no message carries image bytes.
   */
  private async prepareImages(options: GenerateOptions): Promise<SerializeImages> {
    const occurrences = surfaceUserImages(options.messages)
    const live = occurrences.filter(block => block.offloaded !== true)
    try {
      const refs = live.map(block => assertImageRef(block.attachment))
      const versions = await prepareImageVersions(
        refs,
        this.attachmentsSource(),
        ref => this.imageRequestTarget(options.provider, options.model, ref),
        options.signal,
      )
      const offload = requiredImageOffload(
        [{ role: 'user', content: occurrences }],
        { representation: 'base64', maxBytes: MAX_REQUEST_IMAGE_BASE64_BYTES, maxImages: MAX_REQUEST_IMAGES },
        block => versions.get(String(block.attachment.attachmentId))?.bytes ?? 0,
      )
      if (offload > 0) {
        throw new LlmError(
          `This request carries more image data than the ChatGPT plan route accepts; ${offload} older image(s) must be offloaded.`,
          IMAGE_OFFLOAD_REQUIRED_CODE,
          { offloadImages: offload },
        )
      }
      return versions
    } catch (err) {
      if (err instanceof ImageInputError) throw new LlmError(err.message, 'UNSUPPORTED_CONTENT')
      throw err
    }
  }

  /** An explicit Cordis discovery request rebuilds the current account's index. */
  async refreshModelCatalog(signal?: AbortSignal): Promise<CatalogModel[]> {
    return this.client.refreshModels(signal)
  }

  /** Read the cached catalog for offline discovery fallback without hitting the network. */
  async cachedDiscoveryModels(): Promise<CatalogModel[]> {
    try {
      const account = await this.store.active()
      return this.client.cachedCatalog(account, this.baseUrlSource()) ?? []
    } catch {
      return []
    }
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const models = await this.client.listModels()
    return models.map(m => ({
      provider,
      id: m.slug,
      name: m.displayName,
      ...(m.description !== undefined ? { description: m.description } : {}),
      inputModalities: derivedInputModalities(m),
    }))
  }

  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    const { row, contextWindow, levels, configured } = await this.client.resolveModelData(model)
    return {
      provider,
      id: model,
      name: row?.displayName ?? model,
      ...(row?.description !== undefined ? { description: row.description } : {}),
      inputModalities: derivedInputModalities(row),
      // Context capacity only when the catalog disclosed it or the user
      // declared it; a guessed window would compact real context on a
      // fiction (design H4).
      ...(contextWindow === undefined ? {} : { context: { contextWindow } }),
      // A changed system prompt is appended in history instead of rewriting
      // message 0, which would invalidate the whole prompt cache every turn.
      systemPromptUpdate: 'in-history',
      ...(levels.length === 0 ? {} : {
        reasoning: {
          efforts: levels.map(id => ({
            id: ReasoningEffortId(id),
            name: id,
            ...(row?.effortDescriptions?.[id] !== undefined ? { description: row.effortDescriptions[id] } : {}),
          })),
          ...(configured !== undefined && levels.includes(configured) ? { defaultEffort: ReasoningEffortId(configured) } : {}),
        },
      }),
    }
  }

  /** Best-effort local spend meter: a failed write never breaks a settled stream. */
  private recordSpend(identity: Pick<AccountRecord, 'client_id' | 'subject'>, usage: TokenUsage): void {
    void this.store.recordUsage(identity, usage).catch(() => undefined)
  }

  async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const finishAborted = (): StreamChunk => ({
      type: 'finish',
      reason: { kind: 'aborted', failure: { message: 'the call was aborted', code: 'ABORTED' } },
    })
    if (options.signal?.aborted) {
      yield finishAborted()
      return
    }
    // Origin gate before any credential work: the bearer token is only ever
    // attached to the public API origin or a loopback host (api-origin.ts).
    const base = this.baseUrlSource()
    let requestUrl: string
    try {
      requestUrl = tokenApiUrl(base, '/responses')
    } catch (err) {
      throw toLlmError(err)
    }
    let auth: Awaited<ReturnType<typeof ensureAccessToken>>
    try {
      auth = await this.client.authenticate()
    } catch (err) {
      if (options.signal?.aborted) {
        yield finishAborted()
        return
      }
      throw toLlmError(err)
    }
    if (!planGranted(auth.account)) {
      throw new LlmError(
        'this ChatGPT account is signed in, but plan usage was not granted for this app. Check the app\'s plan access and per-app cap in ChatGPT settings (Manage usage), then sign in again.',
        'AUTH',
      )
    }
    if (options.signal?.aborted) {
      yield finishAborted()
      return
    }

    const catalogModel = this.client.cachedCatalog(auth.account, base)?.find(entry => entry.slug === options.model)
    const explicitEffort = options.reasoningEffort
    let effort = explicitEffort ?? this.effortSource()
    if (effort !== undefined && catalogModel?.reasoningEfforts !== undefined && !catalogModel.reasoningEfforts.includes(effort)) {
      // An explicit per-request effort stays strict; a configured default this
      // model does not support is omitted so the model uses its own default
      // instead of breaking the call (P3 per-model effort resolution).
      if (explicitEffort !== undefined) {
        throw new LlmError(`unsupported reasoning effort "${effort}"`, 'UNSUPPORTED_REASONING_EFFORT')
      }
      effort = undefined
    }
    const key = replayKey(auth.account.client_id, auth.account.subject, options.model)
    const tier: 'priority' | undefined = this.serviceTierSource() === 'priority'
      && catalogModel?.serviceTiers?.some(t => t.id === 'priority') === true
      && !(catalogModel?.unsupportedServiceTiers?.includes('priority'))
      ? 'priority'
      : undefined
    // Image input: only a model whose catalog row discloses image input gets
    // bytes; every other model keeps the host's text projection, byte-identical
    // to the text-only route. A request without any image never reaches here.
    let images: SerializeImages | undefined
    if (derivedInputModalities(catalogModel).includes('image') && requestHasImage(options.messages)) {
      try {
        images = await this.prepareImages(options)
      } catch (err) {
        if (options.signal?.aborted) {
          yield finishAborted()
          return
        }
        throw err
      }
    }
    const body = serializeRequest(options, {
      reasoningEffort: effort,
      reasoningSummary: catalogModel?.supportsReasoningSummary,
      replayKey: key,
      ...(tier !== undefined ? { serviceTier: tier } : {}),
      ...(images !== undefined ? { images } : {}),
    })
    let activeBody = body
    /** Emit one prefix-cache instrument record (diagnostic only; no wire/stream effect).
     * The core usage keeps raw input/cached tokens; the instrument reads exactly those. */
    const emitPrefix = (usage: SiwcUsage | undefined): void => {
      if (this.prefixLog !== undefined && this.prefixTracker !== undefined) {
        const prefixUsage = usage === undefined ? undefined : {
          input_tokens: usage.inputTokens,
          input_tokens_details: { cached_tokens: usage.cachedInputTokens },
        }
        this.prefixLog(this.prefixTracker.observe(activeBody, prefixUsage))
      }
    }

    let response: Response
    // Bound the wait for HTTP headers. Without this a connection that accepts
    // the POST and then says nothing hangs until the runtime's own socket cap,
    // surfacing as an opaque transport fault instead of a named timeout.
    const admission = new AbortController()
    const admissionMs = this.streamIdleTimeoutSource()
    const deadline = setTimeout(() => admission.abort(), admissionMs)
    try {
      response = await this.fetchFn(
        requestUrl,
        this.client.buildRequestInit(body, auth.accessToken, composeSignal(options.signal, admission.signal)),
      )
    } catch (err) {
      if (options.signal?.aborted) {
        yield finishAborted()
        return
      }
      throw preHeaderFailure(err, admission.signal.aborted, admissionMs)
    } finally {
      clearTimeout(deadline)
    }
    // A 401 means the plan token was refused server-side even though it was
    // locally fresh. Force one refresh and retry the request once before
    // surfacing AUTH; the host retry policy does not cover credential failures.
    if (response.status === 401 && !options.signal?.aborted) {
      // Two distinct failures: a refused refresh leaves the original 401 to
      // surface as AUTH; a network fault on the retry fetch is TRANSPORT, not AUTH.
      let refreshed: Awaited<ReturnType<typeof ensureAccessToken>> | undefined
      try {
        refreshed = await this.client.authenticate({ forceRefresh: true })
      } catch {
        if (options.signal?.aborted) {
          yield finishAborted()
          return
        }
        // A failed refresh leaves the original 401 to surface as AUTH below.
      }
      if (refreshed !== undefined && planGranted(refreshed.account) && !options.signal?.aborted) {
        auth = refreshed
        // Release the refused 401 socket before opening the retry connection.
        await response.body?.cancel().catch(() => undefined)
        const retryAdmission = new AbortController()
        const retryDeadline = setTimeout(() => retryAdmission.abort(), admissionMs)
        try {
          response = await this.fetchFn(
            requestUrl,
            this.client.buildRequestInit(body, refreshed.accessToken, composeSignal(options.signal, retryAdmission.signal)),
          )
        } catch (err) {
          if (options.signal?.aborted) {
            yield finishAborted()
            return
          }
          throw preHeaderFailure(err, retryAdmission.signal.aborted, admissionMs)
        } finally {
          clearTimeout(retryDeadline)
        }
      }
    }
    if (tier === 'priority' && response.status === 400 && !options.signal?.aborted) {
      let rawText = ''
      if (typeof response.clone === 'function') {
        rawText = await response.clone().text().catch(() => '')
      } else {
        rawText = await response.text().catch(() => '')
        if (!isServiceTierError(rawText) && response.bodyUsed) {
          try {
            response = new Response(rawText, { status: response.status, headers: response.headers })
          } catch {
            response = { status: response.status, headers: response.headers, text: async () => rawText } as unknown as Response
          }
        }
      }
      if (isServiceTierError(rawText)) {
        await response.body?.cancel().catch(() => undefined)
        try {
          const targetClientId = auth.account.client_id
          const targetSubject = auth.account.subject
          await this.store.modify((doc) => {
            const acc = doc.accounts[targetClientId]
            if (!acc || acc.subject !== targetSubject || !Array.isArray(acc.models)) return
            const modelRow = acc.models.find(m => m.slug === options.model)
            if (!modelRow) return
            const prev = modelRow.unsupportedServiceTiers ?? []
            if (!prev.includes('priority')) {
              modelRow.unsupportedServiceTiers = [...prev, 'priority']
            }
          })
        } catch {
          // Best-effort persistence: never mask the one-shot fallback retry.
        }
        const { service_tier: _drop, ...retryBody } = body
        activeBody = retryBody
        const tierRetryAdmission = new AbortController()
        const tierRetryDeadline = setTimeout(() => tierRetryAdmission.abort(), admissionMs)
        try {
          response = await this.fetchFn(
            requestUrl,
            this.client.buildRequestInit(retryBody, auth.accessToken, composeSignal(options.signal, tierRetryAdmission.signal)),
          )
        } catch (err) {
          if (options.signal?.aborted) {
            yield finishAborted()
            return
          }
          throw preHeaderFailure(err, tierRetryAdmission.signal.aborted, admissionMs)
        } finally {
          clearTimeout(tierRetryDeadline)
        }
      }
    }
    if (!response.ok) throw admissionFailureToLlm(await this.client.admissionFailure(response))
    const usageWindowSnapshot = extractUsageWindowSnapshot(response.headers)
    if (usageWindowSnapshot !== undefined) {
      this.lastUsageWindow = usageWindowSnapshot
      void this.store.recordUsageWindow?.(auth.account, usageWindowSnapshot)?.catch(() => undefined)
    }
    // The provider accepted the request and then sent no body at all. That is a
    // malformed response, not a refused admission, and it is not retryable.
    if (response.body === null) throw new LlmError('the Responses API returned no stream body', 'MALFORMED_RESPONSE')

    const translator = new ResponsesTranslator({ replayKey: key })
    let lastUsage: SiwcUsage | undefined
    try {
      for await (const { event: sseEvent, data } of parseSseEvents(
        response.body,
        undefined,
        options.signal,
        this.streamIdleTimeoutSource(),
      )) {
        if (options.signal?.aborted) {
          yield finishAborted()
          return
        }
        const events = translator.feed(sseEvent, data)
        for (const ev of events) {
          if (ev.type === 'usage') {
            const usage = mapUsage(ev.usage)
            lastUsage = ev.usage
            yield { type: 'usage', usage }
            this.recordSpend(auth.account, usage)
            continue
          }
          if (ev.type === 'finish') {
            emitPrefix(lastUsage)
            yield {
              type: 'finish',
              reason: ev.reason === 'aborted'
                ? { kind: 'aborted', failure: { message: 'the call was aborted', code: 'ABORTED' } }
                : { kind: ev.reason },
              ...(ev.replay !== undefined ? { replayState: toReplayEnvelope(ev.replay) } : {}),
            }
            return
          }
          const chunk = toStreamChunk(ev)
          if (chunk !== undefined) yield chunk
        }
        const terminal = translator.terminalError
        if (terminal !== undefined) {
          // An incomplete terminal still emits its prefix record before failing,
          // exactly as the pre-extraction adapter did.
          if (terminal.code === 'INCOMPLETE') emitPrefix(lastUsage)
          throw streamErrorToLlm(terminal)
        }
      }
    } catch (err) {
      // A caller abort can reach here as a socket rejection instead of a clean
      // end-of-stream. It is still an abort, not a transport fault.
      if (options.signal?.aborted) {
        yield finishAborted()
        return
      }
      // Inside the stream read an untyped failure is a transport fault (the
      // socket died mid-body); typed failures keep their own classification (F1).
      if (err instanceof LlmError || err instanceof SiwcError || err instanceof SseIdleTimeoutError) throw toLlmError(err)
      throw new LlmError(err instanceof Error ? err.message : String(err), 'TRANSPORT', { cause: err })
    }

    if (options.signal?.aborted) {
      yield finishAborted()
      return
    }

    translator.end()
    const closed = translator.terminalError
    if (closed !== undefined) throw toLlmError(streamErrorToLlm(closed))
    throw new LlmError('the Responses stream ended without a terminal event', 'TRANSPORT')
  }
}
