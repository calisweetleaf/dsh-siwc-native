/**
 * DeepSeek Harness plugin entry (Cordis): registers one LLM provider
 * route — `siwc-dsh-core` by default — backed by the official Sign in with
 * ChatGPT flow and the public Responses API.
 *
 * Boundaries this plugin keeps:
 * - No Codex backend, no `~/.codex` access, no contact with any Codex
 *   harness state. Accounts live in the Harness home (see store.ts);
 *   the one token this plugin ever touches is the user's own SIWC
 *   OAuth token, issued to this app by dynamic registration.
 * - No sub2api or any other pooling/sharing layer: requests go straight
 *   to `https://api.openai.com/v1` with the signed-in account's token.
 *   The token is never sent to any other origin except a loopback host
 *   (local testing); see api-origin.ts.
 * - Effectively only an API surface: one adapter route, one
 *   configurable-provider directory entry, one model-discovery hook,
 *   plus the programmatic exports below (the same functions the CLI
 *   and settings surfaces drive).
 *
 * @module dsh-chatgpt-siwc
 */

import type { Context } from '@deepseek-ai/cordis'

import type {} from '@deepseek-ai/cordis-plugin-loader'
import Schema from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-settings'
import type {
  AdapterRegistrationHandle,
  DirectoryRegistrationHandle,
  LlmConfigurableProvider,
} from '@deepseek-ai/dsh-llm'
import { SiwcAccountController } from './account-controller.ts'
import { ChatGptSiwcAdapter, derivedInputModalities, PROVIDER_DISPLAY_NAME } from './adapter.ts'
import { filterVisibleCatalogModels, resolveEffectiveContextWindow } from 'siwc-core/catalog'
import type { ModelOverride } from './adapter.ts'
import { assertTokenApiBase } from './api-origin.ts'
import { DEFAULT_AGENT_NAME_HINT } from 'siwc-core/constants'
import { SiwcError } from 'siwc-core/errors'
import { EFFORT_MAP } from './serialize.ts'
import { AccountsStore } from './store.ts'
import { loadedIdentity } from './doctor.ts'
import { createSiwcDiscoveryTool } from './discover.ts'
import type { SiwcImageReader } from './images.ts'

export const name = 'dsh-chatgpt-siwc'

/** Services the plugin requires; it loads only while `llm` is present. */
export const inject = ['llm']

/** User-settings namespace whose section configures this provider. */
export const SETTINGS_NS = 'dsh-chatgpt-siwc'

/** Provider route registered when the config names none. */
export const DEFAULT_PROVIDER = 'siwc-dsh-core'

export interface PluginConfig {
  /** Provider route to register. Default: `siwc-dsh-core`. */
  provider?: string
  /** App name shown at first registration. Use one name consistently. */
  agentNameHint?: string
  /** Public API base override (tests/embeds); default is production. */
  apiBaseUrl?: string
  /** Reasoning effort materialized when a call names none. */
  reasoningEffort?: string
  /** Per-model metadata corrections (contextWindow / efforts per model id). */
  modelOverrides?: Record<string, ModelOverride>
  /** Service tier preference (`'default'` omits `service_tier`; `'priority'` requests Fast tier when supported). */
  serviceTier?: 'default' | 'priority'
  /** Global context budget cap in tokens (clamped to catalog `contextWindow`). */
  contextBudget?: number
  /** Include `visibility: 'hide'` models in discovery/picker output (utility slugs stay excluded unless overridden). */
  includeHiddenModels?: boolean
  /** Accounts file override; default is the Harness home location. */
  storePath?: string
  /** Maximum time between incoming provider bytes (default 300000 ms (300 seconds)). */
  streamIdleTimeoutMs?: number
}

