/**
 * The host-agnostic SIWC engine client (lane8 §1.3, M6; moved into siwc-core at M9, patch 0028). Owns the auth gate,
 * catalog cache/bootstrap single-flight + background revalidation, resolveModel
 * data resolution, admission classification, and request-header construction.
 *
 * No host imports and no `node:*`. The host-coupled store/oauth functions and the
 * dsh-llm error predicates arrive BY REFERENCE through `SiwcClientHost`, so the
 * real mechanisms are integrated, never reimplemented. `AccountRecord`/`CatalogModel`/`SiwcAccountsStore`
 * are type-only imports from the core type contract (store-types/oauth-types,
 * erased at runtime). Body building, replay hashing, prefix instrumentation, spend
 * recording and the host stream choreography stay adapter-side (serialize.ts is
 * host-coupled; aborts yield host chunks).
 *
 * @module siwc-core/core/engine/client
 */
import { describeSubscriptionError, isSubscriptionError, isUsageLimitError } from '../../errors.ts'
import { filterVisibleCatalogModels, mergeCatalogModels, resolveEffectiveContextWindow } from '../../catalog.ts'
import { CATALOG_TTL_MS, RESPONSES_EFFORTS } from '../../constants.ts'
import type { AccountRecord, SiwcAccountsStore, CatalogModel } from '../../store-types.ts'
import type { SiwcOverrides } from '../../oauth-types.ts'

/** The real host/store/oauth mechanisms, injected by reference (no namesake copies). */
export interface SiwcClientHost {
  ensureAccessToken: (store: SiwcAccountsStore, options?: { clientId?: string; forceRefresh?: boolean; overrides?: SiwcOverrides }) => Promise<{ account: AccountRecord; accessToken: string }>
  fetchModels: (accessToken: string, overrides?: SiwcOverrides & { apiBaseUrl?: string; signal?: AbortSignal; etag?: string }) => Promise<{ models: CatalogModel[]; etag?: string; notModified: boolean }>
  modelCatalogEndpoint: (base?: string) => string
  isSignedIn: (account: AccountRecord | undefined) => account is AccountRecord
  planGranted: (account: AccountRecord | undefined) => boolean
  attributionHeaders: () => Record<string, string>
  isContextWindowExceeded: (detail: string) => boolean
  isQuotaExceeded: (detail: string) => boolean
  contextWindowExceededCode: string
  quotaExceededCode: string
}

/** One user-declared metadata correction (structurally the adapter's ModelOverride). */
export interface SiwcModelOverride { contextWindow?: number; efforts?: string[] }

export interface SiwcClientOptions {
  host: SiwcClientHost
  store: () => SiwcAccountsStore
  apiBaseUrl: () => string
  defaultEffort: () => string | undefined
  modelOverrides: () => Record<string, SiwcModelOverride>
  contextBudget?: () => number | undefined
  includeHiddenModels?: () => boolean
  fetchFn: typeof fetch
}

/** A classified admission failure; the host maps it to its own error type (no cause). */
export interface SiwcAdmissionFailure {
  message: string
  code: string
  status?: number
  requestId?: string
  retryAfterMs?: number
}

/** Resolved model data; the host brands/maps it into its own resolved-model type. */
export interface SiwcResolvedModelData {
  row: CatalogModel | undefined
  contextWindow: number | undefined
  levels: string[]
  configured: string | undefined
}

/** Parse a Retry-After header (delta-seconds or HTTP-date) into a positive millisecond delay. */
function retryAfterMs(header: string | null): number | undefined {
  if (header === null || header.length === 0) return undefined
  const seconds = Number(header)
  if (Number.isFinite(seconds)) return seconds > 0 ? seconds * 1000 : undefined
  const at = Date.parse(header)
  if (Number.isNaN(at)) return undefined
  const delta = at - Date.now()
  return delta > 0 ? delta : undefined
}

export class SiwcClient {
  private readonly host: SiwcClientHost
  private readonly options: SiwcClientOptions
  private readonly catalogSeeds = new Map<string, Promise<CatalogModel[]>>()
  private readonly catalogRefresh = new Map<string, Promise<void>>()

  constructor(options: SiwcClientOptions) {
    this.options = options
    this.host = options.host
  }

  private get store(): SiwcAccountsStore {
    return this.options.store()
  }

