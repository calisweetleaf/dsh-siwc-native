import type { AccountRecord, SiwcAccountsStore, CatalogModel } from '../../store-types.ts';
import type { SiwcOverrides } from '../../oauth-types.ts';
/** The real host/store/oauth mechanisms, injected by reference (no namesake copies). */
export interface SiwcClientHost {
    ensureAccessToken: (store: SiwcAccountsStore, options?: {
        clientId?: string;
        forceRefresh?: boolean;
        overrides?: SiwcOverrides;
    }) => Promise<{
        account: AccountRecord;
        accessToken: string;
    }>;
    fetchModels: (accessToken: string, overrides?: SiwcOverrides & {
        apiBaseUrl?: string;
        signal?: AbortSignal;
        etag?: string;
    }) => Promise<{
        models: CatalogModel[];
        etag?: string;
        notModified: boolean;
    }>;
    modelCatalogEndpoint: (base?: string) => string;
    isSignedIn: (account: AccountRecord | undefined) => account is AccountRecord;
    planGranted: (account: AccountRecord | undefined) => boolean;
    attributionHeaders: () => Record<string, string>;
    isContextWindowExceeded: (detail: string) => boolean;
    isQuotaExceeded: (detail: string) => boolean;
    contextWindowExceededCode: string;
    quotaExceededCode: string;
}
/** One user-declared metadata correction (structurally the adapter's ModelOverride). */
export interface SiwcModelOverride {
    contextWindow?: number;
    efforts?: string[];
}
export interface SiwcClientOptions {
    host: SiwcClientHost;
    store: () => SiwcAccountsStore;
    apiBaseUrl: () => string;
    defaultEffort: () => string | undefined;
    modelOverrides: () => Record<string, SiwcModelOverride>;
    contextBudget?: () => number | undefined;
    includeHiddenModels?: () => boolean;
    fetchFn: typeof fetch;
}
/** A classified admission failure; the host maps it to its own error type (no cause). */
export interface SiwcAdmissionFailure {
    message: string;
    code: string;
    status?: number;
    requestId?: string;
    retryAfterMs?: number;
}
/** Resolved model data; the host brands/maps it into its own resolved-model type. */
export interface SiwcResolvedModelData {
    row: CatalogModel | undefined;
    contextWindow: number | undefined;
    levels: string[];
    configured: string | undefined;
}
export declare class SiwcClient {
    private readonly host;
    private readonly options;
    private readonly catalogSeeds;
    private readonly catalogRefresh;
    constructor(options: SiwcClientOptions);
    private get store();
    private overrides;
    /** The auth gate: a fresh plan token for the active account (host ensureAccessToken). */
    authenticate(options?: {
        forceRefresh?: boolean;
    }): Promise<{
        account: AccountRecord;
        accessToken: string;
    }>;
    cachedCatalog(account: AccountRecord | undefined, base: string): CatalogModel[] | undefined;
    private rebuildCatalog;
    /** Warm catalog data (no provider mapping): bootstrap once, revalidate stale behind last-good. */
    listModels(): Promise<CatalogModel[]>;
    /** An explicit discovery request rebuilds the current account's index. */
    refreshModels(signal?: AbortSignal): Promise<CatalogModel[]>;
    /**
     * Revalidate a stale catalog off the request path. Single-flighted per
     * account/origin; the timer is unref'd (Node-only, guarded for portable hosts)
     * so a pending refresh never holds the process open, and a failed refresh
     * silently keeps the last good rows.
     */
    private backgroundRefresh;
    /** resolveModel DATA: catalog fact first, then a validated override, then unknown. */
    resolveModelData(slug: string): Promise<SiwcResolvedModelData>;
    /** Request headers/init: bearer + content-type + injected attribution + session affinity hint. */
    buildRequestInit(body: {
        prompt_cache_key?: string;
    }, accessToken: string, signal?: AbortSignal): RequestInit;
    /**
     * Classify a non-2xx admission response. Branch order is load-bearing:
     * subscription -> context-window -> quota -> 401 -> 429 -> generic. A 429
     * carrying quota wording is QUOTA (no retryAfterMs); subscription errors carry
     * status only (no requestId). The host maps the descriptor to its error type.
     */
    admissionFailure(response: Response): Promise<SiwcAdmissionFailure>;
}