/** The same keys after schema resolution: defaults are always present. */
export interface ResolvedConfig {
  provider: string
  agentNameHint: string
  apiBaseUrl?: string
  reasoningEffort?: string
  /** Per-model metadata corrections (contextWindow / efforts per model id). */
  modelOverrides?: Record<string, ModelOverride>
  serviceTier: 'default' | 'priority'
  contextBudget?: number
  includeHiddenModels: boolean
  storePath?: string
  /** Maximum time between incoming provider bytes (default 300000 ms (300 seconds)). */
  streamIdleTimeoutMs?: number
}

/** Fill the schema defaults so a partial composition config resolves like the schema does. */
function resolveConfig(raw: PluginConfig): ResolvedConfig {
  // Native volatile Config fields are refs; direct programmatic callers still pass values.
  const config = Object.fromEntries(Object.entries(raw).map(([key, value]) => [key,
    value !== null && typeof value === 'object' && 'get' in value && typeof value.get === 'function' ? value.get() : value,
  ])) as PluginConfig
  return {
    provider: config.provider !== undefined && config.provider.length > 0 ? config.provider : DEFAULT_PROVIDER,
    agentNameHint: config.agentNameHint !== undefined && config.agentNameHint.length > 0
      ? config.agentNameHint
      : DEFAULT_AGENT_NAME_HINT,
    ...config.apiBaseUrl === undefined ? {} : { apiBaseUrl: config.apiBaseUrl },
    ...config.reasoningEffort === undefined ? {} : { reasoningEffort: config.reasoningEffort },
    ...config.modelOverrides === undefined ? {} : { modelOverrides: config.modelOverrides },
    serviceTier: config.serviceTier ?? 'default',
    ...config.contextBudget === undefined ? {} : { contextBudget: config.contextBudget },
    includeHiddenModels: config.includeHiddenModels ?? false,
    ...config.storePath === undefined ? {} : { storePath: config.storePath },
    ...config.streamIdleTimeoutMs === undefined ? {} : { streamIdleTimeoutMs: config.streamIdleTimeoutMs },
  }
}

export const Config = Schema.object({
  provider: Schema.string().default(DEFAULT_PROVIDER).volatile(),
  agentNameHint: Schema.string().default(DEFAULT_AGENT_NAME_HINT).volatile(),
  apiBaseUrl: Schema.string().volatile(),
  reasoningEffort: Schema.string().volatile(),
  modelOverrides: Schema.dict(Schema.object({ contextWindow: Schema.number(), efforts: Schema.array(Schema.string()) })).volatile(),
  serviceTier: Schema.union([Schema.const('default'), Schema.const('priority')]).default('default').volatile(),
  contextBudget: Schema.number().volatile(),
  includeHiddenModels: Schema.boolean().default(false).volatile(),
  storePath: Schema.string().volatile(),
  streamIdleTimeoutMs: Schema.number().volatile(),
})

