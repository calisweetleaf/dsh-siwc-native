/**
 * M7 core account session units (lane8 §1.3). These drive SiwcAccountSession
 * directly with a FAKE injected host (no Typert, no node:crypto, no real
 * oauth/doctor/store), pinning the attempt state machine: handoff redaction,
 * cancel/fail phases, the concurrency guards, sign-out/dispose aborts, and the
 * token-free status/diagnose projections. The host façade integration is pinned
 * separately by account-controller.test.ts (unchanged by M7).
 */
import { describe, expect, it, vi } from 'vitest'
import { SiwcAccountSession } from 'siwc-core/core/account/session'
import type { SiwcSessionHost } from 'siwc-core/core/account/session'
import { SiwcError } from 'siwc-core/errors'
import type { LoginOptions, LoginResult } from '../src/oauth.ts'
import type { AccountRecord, AccountsStore } from '../src/store.ts'

const handoff = 'https://auth.openai.com/authorize?response_type=code&code_challenge_method=S256&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback&id_token_hint=secret-hint'
const SCOPE = 'chatgpt.tokens.use.direct'
const tick = () => new Promise(resolve => setTimeout(resolve, 0))

function pendingLogin(options: LoginOptions): Promise<LoginResult> {
  options.reporter?.line(handoff)
  return new Promise((_, reject) => {
    const abort = () => reject(new Error('cancelled'))
    if (options.signal?.aborted) abort()
    else options.signal?.addEventListener('abort', abort, { once: true })
  })
}
function acct(over: Partial<AccountRecord> = {}): AccountRecord {
  return {
    issuer: 'https://auth.openai.com', subject: 'sub-1', client_id: 'client-1',
    ext_agent_host_id: 'host-1', scopes: [SCOPE], saved_at: '2026-01-01T00:00:00Z',
    access_token: 'at-1', refresh_token: 'rt-1', ...over,
  } as AccountRecord
}

function setup(initial: AccountRecord | undefined = acct(), over: Partial<SiwcSessionHost> = {}) {
  let current = initial
  const store = { active: async () => current, setCurrent: (a: AccountRecord | undefined) => { current = a } }
  let n = 0
  const host: SiwcSessionHost = {
    store: () => store as unknown as AccountsStore,
    agentNameHint: () => 'Test',
    auth: { login: pendingLogin, logout: async () => ({ revoked: false }) },
    newId: () => `id-${++n}`,
    emit: vi.fn(),
    log: vi.fn(),
    isSignedIn: (a): a is AccountRecord => a !== undefined && typeof a.access_token === 'string' && a.access_token.length > 0 && typeof a.refresh_token === 'string' && a.refresh_token.length > 0,
    planGranted: (a) => a !== undefined && a.scopes.includes(SCOPE),
    doctorReport: async () => ({ signedIn: true }),
    ...over,
  }
  return { session: new SiwcAccountSession(host), host, store }
}

describe('SiwcAccountSession sign-in attempt', () => {
  it('redacts the handoff hint and id_token_hint from the authorization URL', async () => {
    const { session } = setup()
    const start = await session.startSignIn()
    expect(start.id).toBe('id-1')
    expect(start.authorizationUrl).toContain('auth.openai.com')
    expect(start.authorizationUrl).not.toContain('secret-hint')
    expect(start.authorizationUrl).not.toContain('id_token_hint')
    await session.dispose()
  })
  it('settles a cancelled attempt with phase cancelled', async () => {
    const { session } = setup()
    const start = await session.startSignIn()
    const status = await session.cancelSignIn(start.id)
    expect(status.attempt?.phase).toBe('cancelled')
  })
  it('excludes a concurrent sign-in (LOGIN_IN_PROGRESS)', async () => {
    const { session } = setup()
    await session.startSignIn()
    await expect(session.startSignIn()).rejects.toMatchObject({ code: 'LOGIN_IN_PROGRESS' })
    await session.dispose()
  })
  it('records a failed attempt token-free with its machine code', async () => {
    const failing: SiwcSessionHost['auth'] = {
      login: opts => { opts.reporter?.line(handoff); return Promise.reject(new SiwcError('secret detail', 'TOKEN_EXCHANGE_FAILED')) },
      logout: async () => ({ revoked: false }),
    }
    const { session } = setup(acct(), { auth: failing })
    await session.startSignIn()
    await tick(); await tick()
    const attempt = (await session.getStatus()).attempt!
    expect(attempt.phase).toBe('failed')
    expect(attempt.code).toBe('TOKEN_EXCHANGE_FAILED')
    expect(attempt.error).toBe('TOKEN_EXCHANGE_FAILED: ChatGPT sign-in could not be completed. Try again.')
    expect(JSON.stringify(attempt)).not.toContain('secret detail')
  })
  it('rejects LOGIN_START_FAILED when no valid loopback handoff arrives', async () => {
    const bad: SiwcSessionHost['auth'] = {
      login: opts => { opts.reporter?.line('https://evil.example/authorize?response_type=code'); return Promise.reject(new Error('no loopback')) },
      logout: async () => ({ revoked: false }),
    }
    const { session } = setup(acct(), { auth: bad })
    await expect(session.startSignIn()).rejects.toMatchObject({ code: 'LOGIN_START_FAILED' })
  })
})