  private overrides(): SiwcOverrides {
    return { fetchFn: this.options.fetchFn }
  }

  /** The auth gate: a fresh plan token for the active account (host ensureAccessToken). */
  authenticate(options?: { forceRefresh?: boolean }): Promise<{ account: AccountRecord; accessToken: string }> {
    return this.host.ensureAccessToken(this.store, { overrides: this.overrides(), ...options })
  }

  cachedCatalog(account: AccountRecord | undefined, base: string): CatalogModel[] | undefined {
    return this.host.isSignedIn(account) && this.host.planGranted(account) && account.modelsEndpoint === this.host.modelCatalogEndpoint(base)
      ? account.models : undefined
  }

  private async rebuildCatalog(store: SiwcAccountsStore, active: AccountRecord | undefined, base: string, signal?: AbortSignal): Promise<CatalogModel[]> {
    if (!this.host.isSignedIn(active) || !this.host.planGranted(active)) return []
    const { account, accessToken } = await this.host.ensureAccessToken(store, { overrides: this.overrides() })
    if (account.client_id !== active.client_id || account.subject !== active.subject || !this.host.planGranted(account)) return []
    const fetched = await this.host.fetchModels(accessToken, { ...this.overrides(), apiBaseUrl: base, signal, etag: account.modelsEtag })
    signal?.throwIfAborted()
    const endpoint = this.host.modelCatalogEndpoint(base)
    if (fetched.notModified) {
      // 304: the stored catalog is current; extend freshness without new rows.
      const lastGood = account.models ?? []
      await store.saveModels(account, endpoint, lastGood, { etag: fetched.etag })
      return lastGood
    }
    // Never regress a non-empty catalog to empty: keep the last good rows.
    if (fetched.models.length === 0 && (account.models?.length ?? 0) > 0) return account.models!
    const merged = mergeCatalogModels(account.models, fetched.models)
    await store.saveModels(account, endpoint, merged, { etag: fetched.etag })
    return merged
  }

  /** Warm catalog data (no provider mapping): bootstrap once, revalidate stale behind last-good. */
  async listModels(): Promise<CatalogModel[]> {
    const store = this.store
    const account = await store.active()
    if (!this.host.isSignedIn(account) || !this.host.planGranted(account)) return []
    const base = this.options.apiBaseUrl()
    const endpoint = this.host.modelCatalogEndpoint(base)
    let models = this.cachedCatalog(account, base)
    // An empty saved catalog is not a warm cache: a transient empty result must
    // not be cached forever, so rebuild until a non-empty catalog is stored.
    if (models === undefined || models.length === 0) {
      // Bootstrap once for a new account/origin. Warm lists never hit the network.
      const key = JSON.stringify([store.path, account.client_id, account.subject, endpoint])
      let pending = this.catalogSeeds.get(key)
      if (pending === undefined) {
        pending = this.rebuildCatalog(store, account, base).finally(() => this.catalogSeeds.delete(key))
        this.catalogSeeds.set(key, pending)
      }
      await pending
      models = this.cachedCatalog(await store.active(), base) ?? []
    } else if (account.modelsFetchedAt === undefined || Date.now() - account.modelsFetchedAt > CATALOG_TTL_MS) {
      // Stale but non-empty: serve the last good rows now, revalidate behind them.
      this.backgroundRefresh(store, account, base)
    }
    return filterVisibleCatalogModels(models, {
      includeHiddenModels: this.options.includeHiddenModels?.() ?? false,
      modelOverrides: this.options.modelOverrides(),
    })
  }

  /** An explicit discovery request rebuilds the current account's index. */
  async refreshModels(signal?: AbortSignal): Promise<CatalogModel[]> {
    const store = this.store
    return this.rebuildCatalog(store, await store.active(), this.options.apiBaseUrl(), signal)
  }

