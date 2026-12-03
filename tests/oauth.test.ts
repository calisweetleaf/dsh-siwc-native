/**
 * The OAuth client against fake endpoints and a real loopback listener: the
 * authorization URL contract, the held callback page, token exchange and
 * verification, refresh rotation and refusal, revocation, and discovery.
 * No test touches a real OpenAI endpoint or account.
 */
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { CALLBACK_DEADLINE_MS, FALLBACK_ENDPOINTS, ISSUER, RESOURCE } from 'siwc-core/constants'
import { discoverEndpoints, fetchModels, login, logout, refreshAccount } from '../src/oauth.ts'
import type { LoginReporter, SiwcEndpoints } from '../src/oauth.ts'
import { AccountsStore, applyTokens, isSignedIn, planGranted } from '../src/store.ts'
import { createJwtHarness, jsonResponse } from './support.ts'
import { accountRecord, tempStore } from './store-fixture.ts'

const harness = createJwtHarness()

const ENDPOINTS: SiwcEndpoints = {
  authorizationEndpoint: 'https://auth.test/authorize',
  tokenEndpoint: 'https://auth.test/token',
  jwksUri: 'https://auth.test/jwks',
  revocationEndpoint: 'https://auth.test/revoke',
}

/** Capture the authorize URL login prints, so the test can act as the browser. */
function urlCapture(): { url: Promise<URL>; reporter: LoginReporter; lines: string[] } {
  let resolveUrl: (url: URL) => void
  const url = new Promise<URL>((resolve) => { resolveUrl = resolve })
  const lines: string[] = []
  const reporter: LoginReporter = {
    line: (text: string) => {
      lines.push(text)
      if (text.startsWith(ENDPOINTS.authorizationEndpoint)) resolveUrl(new URL(text))
    },
  }
  return { url, reporter, lines }
}

/** The faked OpenAI side: token, JWKS, and revocation endpoints. */
function fakeProvider(options: {
  tokenStatus?: number
  tokenError?: string
  subject?: string
  failRevoke?: boolean
} = {}) {
  const seen = {
    token: undefined as Record<string, string> | undefined,
    revocation: undefined as Record<string, string> | undefined,
    revokeCalls: 0,
  }
  let nonce = 'unset'
  const fetchFn: typeof fetch = async (input, init) => {
    const url = String(input)
    if (url === ENDPOINTS.tokenEndpoint) {
      seen.token = Object.fromEntries(new URLSearchParams(String(init?.body)))
      if (options.tokenStatus !== undefined) {
        return jsonResponse({ error: options.tokenError ?? 'server_error', error_description: 'nope' }, options.tokenStatus)
      }
      return jsonResponse({
        access_token: 'at-1',
        refresh_token: 'rt-1',
        id_token: harness.signToken({
          iss: ISSUER,
          aud: seen.token.client_id ?? 'oaiapp_issued',
          sub: options.subject ?? 'user-1',
          email: 'user@example.com',
          exp: Math.floor(Date.now() / 1000) + 600,
          nonce,
        }),
        token_type: 'bearer',
        expires_in: 3600,
        scope: 'openid offline_access chatgpt.tokens.use.direct',
      })
    }
    if (url === ENDPOINTS.jwksUri) return jsonResponse(harness.jwksFor('test-kid'))
    if (url === ENDPOINTS.revocationEndpoint) {
      seen.revocation = Object.fromEntries(new URLSearchParams(String(init?.body)))
      seen.revokeCalls += 1
      return options.failRevoke === true ? new Response(null, { status: 500 }) : new Response(null, { status: 200 })
    }
    throw new Error(`fake provider: unexpected fetch ${url}`)
  }
  return { seen, fetchFn, setNonce: (value: string) => { nonce = value } }
}

/** The loopback callback URL the authorize redirect names. */
const callbackUrlOf = (authUrl: URL): string => authUrl.searchParams.get('redirect_uri')!

/** Drive one sign-in: start it, act as the browser, and read the held page. */
async function runLogin(
  store: AccountsStore,
  provider: ReturnType<typeof fakeProvider>,
  options: { clientId?: string; acceptLanguage?: string } = {},
): Promise<{ result: Awaited<ReturnType<typeof login>>; page: string; authUrl: URL }> {
  const capture = urlCapture()
  const loginPromise = login({
    store,
    agentNameHint: 'Test Agent',
    ...(options.clientId === undefined ? {} : { clientId: options.clientId }),
    openBrowser: false,
    reporter: capture.reporter,
    overrides: { endpoints: ENDPOINTS, fetchFn: provider.fetchFn },
  })
  const authUrl = await capture.url
  provider.setNonce(authUrl.searchParams.get('nonce') ?? 'unset')
  // Attach the settlement before awaiting the held page, so a login that
  // rejects while the page is still in flight is never briefly unhandled.
  const settled = loginPromise.then(
    (result) => ({ ok: true as const, result }),
    (error) => ({ ok: false as const, error }),
  )
  const page = await fetch(
    `${callbackUrlOf(authUrl)}?code=code-1&state=${authUrl.searchParams.get('state')}`
    + `&client_id=oaiapp_issued&scope=${encodeURIComponent('openid chatgpt.tokens.use.direct')}`,
    options.acceptLanguage === undefined ? undefined : { headers: { 'accept-language': options.acceptLanguage } },
  )
  const outcome = await settled
  if (!outcome.ok) throw outcome.error
  const result = outcome.result
  return { result, page: await page.text(), authUrl }
}

