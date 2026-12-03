/**
 * Host-free SIWC store data contract (M9, patch 0027). The account record shapes
 * (AccountRecord, AccountsDocument, TokenSet, CatalogModel) and the SiwcAccountsStore
 * interface - the full public store contract the engine consumes - moved here from the
 * host store.ts. The concrete AccountsStore class (node:fs/crypto + vault platform) stays
 * host-side and `implements SiwcAccountsStore`; nothing external touches its host-bound
 * `platform` field, so the contract is host-free and node-free. Zero host imports.
 *
 * @module siwc-core/store-types
 */
import type { UsageTotals, UsageWindowSnapshot } from './account-types.ts';
/** One ChatGPT account's registration + credential record (official record shape). */
export interface AccountRecord {
    email?: string;
    name?: string;
    picture?: string;
    issuer: string;
    /** Validated ID-token subject; the account identity (with client_id). */
    subject: string;
    /** The issued `oaiapp_…` client id from the registration callback. */
    client_id: string;
    ext_agent_host_id: string;
    id_token?: string;
    access_token?: string;
    refresh_token?: string;
    token_type?: string;
    /** Access-token lifetime in seconds, as issued. */
    expires_in?: number;
    /** Absolute access-token expiry (epoch ms), computed at save time. */
    expires_at?: number;
    /** Earliest epoch ms the issuer allows the next refresh, normalized from `earliest_refresh_at`. */
    earliest_refresh_at?: number;
    /** Granted scopes from the latest token response. */
    scopes: string[];
    /** UTC timestamp of the latest token response. */
    saved_at: string;
    /** Last model catalog this account returned (slug + display name), for offline pickers. */
    models?: CatalogModel[];
    modelsEndpoint?: string;
    /** Epoch ms of the last successful catalog fetch (or 304 revalidation). */
    modelsFetchedAt?: number;
    /** The catalog response's ETag, replayed as If-None-Match on revalidation. */
    modelsEtag?: string;
    /** Provider-reported usage accumulated locally (a spend record, never a plan limit). */
    usage?: UsageTotals;
    /** Passive non-secret rate-limit / usage-window header snapshot captured from `/v1/responses`. */
    usageWindow?: UsageWindowSnapshot;
}
/** The accounts document. */
export interface AccountsDocument {
    version: 1;
    /** Client id of the account new requests use. */
    activeClientId?: string;
    /** Whether the one-time first-sign-in welcome has been shown. */
    welcomed?: boolean;
    accounts: Record<string, AccountRecord>;
}
/** Token fields replaced together on exchange/refresh (rotation is atomic). */
export interface TokenSet {
    access_token: string;
    refresh_token?: string;
    id_token?: string;
    token_type?: string;
    expires_in?: number;
    earliest_refresh_at?: number | string;
    scope?: string;
}
export interface CatalogServiceTier {
    id: string;
    name?: string;
    description?: string;
}
export interface CatalogModel {
    slug: string;
    displayName: string;
    reasoningEfforts?: string[];
    defaultReasoningEffort?: string;
    supportsReasoningSummary?: boolean;
    /** Disclosed default context window in tokens. */
    contextWindow?: number;
    /** Disclosed max context window in tokens — recorded catalog fact ONLY; never exposed in picker or resolveModel().context. */
    maxContextWindow?: number;
    /** Input modalities the listing advertised (a raw fact, not a serialization claim). */
    inputModalities?: string[];
    /** Whether the listing says the model supports the verbosity parameter. */
    supportsVerbosity?: boolean;
    /** The listing's default verbosity, when disclosed. */
    defaultVerbosity?: string;
    /** Disclosed model description. */
    description?: string;
    /** Per-effort descriptions keyed by Responses effort id. */
    effortDescriptions?: Record<string, string>;
    /** Disclosed service tiers (e.g. [{ id: 'priority', name, description }]). */
    serviceTiers?: CatalogServiceTier[];
    /** Catalog visibility (`'list'`, `'hide'`, etc.). */
    visibility?: string;
    /** The listing's picker priority, when disclosed. */
    priority?: number;
    /** Local-only list of service tiers rejected by HTTP 400 (`service_tier`) for this slug; preserved across catalog merges. */
    unsupportedServiceTiers?: string[];
    /** The untouched `/models` row — local-only, never sent over Typert RPC. */
    raw?: Record<string, unknown>;
}
/**
 * The host-free store contract: the full public surface of the host AccountsStore class
 * that the engine and control-plane consume, minus the host-bound `platform` field (never
 * accessed externally) and private members. The concrete class `implements` this; the
 * engine depends only on the contract, so it stays portable.
 */
export interface SiwcAccountsStore {
    readonly path: string;
    readonly hostPath: string;
    readDocument(): Promise<AccountsDocument>;
    modify<T>(fn: (doc: AccountsDocument) => Promise<T> | T): Promise<T>;
    transact<T>(fn: (doc: AccountsDocument) => Promise<{
        value: T;
        write: boolean;
    }>): Promise<T>;
    hostId(): Promise<string>;
    accounts(): Promise<AccountRecord[]>;
    account(clientId: string): Promise<AccountRecord | undefined>;
    active(): Promise<AccountRecord | undefined>;
    welcomed(): Promise<boolean>;
    markWelcomed(): Promise<void>;
    saveSignIn(record: AccountRecord): Promise<void>;
    saveRegistration(input: {
        client_id: string;
        ext_agent_host_id: string;
    }): Promise<void>;
    saveTokens(clientId: string, tokens: TokenSet): Promise<AccountRecord>;
    clearTokens(clientId: string): Promise<void>;
    remove(clientId: string): Promise<void>;
    setActive(clientId: string): Promise<void>;
    saveModels(identity: Pick<AccountRecord, 'client_id' | 'subject'>, endpoint: string, models: CatalogModel[], meta?: {
        fetchedAt?: number;
        etag?: string;
    }): Promise<void>;
    recordUsage(identity: Pick<AccountRecord, 'client_id' | 'subject'>, usage: {
        inputTokens?: number;
        outputTokens?: number;
        cacheReadTokens?: number;
        reasoningTokens?: number;
    }): Promise<void>;
    recordUsageWindow?(identity: Pick<AccountRecord, 'client_id' | 'subject'>, snapshot: UsageWindowSnapshot): Promise<void>;
}