  /**
   * Revalidate a stale catalog off the request path. Single-flighted per
   * account/origin; the timer is unref'd (Node-only, guarded for portable hosts)
   * so a pending refresh never holds the process open, and a failed refresh
   * silently keeps the last good rows.
   */
  private backgroundRefresh(store: SiwcAccountsStore, account: AccountRecord, base: string): void {
    const key = JSON.stringify([store.path, account.client_id, account.subject, this.host.modelCatalogEndpoint(base)])
    if (this.catalogRefresh.has(key)) return
    let settle!: () => void
    const done = new Promise<void>((resolve) => { settle = resolve })
    this.catalogRefresh.set(key, done)
    const timer = setTimeout(() => {
      void this.rebuildCatalog(store, account, base)
        .catch(() => undefined)
        .finally(() => {
          this.catalogRefresh.delete(key)
          settle()
        })
    }, 0)
    // unref is a Node timer API; guard it so portable hosts (browser timers) are unaffected.
    if (typeof timer === 'object' && timer !== null && typeof (timer as { unref?: unknown }).unref === 'function') {
      (timer as { unref: () => void }).unref()
    }
  }

  /** resolveModel DATA: catalog fact first, then a validated override, then unknown. */
  async resolveModelData(slug: string): Promise<SiwcResolvedModelData> {
    const row = this.cachedCatalog(await this.store.active(), this.options.apiBaseUrl())?.find(entry => entry.slug === slug)
    const configured = this.options.defaultEffort()
    const override = this.options.modelOverrides()[slug]
    const contextWindow = resolveEffectiveContextWindow(row, this.options.contextBudget?.(), override)
    const overrideEfforts = override?.efforts?.filter(effort => (RESPONSES_EFFORTS as readonly string[]).includes(effort))
    const levels = row?.reasoningEfforts ?? overrideEfforts ?? []
    return { row, contextWindow, levels, configured }
  }

  /** Request headers/init: bearer + content-type + injected attribution + session affinity hint. */
  buildRequestInit(body: { prompt_cache_key?: string }, accessToken: string, signal?: AbortSignal): RequestInit {
    return {
      method: 'POST',
      // A redirect could carry the bearer token or the prompt elsewhere.
      redirect: 'error',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
        ...this.host.attributionHeaders(),
        // Mirror the stable body key in the session header as an affinity hint.
        ...(body.prompt_cache_key !== undefined ? { 'session-id': body.prompt_cache_key } : {}),
      },
      body: JSON.stringify(body),
      signal,
    }
  }

  /**
   * Classify a non-2xx admission response. Branch order is load-bearing:
   * subscription -> context-window -> quota -> 401 -> 429 -> generic. A 429
   * carrying quota wording is QUOTA (no retryAfterMs); subscription errors carry
   * status only (no requestId). The host maps the descriptor to its error type.
   */
  async admissionFailure(response: Response): Promise<SiwcAdmissionFailure> {
    const text = await response.text().catch(() => '')
    let code: string | undefined
    let message: string | undefined
    try {
      const body = JSON.parse(text) as { error?: { code?: string; message?: string }; detail?: string }
      code = body.error?.code
      message = body.error?.message ?? body.detail
    } catch {
      message = text || undefined
    }
    const requestId = response.headers.get('x-request-id')
    const idFact = requestId !== null && requestId.length > 0 ? { requestId } : {}
    const status = response.status
    if (isSubscriptionError(code)) {
      return { message: describeSubscriptionError(code, message), code: isUsageLimitError(code) ? 'QUOTA' : 'AUTH', status }
    }
    const detail = [code, message].filter(part => part !== undefined && part.length > 0).join(' ')
    if (this.host.isContextWindowExceeded(detail)) {
      return { message: message || 'the request exceeded the model context window', code: this.host.contextWindowExceededCode, status, ...idFact }
    }
    if (this.host.isQuotaExceeded(detail)) {
      return { message: message || 'the account quota or balance is exhausted', code: this.host.quotaExceededCode, status, ...idFact }
    }
    if (status === 401) {
      return { message: 'the ChatGPT plan token was refused. Run `dsh-chatgpt-siwc login` to sign in again.', code: 'AUTH', status: 401, ...idFact }
    }
    if (status === 429) {
      const retryAfter = retryAfterMs(response.headers.get('retry-after'))
      return { message: message || 'rate limited by the provider', code: 'RATE_LIMIT', status: 429, ...idFact, ...(retryAfter !== undefined ? { retryAfterMs: retryAfter } : {}) }
    }
    // 5xx and 408 are retryable server failures the host routes on SERVER;
    // other unclassified statuses keep the canonical HTTP_<status> form (F1).
    const genericCode = status >= 500 || status === 408 ? 'SERVER' : `HTTP_${status}`
    return { message: message || `the provider answered HTTP ${status}`, code: genericCode, status, ...idFact }
  }
}
