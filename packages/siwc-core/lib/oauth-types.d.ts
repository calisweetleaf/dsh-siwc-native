/**
 * Host-free SIWC oauth/control-plane type contract (M9, patch 0027). SiwcEndpoints,
 * SiwcOverrides, LoginReporter, LoginOptions, LoginResult moved here from the host
 * oauth.ts. LoginOptions.store is the host-free SiwcAccountsStore contract (the concrete
 * store class stays host-side and satisfies it). The oauth FUNCTIONS (discovery, login,
 * refresh, logout, fetchModels) stay host-side; only their erased type contract moves.
 * Zero host imports, zero node:*.
 *
 * @module siwc-core/oauth-types
 */
import type { AccountRecord, SiwcAccountsStore } from './store-types.ts';
export interface SiwcEndpoints {
    authorizationEndpoint: string;
    tokenEndpoint: string;
    jwksUri: string;
    revocationEndpoint?: string;
}
/** Test/embedding seam: override endpoints and fetch. Production uses discovery. */
export interface SiwcOverrides {
    /** Controlled tests/embeddings may shorten, never lengthen, the network deadline. */
    httpTimeoutMs?: number;
    endpoints?: SiwcEndpoints;
    fetchFn?: typeof fetch;
}
/** Human-facing sink for sign-in progress. */
export interface LoginReporter {
    line(text: string): void;
    openUrl?(url: string): void;
    /** Token-free progress marker; the host records the last one reached. */
    stage?(stage: import('./account-types.ts').SiwcLoginStage): void;
}
export interface LoginOptions {
    store: SiwcAccountsStore;
    /** App name shown at first registration; use one name consistently across installs. */
    agentNameHint: string;
    /** Reauthorize this registered account instead of starting fresh. */
    clientId?: string;
    openBrowser?: boolean;
    reporter?: LoginReporter;
    signal?: AbortSignal;
    overrides?: SiwcOverrides;
}
/** The outcome of one completed sign-in. */
export interface LoginResult {
    account: AccountRecord;
    planGranted: boolean;
    firstRegistration: boolean;
}