describe('login (zh)', () => {
  it('serves the held outcome page in Chinese for a zh browser', async () => {
    const store = tempStore()
    const provider = fakeProvider()
    const { page } = await runLogin(store, provider, { acceptLanguage: 'zh-CN,zh;q=0.9,en;q=0.8' })
    expect(page).toContain('<html lang="zh-CN">')
    expect(page).toContain('登录成功')
  })
  it('ignores a wrong-state callback, keeps listening, then completes in Chinese', async () => {
    const store = tempStore()
    const provider = fakeProvider()
    const capture = urlCapture()
    const loginPromise = login({ store, agentNameHint: 'T', openBrowser: false, reporter: capture.reporter, overrides: { endpoints: ENDPOINTS, fetchFn: provider.fetchFn } })
    const authUrl = await capture.url
    provider.setNonce(authUrl.searchParams.get('nonce') ?? 'unset')
    const settled = loginPromise.then(
      (result) => ({ ok: true as const, result }),
      (error) => ({ ok: false as const, error }),
    )
    // A mismatched state renders the localized notice but does NOT settle.
    const wrong = await fetch(`${callbackUrlOf(authUrl)}?code=c&state=wrong`, { headers: { 'accept-language': 'zh-CN' } })
    const wrongHtml = await wrong.text()
    expect(wrong.status).toBe(400)
    expect(wrongHtml).toContain('<html lang="zh-CN">')
    expect(wrongHtml).toContain('登录回调的 state 与本次尝试不匹配')
    // The legitimate callback still completes the same attempt, in Chinese.
    const page = await fetch(
      `${callbackUrlOf(authUrl)}?code=code-1&state=${authUrl.searchParams.get('state')}`
      + `&client_id=oaiapp_issued&scope=${encodeURIComponent('openid chatgpt.tokens.use.direct')}`,
      { headers: { 'accept-language': 'zh-CN,zh;q=0.9' } },
    )
    const outcome = await settled
    expect(outcome.ok).toBe(true)
    const html = await page.text()
    expect(html).toContain('<html lang="zh-CN">')
    expect(html).toContain('登录成功')
  })
})

