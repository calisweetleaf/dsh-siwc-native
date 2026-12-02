/**
 * M3 platform-injection test (lane8 §5): AccountsStore delegates its writer lock,
 * atomic write, and lock-timeout recognition to an injected VaultPlatform. A fake
 * platform proves the seam without the DSH host; the default platform keeps the
 * pre-M3 behaviour (same default path, same lock-timeout message).
 */
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AccountsStore, defaultStorePath } from '../src/store.ts'
import { dshVaultPlatform, type VaultPlatform } from '../src/platform-dsh.ts'
import { SiwcError } from 'siwc-core/errors'

describe('M3 vault platform injection', () => {
  it('delegates the writer lock and atomic write to the injected platform', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'siwc-vault-'))
    const path = join(dir, 'accounts.json')
    const calls: string[] = []
    const fake: VaultPlatform = {
      defaultPath: () => path,
      async withLock(file, op, opts) { calls.push(`lock:${file}:${opts.waitMs}`); return op() },
      async writeAtomic(file, text, opts) {
        calls.push(`write:${file}:${opts.mode}:${opts.dirMode}`)
        await mkdir(dirname(file), { recursive: true })
        await writeFile(file, text, { mode: opts.mode })
      },
      isLockTimeout: () => false,
    }
    try {
      const store = new AccountsStore(path, fake)
      await store.markWelcomed()
      expect(await store.welcomed()).toBe(true)
      expect(calls.some(call => call.startsWith(`lock:${path}:`))).toBe(true)
      // 0o600 = 384, 0o700 = 448: the store still stamps the private modes.
      expect(calls).toContain(`write:${path}:384:448`)
      expect(JSON.parse(await readFile(path, 'utf8')).welcomed).toBe(true)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it('raises STORE_LOCKED through the platform isLockTimeout hook', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'siwc-vault-'))
    const path = join(dir, 'accounts.json')
    const timeout = new Error('fake platform lock timeout')
    const fake: VaultPlatform = {
      defaultPath: () => path,
      async withLock() { throw timeout },
      async writeAtomic() { throw new Error('write must not run when the lock fails') },
      isLockTimeout: (err) => err === timeout,
    }
    try {
      const store = new AccountsStore(path, fake)
      const error = await store.markWelcomed().catch(value => value)
      expect(error).toBeInstanceOf(SiwcError)
      expect(error.code).toBe('STORE_LOCKED')
    } finally { await rm(dir, { recursive: true, force: true }) }
  })

  it('defaults to the DSH platform, keeping defaultStorePath and the lock-timeout message', () => {
    expect(defaultStorePath()).toBe(dshVaultPlatform.defaultPath())
    expect(dshVaultPlatform.isLockTimeout(new Error('atomic-write: timed out waiting for the writer lock at /x.lock'))).toBe(true)
    expect(dshVaultPlatform.isLockTimeout(new Error('something else'))).toBe(false)
    expect(new AccountsStore().platform).toBe(dshVaultPlatform)
  })
})
