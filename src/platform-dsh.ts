/**
 * DSH vault platform (M3, lane8 §5): the only module that imports
 * `dsh-atomic-write` / `dsh-home-paths`. `AccountsStore` takes a `VaultPlatform`
 * by injection, so the store itself no longer couples to the host. The default
 * `dshVaultPlatform` keeps the *same* cross-process lock file and the same atomic
 * write as before, so the rotating-refresh-token guarantee is unchanged and the
 * constructor signature stays compatible. A non-DSH host injects its own platform.
 *
 * @module dsh-chatgpt-siwc/platform-dsh
 */

import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'

/**
 * The storage platform the accounts store depends on: default location,
 * cross-process writer lock, atomic write, and recognition of the platform's
 * lock-timeout error (so the store can raise STORE_LOCKED with recovery text).
 */
export interface VaultPlatform {
  defaultPath(): string
  withLock<T>(file: string, op: () => Promise<T>, opts: { waitMs: number }): Promise<T>
  writeAtomic(file: string, text: string, opts: { mode: number; dirMode: number }): Promise<void>
  /** Recognise the platform's lock-timeout error so the store can raise STORE_LOCKED. */
  isLockTimeout(err: unknown): boolean
}

/** The DSH-backed platform: identical lock and atomic-write calls to pre-M3 store.ts. */
export const dshVaultPlatform: VaultPlatform = {
  defaultPath: () => dshHomePath('chatgpt-siwc', 'accounts.json'),
  withLock<T>(file: string, op: () => Promise<T>, opts: { waitMs: number }): Promise<T> {
    return withFileLock(file, op, opts)
  },
  writeAtomic: (file, text, opts) => writeFileAtomic(file, text, opts),
  isLockTimeout: (err) => err instanceof Error
    && err.message.startsWith('atomic-write: timed out waiting for the writer lock at '),
}