/** Validate composition and saved settings before credentials or routes are used. */
function validateConfig(value: ResolvedConfig): void {
  if (value.provider.trim().length === 0) throw new SiwcError('provider route name must not be empty', 'INVALID_CONFIG')
  if (value.agentNameHint.trim().length === 0) throw new SiwcError('app name must not be empty', 'INVALID_CONFIG')
  if (value.reasoningEffort !== undefined && !Object.hasOwn(EFFORT_MAP, value.reasoningEffort)) {
    throw new SiwcError(`unsupported reasoning effort "${value.reasoningEffort}"`, 'INVALID_CONFIG')
  }
  if (value.modelOverrides !== undefined) {
    for (const [model, override] of Object.entries(value.modelOverrides)) {
      if (model.trim().length === 0) throw new SiwcError('model override id must not be empty', 'INVALID_CONFIG')
      if (override.contextWindow !== undefined && (!Number.isSafeInteger(override.contextWindow) || override.contextWindow <= 0)) {
        throw new SiwcError(`model override contextWindow for "${model}" must be a positive integer`, 'INVALID_CONFIG')
      }
      for (const effort of override.efforts ?? []) {
        if (!Object.hasOwn(EFFORT_MAP, effort)) {
          throw new SiwcError(`unsupported reasoning effort "${effort}" in model override for "${model}"`, 'INVALID_CONFIG')
        }
      }
    }
  }
  if (value.serviceTier !== undefined && value.serviceTier !== 'default' && value.serviceTier !== 'priority') {
    throw new SiwcError(`unsupported service tier "${String(value.serviceTier)}"`, 'INVALID_CONFIG')
  }
  if (value.contextBudget !== undefined && (!Number.isSafeInteger(value.contextBudget) || value.contextBudget <= 0)) {
    throw new SiwcError('context budget must be a positive integer', 'INVALID_CONFIG')
  }
  if (value.includeHiddenModels !== undefined && typeof value.includeHiddenModels !== 'boolean') {
    throw new SiwcError('includeHiddenModels must be a boolean', 'INVALID_CONFIG')
  }
  if (value.streamIdleTimeoutMs !== undefined && (!Number.isSafeInteger(value.streamIdleTimeoutMs) || value.streamIdleTimeoutMs <= 0)) {
    throw new SiwcError('stream idle timeout must be a positive integer in milliseconds', 'INVALID_CONFIG')
  }
  // The plan access token may only travel to the public API origin (or a
  // loopback host for local testing); request paths re-check the same rule.
  if (value.apiBaseUrl !== undefined && value.apiBaseUrl.length > 0) assertTokenApiBase(value.apiBaseUrl)
}

