import type { SiwcAccountStatus, SiwcSignInStart, SiwcSignOutResult } from '../../account-types.ts';
import type { LoginOptions, LoginResult } from '../../oauth-types.ts';
import type { AccountRecord, SiwcAccountsStore } from '../../store-types.ts';
/** The real host mechanisms, injected by reference (no namesake copies). */
export interface SiwcSessionHost {
    store: () => SiwcAccountsStore;
    agentNameHint: () => string;
    auth: {
        login: (options: LoginOptions) => Promise<LoginResult>;
        logout: (store: SiwcAccountsStore) => Promise<SiwcSignOutResult>;
    };
    newId: () => string;
    emit: () => void;
    log: (level: 'info' | 'warn', text: string) => void;
    isSignedIn: (account: AccountRecord | undefined) => account is AccountRecord;
    planGranted: (account: AccountRecord | undefined) => boolean;
    doctorReport: (store: SiwcAccountsStore) => Promise<Record<string, unknown>>;
    refreshCatalog?: () => Promise<void>;
}
export declare class SiwcAccountSession {
    private readonly host;
    private attempt;
    private signingOut;
    constructor(host: SiwcSessionHost);
    getStatus(): Promise<SiwcAccountStatus>;
    refreshCatalog(): Promise<SiwcAccountStatus>;
    startSignIn(clientId?: string): Promise<SiwcSignInStart>;
    cancelSignIn(attemptId: string): Promise<SiwcAccountStatus>;
    signOut(): Promise<SiwcSignOutResult>;
    /** Token-free diagnostics (same report as `dsh-chatgpt-siwc doctor`). */
    diagnose(): Promise<Record<string, unknown>>;
    dispose(): Promise<void>;
    private publicAttempt;
}
