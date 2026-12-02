/**
 * DSH vault platform (M3, lane8 §5): the only module that resolves
 * `dsh-atomic-write` / `dsh-home-paths`. `AccountsStore` takes a `VaultPlatform`
 * by injection, so the store itself no longer couples to the host. The default
 * `dshVaultPlatform` prefers the DSH host packages when present (e.g. inside the
 * DSH runtime or workspace dev tree) and falls back cleanly to exact-parity Node
 * stdlib implementations when `lib/bin.js` or `lib/discover.js` runs standalone
 * inside a DSH profile where `@deepseek-ai/*` peers are not on disk.
 *
 * @module dsh-chatgpt-siwc/platform-dsh
 */
/**
 * The storage platform the accounts store depends on: default location,
 * cross-process writer lock, atomic write, and recognition of the platform's
 * lock-timeout error (so the store can raise STORE_LOCKED with recovery text).
 */
export interface VaultPlatform {
    defaultPath(): string;
    withLock<T>(file: string, op: () => Promise<T>, opts: {
        waitMs: number;
    }): Promise<T>;
    writeAtomic(file: string, text: string, opts: {
        mode: number;
        dirMode: number;
    }): Promise<void>;
    /** Recognise the platform's lock-timeout error so the store can raise STORE_LOCKED. */
    isLockTimeout(err: unknown): boolean;
}
/** The DSH-backed platform (with standalone Node stdlib fallback when DSH peers are absent). */
export declare const dshVaultPlatform: VaultPlatform;