describe('login', () => {
  it('signs in end to end: authorize URL contract, held outcome page, validated record', async () => {
    const store = tempStore()
    const provider = fakeProvider()
    const { result, page, authUrl } = await runLogin(store, provider)

    // The authorization URL this flow builds.
    expect(authUrl.searchParams.get('client_id')).toBe('dynamic_agent_client')
    expect(authUrl.searchParams.get('agent_name_hint')).toBe('Test Agent')
    expect(authUrl.searchParams.get('response_type')).toBe('code')
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256')
    expect(authUrl.searchParams.get('resource')).toBe(RESOURCE)
    expect(authUrl.searchParams.get('scope')).toContain('chatgpt.tokens.use.direct')
    expect(authUrl.searchParams.get('ext_agent_host_id')).toMatch(/^urn:uuid:/)
    expect(authUrl.searchParams.get('redirect_uri')).toBe(`http://127.0.0.1:${new URL(authUrl.searchParams.get('redirect_uri')!).port}/auth/callback`)

    // The held callback page renders the validated outcome.
    expect(page).toContain("You're signed in")
    expect(page).toContain('user@example.com')
    expect(page).toContain('per-app cap')
    expect(result.firstRegistration).toBe(true)
    expect(result.planGranted).toBe(true)

    // The exchange carried PKCE and the resource.
    expect(provider.seen.token).toMatchObject({
      grant_type: 'authorization_code',
      client_id: 'oaiapp_issued',
      code: 'code-1',
      redirect_uri: authUrl.searchParams.get('redirect_uri')!,
      resource: RESOURCE,
    })
    expect(provider.seen.token!.code_verifier).toBeDefined()
    expect(authUrl.searchParams.get('code_challenge')).toBe(
      createHash('sha256').update(provider.seen.token!.code_verifier!).digest('base64url'))

    // The stored account.
    const saved = await store.account('oaiapp_issued')
    expect(saved).toBeDefined()
    expect(isSignedIn(saved)).toBe(true)
    expect(planGranted(saved)).toBe(true)
    expect(saved!.email).toBe('user@example.com')
    expect(saved!.ext_agent_host_id).toMatch(/^urn:uuid:/)
    expect(await store.welcomed()).toBe(true)
  })

  it('reauthorizes the same registration and shows the first-time hint only once', async () => {
    const store = tempStore()
    const provider = fakeProvider()
    const first = await runLogin(store, provider)
    expect(first.page).toContain('per-app cap')

    const second = await runLogin(store, provider, { clientId: 'oaiapp_issued' })
    expect(second.authUrl.searchParams.get('client_id')).toBe('oaiapp_issued')
    expect(second.authUrl.searchParams.get('agent_name_hint')).toBeNull()
    expect(second.authUrl.searchParams.get('login_hint')).toBe('user@example.com')
    expect(second.result.firstRegistration).toBe(false)
    expect(second.result.planGranted).toBe(true)
    expect(second.page).toContain("You're signed in")
    expect(second.page).not.toContain('per-app cap')
  })

  it('does not print the stored ID token in the reauthorization URL', async () => {
    const store = tempStore()
    const provider = fakeProvider()
    await runLogin(store, provider)
    const stored = await store.account('oaiapp_issued')
    expect(stored?.id_token).toBeDefined()

    const capture = urlCapture()
    const loginPromise = login({
      store,
      agentNameHint: 'Test Agent',
      clientId: 'oaiapp_issued',
      openBrowser: false,
      reporter: capture.reporter,
      overrides: { endpoints: ENDPOINTS, fetchFn: provider.fetchFn },
    })
    const authUrl = await capture.url
    expect(capture.lines.join('\n')).not.toContain(stored!.id_token!)
    expect(capture.lines.join('\n')).not.toContain('id_token_hint')
    const settled = loginPromise.then(
      () => ({ ok: true as const }),
      (error) => ({ ok: false as const, error }),
    )
    const response = await fetch(
      `${callbackUrlOf(authUrl)}?error=access_denied&state=${authUrl.searchParams.get('state')}`,
    )
    expect(response.status).toBe(400)
    await expect(settled).resolves.toMatchObject({ ok: false, error: { code: 'AUTHORIZATION_FAILED' } })
  })

  it('keeps id_token_hint out of the browser-opened URL (argv handoff)', async () => {
    const store = tempStore()
    const provider = fakeProvider()
    await runLogin(store, provider)
    const stored = await store.account('oaiapp_issued')
    expect(stored?.id_token).toBeDefined()

    const capture = urlCapture()
    const opened: string[] = []
    const reporter: LoginReporter = { ...capture.reporter, openUrl: (url: string) => { opened.push(url) } }
    const loginPromise = login({
      store,
      agentNameHint: 'Test Agent',
      clientId: 'oaiapp_issued',
      reporter,
      overrides: { endpoints: ENDPOINTS, fetchFn: provider.fetchFn },
    })
    const authUrl = await capture.url
    // The browser handoff carries no id_token_hint and no stored ID token,
    // but keeps the non-secret login_hint for account pre-selection.
    expect(opened).toHaveLength(1)
    expect(opened[0]).not.toContain('id_token_hint')
    expect(opened[0]).not.toContain(stored!.id_token!)
    expect(new URL(opened[0]).searchParams.get('login_hint')).toBe('user@example.com')
    const settled = loginPromise.then(
      () => ({ ok: true as const }),
      (error) => ({ ok: false as const, error }),
    )
    const response = await fetch(`${callbackUrlOf(authUrl)}?error=access_denied&state=${authUrl.searchParams.get('state')}`)
    expect(response.status).toBe(400)
    await expect(settled).resolves.toMatchObject({ ok: false, error: { code: 'AUTHORIZATION_FAILED' } })
  })

  it('refuses a reauthorization whose identity does not match', async () => {
    const store = tempStore()
    const provider = fakeProvider()
    await runLogin(store, provider)
    const other = fakeProvider({ subject: 'user-2' })
    await expect(runLogin(store, other, { clientId: 'oaiapp_issued' }))
      .rejects.toMatchObject({ code: 'IDENTITY_MISMATCH' })
  })

  it('ignores a wrong-state callback and keeps listening for the real one', async () => {
    const store = tempStore()
    const provider = fakeProvider()
    const capture = urlCapture()
    const loginPromise = login({
      store,
      agentNameHint: 'Test Agent',
      openBrowser: false,
      reporter: capture.reporter,
      overrides: { endpoints: ENDPOINTS, fetchFn: provider.fetchFn },
    })
    const authUrl = await capture.url
    provider.setNonce(authUrl.searchParams.get('nonce') ?? 'unset')
    const settled = loginPromise.then(
      (result) => ({ ok: true as const, result }),
      (error) => ({ ok: false as const, error }),
    )
    // A foreign state is rejected at the page level but never settles login.
    const wrong = await fetch(`${callbackUrlOf(authUrl)}?code=c&state=wrong`)
    expect(wrong.status).toBe(400)
    expect(await wrong.text()).toContain("Sign-in didn't complete")
    // Still listening: the genuine callback completes the attempt.
    const page = await fetch(
      `${callbackUrlOf(authUrl)}?code=code-1&state=${authUrl.searchParams.get('state')}`
      + `&client_id=oaiapp_issued&scope=${encodeURIComponent('openid chatgpt.tokens.use.direct')}`,
    )
    const outcome = await settled
    expect(outcome.ok).toBe(true)
    expect(await page.text()).toContain("You're signed in")
    expect(isSignedIn(await store.account('oaiapp_issued'))).toBe(true)
  })

  it('times out when the browser never returns to the callback listener', async () => {
    vi.useFakeTimers()
    try {
      const capture = urlCapture()
      const loginPromise = login({
        store: tempStore(),
        agentNameHint: 'Test Agent',
        openBrowser: false,
        reporter: capture.reporter,
        overrides: { endpoints: ENDPOINTS, fetchFn: vi.fn() },
      })
      await capture.url
      const settled = loginPromise.then(
        () => ({ ok: true as const }),
        (error) => ({ ok: false as const, error }),
      )
      await vi.advanceTimersByTimeAsync(CALLBACK_DEADLINE_MS)
      await expect(settled).resolves.toMatchObject({ ok: false, error: { code: 'CALLBACK_TIMEOUT' } })
    } finally {
      vi.useRealTimers()
    }
  })

  it('removes the caller abort listener after cancellation', async () => {
    const capture = urlCapture()
    const controller = new AbortController()
    const removeListener = vi.spyOn(controller.signal, 'removeEventListener')
    const loginPromise = login({
      store: tempStore(),
      agentNameHint: 'Test Agent',
      openBrowser: false,
      reporter: capture.reporter,
      signal: controller.signal,
      overrides: { endpoints: ENDPOINTS, fetchFn: vi.fn() },
    })
    await capture.url
    const settled = loginPromise.then(
      () => ({ ok: true as const }),
      (error) => ({ ok: false as const, error }),
    )
    controller.abort()
    await expect(settled).resolves.toMatchObject({ ok: false, error: { code: 'ABORTED' } })
    expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function))
  })

  it('treats access_denied as plan usage not granted', async () => {
    const store = tempStore()
    const capture = urlCapture()
    const loginPromise = login({
      store,
      agentNameHint: 'Test Agent',
      openBrowser: false,
      reporter: capture.reporter,
      overrides: { endpoints: ENDPOINTS, fetchFn: vi.fn() },
    })
    const authUrl = await capture.url
    const loginRejection = expect(loginPromise).rejects.toMatchObject({
      code: 'AUTHORIZATION_FAILED',
      message: expect.stringContaining('plan usage was not granted at sign-in'),
    })
    const response = await fetch(
      `${callbackUrlOf(authUrl)}?error=access_denied&state=${authUrl.searchParams.get('state')}`,
    )
    expect(response.status).toBe(400)
    await loginRejection
  })

  it('renders the failure into the held page when the exchange is refused', async () => {
    const store = tempStore()
    const provider = fakeProvider({ tokenStatus: 400 })
    const capture = urlCapture()
    const loginPromise = login({
      store,
      agentNameHint: 'Test Agent',
      openBrowser: false,
      reporter: capture.reporter,
      overrides: { endpoints: ENDPOINTS, fetchFn: provider.fetchFn },
    })
    const authUrl = await capture.url
    provider.setNonce(authUrl.searchParams.get('nonce') ?? 'unset')
    const loginExpectation = expect(loginPromise).rejects.toMatchObject({ code: 'server_error' })
    const page = await fetch(
      `${callbackUrlOf(authUrl)}?code=code-1&state=${authUrl.searchParams.get('state')}`
      + `&client_id=oaiapp_issued`,
    )
    await loginExpectation
    expect(page.status).toBe(400)
    expect(await page.text()).toContain('token endpoint refused the request: nope')
  })
})

