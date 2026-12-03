import type { Context } from '@deepseek-ai/cordis';
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import type { LoginOptions, LoginResult } from './oauth.ts';
import type { SiwcAccountStatus, SiwcSignInStart, SiwcSignOutResult } from 'siwc-core/account-types';
import { AccountsStore } from './store.ts';
import type { CatalogModel, SiwcAccountsStore } from './store.ts';
export interface SiwcAccountControllerOptions {
    store: () => AccountsStore;
    agentNameHint: () => string;
    apiBaseUrl?: () => string | undefined;
    refreshCatalog?: () => Promise<CatalogModel[]>;
    auth?: {
        login: (options: LoginOptions) => Promise<LoginResult>;
        logout: (store: SiwcAccountsStore) => Promise<SiwcSignOutResult>;
    };
}
export declare class SiwcAccountController extends TypertRemoteService {
    private readonly session;
    constructor(ctx: Context, options: SiwcAccountControllerOptions);
    getStatus(): Promise<SiwcAccountStatus>;
    refreshCatalog(): Promise<SiwcAccountStatus>;
    startSignIn(clientId?: string): Promise<SiwcSignInStart>;
    cancelSignIn(attemptId: string): Promise<SiwcAccountStatus>;
    signOut(): Promise<SiwcSignOutResult>;
    /** Token-free diagnostics (same report as `dsh-chatgpt-siwc doctor`). */
    diagnose(): Promise<Record<string, unknown>>;
    dispose(): Promise<void>;
    private log;
}