export function apply(ctx: Context, config: PluginConfig = {}): void {
  validateConfig(resolveConfig(config))
  // Loaded identity first: a shadowing copy elsewhere on the module path
  // (an old symlink in an ancestor node_modules) shows up here at once.
  try {
    const { version, root } = loadedIdentity()
    const info: unknown = Reflect.get(ctx.logger ?? {}, 'info')
    if (typeof info === 'function') info.call(ctx.logger, `dsh-chatgpt-siwc ${version} loaded from ${root}; accounts file ${new AccountsStore(resolveConfig(config).storePath).path}`)
  } catch { /* diagnostics only */ }
  let current: () => ResolvedConfig = () => resolveConfig(config)
  const store = (): AccountsStore => new AccountsStore(current().storePath)
  const adapter = new ChatGptSiwcAdapter({
    store: () => store(),
    apiBaseUrl: () => current().apiBaseUrl,
    reasoningEffort: () => current().reasoningEffort,
    modelOverrides: () => current().modelOverrides,
    serviceTier: () => current().serviceTier,
    contextBudget: () => current().contextBudget,
    includeHiddenModels: () => current().includeHiddenModels,
    streamIdleTimeoutMs: () => current().streamIdleTimeoutMs,
    // The host attachment service, resolved per call and never required: the
    // plugin loads without it, and only an image request to an image-capable
    // model needs it (it then fails with a clear UNSUPPORTED_CONTENT).
    attachments: () => {
      try {
        const get: unknown = Reflect.get(ctx, 'get')
        return typeof get === 'function' ? get.call(ctx, 'attachments') as SiwcImageReader | undefined : undefined
      } catch {
        return undefined
      }
    },
  })

  // Route and directory registration: one route, swapped atomically when a
  // committed settings change renames it. The effect below releases both on
  // unload or reload, whatever names they then hold.
  let adapterRegistration: AdapterRegistrationHandle | undefined
  let directoryRegistration: DirectoryRegistrationHandle | undefined
  let registeredProvider: string | undefined
  const directoryEntry = (provider: string): LlmConfigurableProvider => ({
    provider,
    displayName: PROVIDER_DISPLAY_NAME,
    settingsNs: SETTINGS_NS,
    settingsPath: [],

    nativeAuth: { env: [], oauth: true },
  })
  /**
   * Register the route and its directory entry, or swap both when a settings
   * change renamed the route. The first registration fails loud (a colliding
   * route is a composition error); a later refused swap keeps the previous
   * routes serving and only costs the diagnostic.
   */
  const ensureRegistered = (contain: boolean): void => {
    const { provider } = current()
    if (adapterRegistration === undefined) {
      adapterRegistration = ctx.llm.registerAdapter([provider], adapter)
      try {
        directoryRegistration = ctx.llm.registerConfigurableProviders([directoryEntry(provider)])
      } catch (error) {
        adapterRegistration()
        adapterRegistration = undefined
        throw error
      }
    } else if (provider !== registeredProvider) {
      try {
        adapterRegistration.replace([provider])
        try {
          directoryRegistration?.replace([directoryEntry(provider)])
        } catch (error) {
          try { adapterRegistration.replace([registeredProvider!]) } catch (rollbackError) {
            directoryRegistration?.()
            adapterRegistration()
            directoryRegistration = undefined
            adapterRegistration = undefined
            registeredProvider = undefined
            throw new SiwcError('provider rename and rollback failed; the inconsistent route was removed. Save a valid provider route to restore it.', 'REGISTRATION_ROLLBACK_FAILED', { cause: rollbackError })
          }
          throw error
        }
      } catch (error) {
        if (!contain) throw error
        ctx.logger.error(adapterRegistration === undefined ? 'dsh-chatgpt-siwc: route removed after rollback failure' : 'dsh-chatgpt-siwc: keeping previously registered route after refused settings change')
        ctx.logger.error(error)
        return
      }
    }
    registeredProvider = provider
  }
  ensureRegistered(false)
  ctx.effect(() => () => {
    directoryRegistration?.()
    adapterRegistration?.()
    adapterRegistration = undefined
    directoryRegistration = undefined
  })

  // The discovery offer honors the caller's cancellation signal; the SIWC flow
  // has no draft endpoint to interrogate, so the signed-in account's live
  // catalog is the answer, with the cached catalog as the offline fallback.
  ctx.effect(() => ctx.llm.registerModelDiscovery(SETTINGS_NS, async (_request, signal) => {
    if (signal?.aborted) return []
    let models
    try {
      models = await adapter.refreshModelCatalog(signal)
    } catch {
      if (signal?.aborted) return []
      models = await adapter.cachedDiscoveryModels()
    }
    const cfg = current()
    const visible = filterVisibleCatalogModels(models, {
      includeHiddenModels: cfg.includeHiddenModels,
      modelOverrides: cfg.modelOverrides,
    })
    return visible.map((model) => {
      const contextWindow = resolveEffectiveContextWindow(model, cfg.contextBudget, cfg.modelOverrides?.[model.slug])
      return {
        id: model.slug,
        name: model.displayName,
        ...(contextWindow !== undefined ? { contextWindow } : {}),
        inputModalities: derivedInputModalities(model),
      }
    })
  }))

  ctx.inject(['typert'], (accountCtx) => {
    const controller = new SiwcAccountController(accountCtx, { store, agentNameHint: () => current().agentNameHint, apiBaseUrl: () => current().apiBaseUrl })
    accountCtx.effect(() => async () => { await controller.dispose() })
  })

  ctx.inject(['tools'], (toolsCtx) => {
    const toolsService = Reflect.get(toolsCtx as object, 'tools')
    const register = toolsService !== null && typeof toolsService === 'object'
      ? Reflect.get(toolsService, 'register')
      : undefined
    if (typeof register !== 'function') return
    const dispose = register.call(toolsService, createSiwcDiscoveryTool({
      store,
      provider: () => current().provider,
      agentNameHint: () => current().agentNameHint,
      apiBaseUrl: () => current().apiBaseUrl,
      adapter,
    }))
    if (typeof dispose === 'function') toolsCtx.effect(() => dispose)
  })

  // Settings section: while a settings service is mounted, the namespace is
  // served for the web card and every committed change re-judges the
  // registrations above; without one, the composition config stays authoritative.
  ctx.inject(['settings'], (settingsCtx) => {
    const installSection: unknown = Reflect.get(settingsCtx.settings, 'installSection')
    if (typeof installSection === 'function') installSection.call(settingsCtx.settings, ctx, SETTINGS_NS, Config, resolveConfig(config), {
      validate: (value: ResolvedConfig) => { validateConfig(value) },
      setSource: (source: () => PluginConfig) => {
        current = () => resolveConfig(source())
      },
      onChange: () => {
        ensureRegistered(true)
      },
    })
    else settingsCtx.effect(() => settingsCtx.settings.configure({ auto: false }, ctx.fiber))
  })
  if (typeof ctx.on === 'function') ctx.on('loader/volatile-update', () => { validateConfig(current()); ensureRegistered(true) })
}