describe('refreshAccount', () => {
  it('replaces the token set atomically when the access token is stale', async () => {
    const store = tempStore()
    await store.saveSignIn(accountRecord({ expiresIn: -10, subject: 'user-1' }))
    const provider = fakeProvider()
    const account = await refreshAccount(store, 'oaiapp_test', { endpoints: ENDPOINTS, fetchFn: provider.fetchFn })
    expect(account.access_token).toBe('at-1')
    expect(account.refresh_token).toBe('rt-1')
    expect(provider.seen.token).toMatchObject({
      grant_type: 'refresh_token',
      client_id: 'oaiapp_test',
      refresh_token: 'rt-1',
      resource: RESOURCE,
    })
    const saved = await store.account('oaiapp_test')
    expect(saved!.access_token).toBe('at-1')
    expect(saved!.refresh_token).toBe('rt-1')
  })

  it('ends the renewable session when the refresh token is refused', async () => {
    const store = tempStore()
    await store.saveSignIn(accountRecord({ expiresIn: -10 }))
    const provider = fakeProvider({ tokenStatus: 400, tokenError: 'invalid_grant' })
    await expect(refreshAccount(store, 'oaiapp_test', { endpoints: ENDPOINTS, fetchFn: provider.fetchFn }))
      .rejects.toMatchObject({ code: 'REAUTH_REQUIRED' })
    const saved = await store.account('oaiapp_test')
    expect(isSignedIn(saved)).toBe(false)
    expect(saved!.client_id).toBe('oaiapp_test')
  })

  for (const code of ['invalid_token', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused']) {
    it(`ends the renewable session on the documented terminal code ${code}`, async () => {
      const store = tempStore()
      await store.saveSignIn(accountRecord({ expiresIn: -10 }))
      const provider = fakeProvider({ tokenStatus: 400, tokenError: code })
      await expect(refreshAccount(store, 'oaiapp_test', { endpoints: ENDPOINTS, fetchFn: provider.fetchFn }))
        .rejects.toMatchObject({ code: 'REAUTH_REQUIRED' })
      const saved = await store.account('oaiapp_test')
      expect(isSignedIn(saved)).toBe(false)
      expect(saved!.client_id).toBe('oaiapp_test')
    })
  }

  it('leaves the stored set intact when a refresh fails with a non-terminal code', async () => {
    const store = tempStore()
    await store.saveSignIn(accountRecord({ expiresIn: -10 }))
    const provider = fakeProvider({ tokenStatus: 503, tokenError: 'server_error' })
    await expect(refreshAccount(store, 'oaiapp_test', { endpoints: ENDPOINTS, fetchFn: provider.fetchFn }))
      .rejects.toMatchObject({ code: 'server_error' })
    const saved = await store.account('oaiapp_test')
    expect(saved!.access_token).toBe('at-1')
    expect(saved!.refresh_token).toBe('rt-1')
    expect(isSignedIn(saved)).toBe(true)
  })

  it('re-verifies the refreshed ID token and keeps the stored subject', async () => {
    const store = tempStore()
    await store.saveSignIn(accountRecord({ expiresIn: -10, subject: 'user-1' }))
    const provider = fakeProvider()
    const account = await refreshAccount(store, 'oaiapp_test', { endpoints: ENDPOINTS, fetchFn: provider.fetchFn })
    expect(account.subject).toBe('user-1')
    expect((await store.account('oaiapp_test'))!.subject).toBe('user-1')
  })

  it('refuses a refresh whose ID token names a different subject, leaving the stored set intact', async () => {
    const store = tempStore()
    await store.saveSignIn(accountRecord({ expiresIn: -10, subject: 'user-1' }))
    const before = await store.account('oaiapp_test')
    const provider = fakeProvider({ subject: 'user-2' })
    await expect(refreshAccount(store, 'oaiapp_test', { endpoints: ENDPOINTS, fetchFn: provider.fetchFn }))
      .rejects.toMatchObject({ code: 'IDENTITY_MISMATCH' })
    const saved = await store.account('oaiapp_test')
    expect(saved!.access_token).toBe(before!.access_token)
    expect(saved!.refresh_token).toBe(before!.refresh_token)
    expect(saved!.subject).toBe('user-1')
  })

  it('refuses a refresh whose ID token is not a valid JWT, leaving the stored set intact', async () => {
    const store = tempStore()
    await store.saveSignIn(accountRecord({ expiresIn: -10 }))
    const fetchFn = (async (input: RequestInfo | URL) => {
      if (String(input) === ENDPOINTS.tokenEndpoint) {
        return jsonResponse({ access_token: 'at-2', refresh_token: 'rt-2', id_token: 'not-a-jwt', token_type: 'bearer', expires_in: 3600 })
      }
      return jsonResponse({})
    }) as typeof fetch
    await expect(refreshAccount(store, 'oaiapp_test', { endpoints: ENDPOINTS, fetchFn }))
      .rejects.toMatchObject({ code: 'INVALID_ID_TOKEN' })
    const saved = await store.account('oaiapp_test')
    expect(saved!.access_token).toBe('at-1')
    expect(saved!.refresh_token).toBe('rt-1')
  })

  it('accepts a refresh response that omits the ID token, keeping the stored identity', async () => {
    const store = tempStore()
    await store.saveSignIn(accountRecord({ expiresIn: -10, subject: 'sub-1' }))
    const fetchFn = (async (input: RequestInfo | URL) => {
      if (String(input) === ENDPOINTS.tokenEndpoint) {
        return jsonResponse({ access_token: 'at-2', refresh_token: 'rt-2', token_type: 'bearer', expires_in: 3600 })
      }
      return jsonResponse({})
    }) as typeof fetch
    const account = await refreshAccount(store, 'oaiapp_test', { endpoints: ENDPOINTS, fetchFn })
    expect(account.access_token).toBe('at-2')
    expect(account.subject).toBe('sub-1')
    expect((await store.account('oaiapp_test'))!.subject).toBe('sub-1')
  })

  it('skips a non-forced refresh while earliest_refresh_at is in the future and the token is still valid', async () => {
    const store = tempStore()
    await store.saveSignIn(accountRecord({ expiresIn: 120, earliestRefreshAt: (Date.now() + 60_000) / 1000 }))
    const provider = fakeProvider()
    const account = await refreshAccount(store, 'oaiapp_test', { endpoints: ENDPOINTS, fetchFn: provider.fetchFn }, { force: false })
    expect(account.access_token).toBe('at-1')
    expect(provider.seen.token).toBeUndefined()
    expect((await store.account('oaiapp_test'))!.access_token).toBe('at-1')
  })

  it('raises a retryable REFRESH_NOT_READY when expired but earliest_refresh_at is in the future', async () => {
    const store = tempStore()
    await store.saveSignIn(accountRecord({ expiresIn: -10, earliestRefreshAt: (Date.now() + 60_000) / 1000 }))
    const provider = fakeProvider()
    const error = await refreshAccount(store, 'oaiapp_test', { endpoints: ENDPOINTS, fetchFn: provider.fetchFn }, { force: false }).catch((e: unknown) => e)
    expect(error).toMatchObject({ code: 'REFRESH_NOT_READY' })
    expect((error as { retryAfterMs?: number }).retryAfterMs).toBeGreaterThan(0)
    expect(provider.seen.token).toBeUndefined()
    const saved = await store.account('oaiapp_test')
    expect(saved!.access_token).toBe('at-1')
    expect(saved!.refresh_token).toBe('rt-1')
  })

  it('lets a forced refresh bypass earliest_refresh_at', async () => {
    const store = tempStore()
    await store.saveSignIn(accountRecord({ expiresIn: -10, subject: 'user-1', earliestRefreshAt: (Date.now() + 60_000) / 1000 }))
    const provider = fakeProvider()
    await refreshAccount(store, 'oaiapp_test', { endpoints: ENDPOINTS, fetchFn: provider.fetchFn }, { force: true })
    expect(provider.seen.token).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'rt-1' })
  })

  it('refreshes normally once earliest_refresh_at has passed', async () => {
    const store = tempStore()
    await store.saveSignIn(accountRecord({ expiresIn: -10, subject: 'user-1', earliestRefreshAt: (Date.now() - 1000) / 1000 }))
    const provider = fakeProvider()
    await refreshAccount(store, 'oaiapp_test', { endpoints: ENDPOINTS, fetchFn: provider.fetchFn }, { force: false })
    expect(provider.seen.token).toMatchObject({ grant_type: 'refresh_token' })
  })

  it('persists earliest_refresh_at given as epoch seconds, normalized to ms', async () => {
    const store = tempStore()
    await store.saveSignIn(accountRecord({ expiresIn: -10 }))
    const fetchFn = (async (input: RequestInfo | URL) => {
      if (String(input) === ENDPOINTS.tokenEndpoint) {
        return jsonResponse({ access_token: 'at-2', refresh_token: 'rt-2', token_type: 'bearer', expires_in: 3600, earliest_refresh_at: 1_800_000_000 })
      }
      return jsonResponse({})
    }) as typeof fetch
    await refreshAccount(store, 'oaiapp_test', { endpoints: ENDPOINTS, fetchFn })
    expect((await store.account('oaiapp_test'))!.earliest_refresh_at).toBe(1_800_000_000_000)
  })

  it('persists earliest_refresh_at given as an ISO date, normalized to ms', async () => {
    const store = tempStore()
    await store.saveSignIn(accountRecord({ expiresIn: -10 }))
    const fetchFn = (async (input: RequestInfo | URL) => {
      if (String(input) === ENDPOINTS.tokenEndpoint) {
        return jsonResponse({ access_token: 'at-2', refresh_token: 'rt-2', token_type: 'bearer', expires_in: 3600, earliest_refresh_at: '2027-01-01T00:00:00Z' })
      }
      return jsonResponse({})
    }) as typeof fetch
    await refreshAccount(store, 'oaiapp_test', { endpoints: ENDPOINTS, fetchFn })
    expect((await store.account('oaiapp_test'))!.earliest_refresh_at).toBe(Date.parse('2027-01-01T00:00:00Z'))
  })
})