describe('SiwcAccountSession concurrency guards', () => {
  it('excludes sign-in and a second sign-out while logout mutates the account', async () => {
    let finish!: () => void
    const auth: SiwcSessionHost['auth'] = {
      login: pendingLogin,
      logout: async () => { await new Promise<void>(r => { finish = r }); return { revoked: false } },
    }
    const { session } = setup(acct(), { auth })
    const pending = session.signOut()
    await expect(session.startSignIn()).rejects.toMatchObject({ code: 'SIGN_OUT_IN_PROGRESS' })
    await expect(session.signOut()).rejects.toMatchObject({ code: 'SIGN_OUT_IN_PROGRESS' })
    finish()
    await pending
    expect((await session.startSignIn()).authorizationUrl).toContain('auth.openai.com')
    await session.dispose()
  })
  it('sign-out aborts a running attempt, logs out, and emits adapters-updated', async () => {
    const { session, host } = setup()
    await session.startSignIn()
    const result = await session.signOut()
    expect(result).toEqual({ revoked: false })
    expect((await session.getStatus()).attempt?.phase).toBe('cancelled')
    expect(host.emit).toHaveBeenCalled()
  })
  it('dispose aborts a running attempt and logs the cancellation', async () => {
    const { session, host } = setup()
    await session.startSignIn()
    await session.dispose()
    expect((await session.getStatus()).attempt?.phase).toBe('cancelled')
    expect(host.log).toHaveBeenCalledWith('warn', expect.stringContaining('plugin unloading during sign-in'))
  })
})

describe('SiwcAccountSession projections', () => {
  it('getStatus is token-free and discloses the local spend meter', async () => {
    const usage = { requests: 1, inputTokens: 60, cacheReadTokens: 40, outputTokens: 20, reasoningTokens: 8, since: '2026-12-02T00:00:00.000Z', lastAt: '2026-12-02T01:00:00.000Z' }
    const { session } = setup(acct({ usage }))
    const status = await session.getStatus()
    expect(status.signedIn).toBe(true)
    expect(status.account?.usage).toMatchObject({ requests: 1, inputTokens: 60, cacheReadTokens: 40 })
    expect(status.account?.planGranted).toBe(true)
    const wire = JSON.stringify(status)
    expect(wire).not.toContain('at-1')
    expect(wire).not.toContain('rt-1')
  })
  it('getStatus signed-out yields no account block', async () => {
    const { session, store } = setup()
    store.setCurrent(undefined)
    const status = await session.getStatus()
    expect(status.signedIn).toBe(false)
    expect(status.account).toBeUndefined()
  })
  it('diagnose merges the doctor report with a null attempt when idle', async () => {
    const { session } = setup()
    expect(await session.diagnose()).toEqual({ signedIn: true, attempt: null })
  })
})


describe('SiwcAccountSession catalog/usageWindow projection & refreshCatalog (D7)', () => {
  it('projects SafeCatalogModel (without raw) and usageWindow gated on planGranted', async () => {
    const models = [{
      slug: 'gpt-6.2',
      displayName: 'GPT 6.2',
      contextWindow: 272000,
      maxContextWindow: 872000,
      reasoningEfforts: ['low', 'high'],
      serviceTiers: [{ id: 'priority' }],
      unsupportedServiceTiers: ['priority'],
      visibility: 'list',
      raw: { slug: 'gpt-6.2', base_instructions: 'PRIVATE_RAW_PROMPT' },
    }]
    const usageWindow = {
      capturedAt: '2026-12-02T00:00:00.000Z',
      primary: { usedPercent: 30, windowMinutes: 300 },
      headers: { 'x-codex-primary-used-percent': '30' },
    }
    const { session } = setup(acct({ models, modelsFetchedAt: 1_730_000_000_000, usageWindow }))
    const status = await session.getStatus()
    expect(status.account?.catalog).toEqual([{
      slug: 'gpt-6.2',
      displayName: 'GPT 6.2',
      contextWindow: 272000,
      maxContextWindow: 872000,
      efforts: ['low', 'high'],
      fastAvailable: false,
      visibility: 'list',
    }])
    expect(status.account?.catalogUpdatedAt).toBe(new Date(1_730_000_000_000).toISOString())
    expect(status.account?.usageWindow).toEqual(usageWindow)
    expect(JSON.stringify(status)).not.toContain('PRIVATE_RAW_PROMPT')
    expect(JSON.stringify(status)).not.toContain('base_instructions')

    // Without plan grant, catalog & catalogUpdatedAt are omitted
    const { session: noPlan } = setup(acct({ scopes: ['openid'], models, modelsFetchedAt: 1_730_000_000_000 }))
    const noPlanStatus = await noPlan.getStatus()
    expect(noPlanStatus.account?.catalog).toBeUndefined()
    expect(noPlanStatus.account?.catalogUpdatedAt).toBeUndefined()
    expect(noPlanStatus.account?.usageWindow).toBeNull()
  })

  it('refreshCatalog delegates to host.refreshCatalog when provided and degrades cleanly when omitted', async () => {
    const refreshMock = vi.fn(async () => {})
    const { session } = setup(acct(), { refreshCatalog: refreshMock })
    await session.refreshCatalog()
    expect(refreshMock).toHaveBeenCalledOnce()

    const { session: omitted } = setup(acct())
    const status = await omitted.refreshCatalog()
    expect(status.signedIn).toBe(true)
  })
})