// ---------------------------------------------------------------------------
// Programmatic API — the same surface the CLI (bin.ts) drives.
// ---------------------------------------------------------------------------

export { ChatGptSiwcAdapter, derivedInputModalities, PROVIDER_DISPLAY_NAME } from './adapter.ts'
export type { ModelOverride, SiwcAdapterOptions } from './adapter.ts'

export {
  discoverEndpoints,
  ensureAccessToken,
  fetchModels,
  login,
  logout,
  openUrlInBrowser,
  refreshAccount,
} from './oauth.ts'
export type {
  CatalogFetch,
  CatalogModel,
  LoginOptions,
  LoginReporter,
  LoginResult,
  RefreshOptions,
  SiwcEndpoints,
  SiwcOverrides,
} from './oauth.ts'

export {
  AccountsStore,
  applyTokens,
  defaultStorePath,
  isSignedIn,
  parseScopes,
  planGranted,
  publicView,
} from './store.ts'
export type { AccountRecord, AccountsDocument, TokenSet, UsageTotals } from './store.ts'

export { EFFORT_MAP, serializeRequest } from './serialize.ts'
export type { ResponsesInputItem, ResponsesRequest } from './serialize.ts'

export { ThinkingSmoother } from 'siwc-core/thinking'
export type { ThinkingEvent, ThinkingSmootherOptions, ThinkingState, ThinkingStep, ThinkingView } from 'siwc-core/thinking'



// The cache-probe harness is a dev-only research tool, not part of the plugin's
// public API. Dev scripts import it directly from './probe.ts' (see
// scripts/probe-wire.mjs); it is excluded from the published package.

export type { CallbackOutcome } from './oauth.ts'

export { parseSseEvents } from './sse.ts'
export type { SseEvent } from './sse.ts'

export {
  describeSubscriptionError,
  isSubscriptionError,
  isUsageLimitError,
  SiwcError,
} from 'siwc-core/errors'

export { API_ORIGIN, assertTokenApiBase } from './api-origin.ts'

export {
  API_BASE_URL,
  DEFAULT_AGENT_NAME_HINT,
  ISSUER,
  MANAGE_USAGE_URL,
  PLAN_SCOPE,
} from 'siwc-core/constants'

export { SiwcAccountController } from './account-controller.ts'
export { doctorReport, loadedIdentity } from './doctor.ts'
export {
  createSiwcDiscoveryTool,
  discoverSiwc,
  SIWC_DISCOVERY_OUTPUT_SCHEMA,
  SIWC_DISCOVERY_PARAMETERS_SCHEMA,
  SIWC_DISCOVERY_TOOL_NAME,
} from './discover.ts'
export type {
  SiwcCatalogRefresher,
  SiwcDiscoveryAction,
  SiwcDiscoveryModelItem,
  SiwcDiscoveryOptions,
  SiwcDiscoveryReport,
  SiwcDiscoveryToolDefinition,
  SiwcDiscoveryToolDeps,
} from './discover.ts'


export { localizeError, localizeMessage } from 'siwc-core/errors'
export { pageLocale } from './pages.ts'
export type { Locale } from 'siwc-core/i18n'

export type { SiwcAccountControllerOptions } from './account-controller.ts'
export type { SiwcLoginStage, SiwcAccountIdentity, SiwcAccountAttempt, SiwcAccountStatus, SiwcSignInStart, SiwcSignOutResult } from 'siwc-core/account-types'