describe('logout', () => {
  it('revokes at the revocation endpoint and clears local tokens, keeping the registration', async () => {
    const store = tempStore()
    await store.saveSignIn(accountRecord({}))
    const provider = fakeProvider()
    const result = await logout(store, { overrides: { endpoints: ENDPOINTS, fetchFn: provider.fetchFn } })
    expect(result).toMatchObject({ revoked: true, email: 'user@example.com' })
    expect(provider.seen.revocation).toMatchObject({
      token: 'rt-1',
      token_type_hint: 'refresh_token',
      client_id: 'oaiapp_test',
    })
    const saved = await store.account('oaiapp_test')
    expect(isSignedIn(saved)).toBe(false)
    expect(saved!.client_id).toBe('oaiapp_test')
  })

  it('reports an unconfirmed revocation after retries, and still signs out locally', async () => {
    const store = tempStore()
    await store.saveSignIn(accountRecord({}))
    const provider = fakeProvider({ failRevoke: true })
    const result = await logout(store, { overrides: { endpoints: ENDPOINTS, fetchFn: provider.fetchFn } })
    expect(result.revoked).toBe(false)
    expect(provider.seen.revokeCalls).toBe(3)
    const saved = await store.account('oaiapp_test')
    expect(isSignedIn(saved)).toBe(false)
  })

  it('purges the registration when asked', async () => {
    const store = tempStore()
    await store.saveSignIn(accountRecord({}))
    const provider = fakeProvider()
    const result = await logout(store, { purge: true, overrides: { endpoints: ENDPOINTS, fetchFn: provider.fetchFn } })
    expect(result.revoked).toBe(true)
    expect(await store.active()).toBeUndefined()
  })
})

