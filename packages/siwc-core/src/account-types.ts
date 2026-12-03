import type { CatalogModel } from './store-types.ts'

/** One account's locally accumulated, provider-reported spend (never a plan limit). */
export interface UsageTotals {
  requests: number
  inputTokens: number
  cacheReadTokens: number
  outputTokens: number
  reasoningTokens: number
  /** ISO time of the first recorded response. */
  since: string
  /** ISO time of the latest recorded response. */
  lastAt: string
}

/** Token-free account status shared with the browser panel. */
export interface SiwcAccountAttempt {
  id: string
  phase: 'waiting' | 'succeeded' | 'failed' | 'cancelled'
  authorizationUrl?: string
  error?: string
  /** Token-free machine code of the failure (e.g. TOKEN_EXCHANGE_FAILED). */
  code?: string
  /** Last sign-in stage reached; on failure, the stage that broke. */
  stage?: SiwcLoginStage
}

/** Ordered, token-free sign-in stages reported by the host. */
export type SiwcLoginStage = 'listening' | 'authorize' | 'callback' | 'registered' | 'exchange' | 'verify' | 'save' | 'done'

export interface SiwcAccountStatus {
  signedIn: boolean
  account?: {
    email?: string
    name?: string
    clientId: string
    scopes: string[]
    planGranted: boolean
    accessTokenExpiresAt?: string
    /** Provider-reported spend accumulated locally; never a plan limit. */
      usage?: UsageTotals
      /** Safe (credential- and raw-free) cached model catalog projection. */
      catalog?: SafeCatalogModel[]
      /** ISO time of the latest catalog fetch or revalidation. */
      catalogUpdatedAt?: string
      /** Latest passive non-secret rate-limit / usage-window snapshot, or null when absent. */
      usageWindow?: UsageWindowSnapshot | null
    }
  attempt?: SiwcAccountAttempt
}

export interface SiwcSignInStart { id: string; authorizationUrl: string }
export interface SiwcSignOutResult { revoked: boolean; email?: string }

/** One usage/rate-limit window bucket parsed from passive response headers. */
export interface UsageWindowBucket {
  usedPercent?: number
  windowMinutes?: number
  resetAfterSeconds?: number
  resetAt?: string
}

/** Passive non-secret rate-limit / usage-window header snapshot captured from `/v1/responses`. */
export interface UsageWindowSnapshot {
  capturedAt: string
  primary?: UsageWindowBucket
  secondary?: UsageWindowBucket
  /** Allowlisted non-secret headers matching x-codex-primary-*, x-codex-secondary-*, x-ratelimit-*. */
  headers: Record<string, string>
}

/** Safe RPC projection of a cached catalog row (explicitly excludes `raw` / `base_instructions`). */
export interface SafeCatalogModel {
  slug: string
  displayName: string
  contextWindow?: number
  maxContextWindow?: number
  efforts: string[]
  fastAvailable: boolean
  visibility?: string
}

/** Strictly allowlisted projection from `CatalogModel` to `SafeCatalogModel` (never leaks `raw`). */
export function toSafeCatalogModel(model: CatalogModel): SafeCatalogModel {
  const fastAvailable = Boolean(
    model.serviceTiers?.some(t => t.id === 'priority')
    && !(model.unsupportedServiceTiers?.includes('priority')),
  )
  return {
    slug: model.slug,
    displayName: model.displayName,
    ...(model.contextWindow !== undefined ? { contextWindow: model.contextWindow } : {}),
    ...(model.maxContextWindow !== undefined ? { maxContextWindow: model.maxContextWindow } : {}),
    efforts: Array.isArray(model.reasoningEfforts) ? [...model.reasoningEfforts] : [],
    fastAvailable,
    ...(model.visibility !== undefined ? { visibility: model.visibility } : {}),
  }
}

/** Public identity projection, with no credential material. */
export type SiwcAccountIdentity = NonNullable<SiwcAccountStatus['account']>