describe('discoverEndpoints', () => {
  it('reads the live endpoints from the discovery document', async () => {
    const fetchFn: typeof fetch = async () => jsonResponse({
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/live/auth`,
      token_endpoint: `${ISSUER}/live/token`,
      jwks_uri: `${ISSUER}/live/jwks`,
      revocation_endpoint: `${ISSUER}/live/revoke`,
    })
    await expect(discoverEndpoints({ fetchFn })).resolves.toEqual({
      authorizationEndpoint: `${ISSUER}/live/auth`,
      tokenEndpoint: `${ISSUER}/live/token`,
      jwksUri: `${ISSUER}/live/jwks`,
      revocationEndpoint: `${ISSUER}/live/revoke`,
    })
  })

  it('falls back to the documented endpoints when discovery fails', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.now() + 2 * 60 * 60 * 1000)
    try {
      const endpoints = await discoverEndpoints({ fetchFn: async () => { throw new Error('offline') } })
      expect(endpoints).toEqual({ ...FALLBACK_ENDPOINTS })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('fetchModels', () => {
  it('accepts the standard public API catalog without losing model IDs', async () => {
    await expect(fetchModels('at-1', { fetchFn: async () => jsonResponse({ data: [{ id: 'model-a' }, { id: 'model-b' }] }) })).resolves.toEqual({ models: [{ slug: 'model-a', displayName: 'model-a', raw: { id: 'model-a' } }, { slug: 'model-b', displayName: 'model-b', raw: { id: 'model-b' } }], etag: undefined, notModified: false })
  })
  it('reports malformed catalogs instead of silently returning an empty picker', async () => {
    await expect(fetchModels('at-1', { fetchFn: async () => jsonResponse({ unexpected: [] }) })).rejects.toMatchObject({ code: 'INVALID_MODEL_CATALOG' })
  })

  it('maps the plan-token catalog, retaining non-list visibility rows while dropping supported_in_api:false', async () => {
    const requests: string[] = []
    const fetchFn: typeof fetch = async (input) => {
      requests.push(String(input))
      return jsonResponse({
        models: [
          { slug: 'gpt-test', display_name: 'GPT Test', visibility: 'list' },
          { slug: 'hidden-model', visibility: 'hide' },
          { slug: 'private-model', visibility: 'private' },
          { slug: 'disabled-model', visibility: 'list', supported_in_api: false },
        ],
      })
    }
    await expect(fetchModels('at-1', { apiBaseUrl: 'http://127.0.0.1:8787/v1', fetchFn })).resolves.toEqual({
      models: [
        { slug: 'gpt-test', displayName: 'GPT Test', visibility: 'list', raw: { slug: 'gpt-test', display_name: 'GPT Test', visibility: 'list' } },
        { slug: 'hidden-model', displayName: 'hidden-model', visibility: 'hide', raw: { slug: 'hidden-model', visibility: 'hide' } },
        { slug: 'private-model', displayName: 'private-model', visibility: 'private', raw: { slug: 'private-model', visibility: 'private' } },
      ],
      etag: undefined,
      notModified: false,
    })
    expect(requests).toEqual(['http://127.0.0.1:8787/v1/models'])
  })

  it('parses description, effortDescriptions, maxContextWindow, and serviceTiers onto CatalogModel', async () => {
    const fetchFn: typeof fetch = async () => jsonResponse({
      models: [
        {
          slug: 'gpt-fast',
          display_name: 'GPT Fast',
          visibility: 'list',
          description: '  Fast flagship model  ',
          context_window: 272000,
          max_context_window: 872000,
          supported_reasoning_levels: [
            { effort: 'low', description: 'Quick answers' },
            { effort: 'high', description: 'Deep reasoning' },
            { effort: 'unknown_effort', description: 'Ignored' },
          ],
          service_tiers: [
            { id: 'priority', name: 'Fast', description: '2x speed' },
            'flex',
            { id: '' },
          ],
        },
        {
          slug: 'plain-tiers',
          visibility: 'list',
          max_context_window: -5,
          service_tiers: [],
        },
      ],
    })
    const { models } = await fetchModels('at-1', { fetchFn })
    expect(models).toHaveLength(2)
    expect(models[0]).toMatchObject({
      slug: 'gpt-fast',
      displayName: 'GPT Fast',
      visibility: 'list',
      description: 'Fast flagship model',
      contextWindow: 272000,
      maxContextWindow: 872000,
      reasoningEfforts: ['low', 'high'],
      effortDescriptions: { low: 'Quick answers', high: 'Deep reasoning' },
      serviceTiers: [
        { id: 'priority', name: 'Fast', description: '2x speed' },
        { id: 'flex' },
      ],
    })
    expect(models[1]!.maxContextWindow).toBeUndefined()
    expect(models[1]!.serviceTiers).toBeUndefined()
    expect(models[1]!.effortDescriptions).toBeUndefined()
  })

  it('revalidates with If-None-Match and reports a 304 as not modified', async () => {
    const seen: unknown[] = []
    const fetchFn: typeof fetch = async (_input, init) => {
      seen.push(init?.headers)
      return new Response(null, { status: 304, headers: { etag: 'W/"v2"' } })
    }
    await expect(fetchModels('at-1', { etag: 'W/"v1"', fetchFn })).resolves.toEqual({ models: [], etag: 'W/"v2"', notModified: true })
    expect((seen[0] as Record<string, string>)['if-none-match']).toBe('W/"v1"')
  })

  it('a 304 without a fresh ETag keeps the offered one', async () => {
    const fetchFn: typeof fetch = async () => new Response(null, { status: 304 })
    await expect(fetchModels('at-1', { etag: 'W/"v1"', fetchFn })).resolves.toEqual({ models: [], etag: 'W/"v1"', notModified: true })
  })

  it('returns the response ETag alongside the parsed rows', async () => {
    const fetchFn: typeof fetch = async () => new Response(JSON.stringify({ data: [{ id: 'model-a' }] }), { status: 200, headers: { 'content-type': 'application/json', etag: 'W/"v1"' } })
    await expect(fetchModels('at-1', { fetchFn })).resolves.toEqual({ models: [{ slug: 'model-a', displayName: 'model-a', raw: { id: 'model-a' } }], etag: 'W/"v1"', notModified: false })
  })

  it('persists disclosed capacity facts and the untouched raw row', async () => {
    const row = { slug: 'big-model', display_name: 'Big', visibility: 'list', context_window: 272000, input_modalities: ['text', 'image'], support_verbosity: true, default_verbosity: 'medium', priority: 3, future_field: { nested: 1 } }
    const fetchFn: typeof fetch = async () => jsonResponse({ models: [row] })
    const { models } = await fetchModels('at-1', { fetchFn })
    expect(models[0]).toMatchObject({ contextWindow: 272000, inputModalities: ['text', 'image'], supportsVerbosity: true, defaultVerbosity: 'medium', priority: 3 })
    expect(models[0]!.raw).toEqual(row)
  })

  it('omits capacity facts the listing does not disclose or sends malformed', async () => {
    const fetchFn: typeof fetch = async () => jsonResponse({ models: [
      { slug: 'plain', visibility: 'list' },
      { slug: 'zero-window', visibility: 'list', context_window: 0 },
      { slug: 'frac-window', visibility: 'list', context_window: 1.5 },
      { slug: 'string-window', visibility: 'list', context_window: 'big', input_modalities: 'text', support_verbosity: 'yes', priority: 'high' },
    ] })
    const { models } = await fetchModels('at-1', { fetchFn })
    expect(models.map(m => m.slug)).toEqual(['plain', 'zero-window', 'frac-window', 'string-window'])
    for (const row of models) {
      expect(row.contextWindow).toBeUndefined()
      expect(row.inputModalities).toBeUndefined()
      expect(row.supportsVerbosity).toBeUndefined()
      expect(row.priority).toBeUndefined()
      expect(row.raw).toBeDefined()
    }
  })

  it('omits If-None-Match when no ETag is offered', async () => {
    let headers: Record<string, string> | undefined
    const fetchFn: typeof fetch = async (_input, init) => {
      headers = init?.headers as Record<string, string>
      return jsonResponse({ data: [] })
    }
    await fetchModels('at-1', { fetchFn })
    expect(headers).toEqual({ authorization: 'Bearer at-1' })
  })
})

describe('store scope updates', () => {
  it('clears an explicitly empty grant and retains scopes when a refresh omits scope', () => {
    const account = accountRecord({})
    applyTokens(account, { access_token: 'at-2' })
    expect(planGranted(account)).toBe(true)
    applyTokens(account, { access_token: 'at-3', scope: '' })
    expect(account.scopes).toEqual([])
    expect(planGranted(account)).toBe(false)
  })

  it('creates one stable host id across concurrent first reads', async () => {
    const store = tempStore()
    const ids = await Promise.all(Array.from({ length: 8 }, () => store.hostId()))
    expect(new Set(ids).size).toBe(1)
    await expect(store.hostId()).resolves.toBe(ids[0])
  })
})
