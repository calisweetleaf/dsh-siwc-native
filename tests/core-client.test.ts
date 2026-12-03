/**
 * M6 core engine client units (lane8 §1.3). These drive SiwcClient directly with
 * FAKE injected host mechanisms (no real store/oauth/dsh-llm), pinning the catalog
 * cache/bootstrap, resolveModel data precedence, admission classification order and
 * request-header construction. The adapter-level integration byte-identity is pinned
 * separately by the M2 goldens + adapter/reliability/security/plugin/lifecycle tests
 * (all unchanged by M6).
 */
import { describe, expect, it, vi } from 'vitest'
import { SiwcClient } from 'siwc-core/core/engine/client'
import type { SiwcClientHost, SiwcClientOptions } from 'siwc-core/core/engine/client'
import type { AccountRecord, AccountsStore, CatalogModel } from '../src/store.ts'

const BASE = 'https://api.openai.com/v1'
const ENDPOINT = BASE + '/models'
const SCOPE = 'chatgpt.tokens.use.direct'

function account(over: Partial<AccountRecord> = {}): AccountRecord {
  return {
    issuer: 'https://auth.openai.com', subject: 'sub-1', client_id: 'client-1',
    ext_agent_host_id: 'host-1', scopes: [SCOPE], saved_at: '2026-01-01T00:00:00Z',
    access_token: 'at-1', refresh_token: 'rt-1',
    modelsEndpoint: ENDPOINT, ...over,
  } as AccountRecord
}
const row = (slug: string, over: Partial<CatalogModel> = {}): CatalogModel =>
  ({ slug, displayName: slug.toUpperCase(), ...over }) as CatalogModel

/** A fake store with just the surface SiwcClient uses (path/active/saveModels). */
function fakeStore(initial: AccountRecord | undefined) {
  let current = initial
  const saved: { endpoint: string; models: CatalogModel[]; meta?: { fetchedAt?: number; etag?: string } }[] = []
  const store = {
    path: '/tmp/fake-accounts.json',
    active: async () => current,
    saveModels: async (_id: unknown, endpoint: string, models: CatalogModel[], meta?: { fetchedAt?: number; etag?: string }) => {
      saved.push({ endpoint, models, meta })
      if (current) current = { ...current, models, modelsEndpoint: endpoint, modelsFetchedAt: meta?.fetchedAt ?? Date.now(), ...(meta?.etag !== undefined ? { modelsEtag: meta.etag } : {}) }
    },
    setCurrent: (a: AccountRecord | undefined) => { current = a },
    saved,
  }
  return store
}

function fakeHost(over: Partial<SiwcClientHost> = {}): SiwcClientHost {
  return {
    ensureAccessToken: async (store) => ({ account: (await store.active())!, accessToken: 'at-1' }),
    fetchModels: async () => ({ models: [], notModified: false }),
    modelCatalogEndpoint: (base = BASE) => (base || BASE) + '/models',
    isSignedIn: (a): a is AccountRecord => a !== undefined && typeof a.access_token === 'string' && a.access_token.length > 0 && typeof a.refresh_token === 'string' && a.refresh_token.length > 0,
    planGranted: (a) => a !== undefined && a.scopes.includes(SCOPE),
    attributionHeaders: () => ({ 'user-agent': 'test-agent/1.0' }),
    isContextWindowExceeded: (d) => /context_length_exceeded|maximum context length/i.test(d),
    isQuotaExceeded: (d) => /insufficient_quota|insufficient quota/i.test(d),
    contextWindowExceededCode: 'CONTEXT_WINDOW_EXCEEDED',
    quotaExceededCode: 'QUOTA',
    ...over,
  }
}

function client(store: ReturnType<typeof fakeStore>, hostOver: Partial<SiwcClientHost> = {}, optOver: Partial<SiwcClientOptions> = {}): SiwcClient {
  return new SiwcClient({
    host: fakeHost(hostOver),
    store: () => store as unknown as AccountsStore,
    apiBaseUrl: () => BASE,
    defaultEffort: () => undefined,
    modelOverrides: () => ({}),
    fetchFn: fetch,
    ...optOver,
  })
}

/** A minimal Response-like object for admissionFailure (status/headers/text). */
function resp(status: number, body: string, headers: Record<string, string> = {}): Response {
  return { status, headers: { get: (k: string) => headers[k.toLowerCase()] ?? null }, text: async () => body } as unknown as Response
}

describe('SiwcClient.admissionFailure classification order', () => {
  it('subscription family -> QUOTA/AUTH with status only (no requestId)', async () => {
    const c = client(fakeStore(account()))
    const f = await c.admissionFailure(resp(403, JSON.stringify({ error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'limit' } }), { 'x-request-id': 'req-1' }))
    expect(f.code).toBe('QUOTA')
    expect(f.status).toBe(403)
    expect(f.requestId).toBeUndefined()
    expect(f.message.length).toBeGreaterThan(0)
    expect(f.message).not.toBe('limit')
  })
  it('context-window -> injected code + requestId', async () => {
    const c = client(fakeStore(account()))
    const f = await c.admissionFailure(resp(400, JSON.stringify({ error: { code: 'context_length_exceeded', message: 'too big' } }), { 'x-request-id': 'req-2' }))
    expect(f.code).toBe('CONTEXT_WINDOW_EXCEEDED')
    expect(f.requestId).toBe('req-2')
    expect(f.message).toBe('too big')
  })
  it('quota wording on a 429 beats the 429 branch (no retryAfterMs)', async () => {
    const c = client(fakeStore(account()))
    const f = await c.admissionFailure(resp(429, JSON.stringify({ error: { code: 'insufficient_quota', message: 'insufficient quota' } }), { 'retry-after': '2', 'x-request-id': 'req-3' }))
    expect(f.code).toBe('QUOTA')
    expect(f.retryAfterMs).toBeUndefined()
    expect(f.requestId).toBe('req-3')
  })
  it('401 -> fixed AUTH message', async () => {
    const c = client(fakeStore(account()))
    const f = await c.admissionFailure(resp(401, '', {}))
    expect(f.code).toBe('AUTH')
    expect(f.status).toBe(401)
    expect(f.message).toBe('the ChatGPT plan token was refused. Run `dsh-chatgpt-siwc login` to sign in again.')
  })
  it('429 -> RATE_LIMIT with retryAfterMs from delta-seconds', async () => {
    const c = client(fakeStore(account()))
    const f = await c.admissionFailure(resp(429, JSON.stringify({ error: { message: 'slow down' } }), { 'retry-after': '2', 'x-request-id': 'req-429' }))
    expect(f.code).toBe('RATE_LIMIT')
    expect(f.retryAfterMs).toBe(2000)
    expect(f.requestId).toBe('req-429')
    expect(f.message).toBe('slow down')
  })
  it('generic 4xx -> HTTP_<status>; 5xx/408 -> retryable SERVER', async () => {
    const c = client(fakeStore(account()))
    const f = await c.admissionFailure(resp(400, 'bad request', { 'x-request-id': 'req-400' }))
    expect(f.code).toBe('HTTP_400')
    expect(f.message).toBe('bad request')
    expect(f.requestId).toBe('req-400')
    const g = await c.admissionFailure(resp(503, '', {}))
    expect(g.code).toBe('SERVER')
    expect(g.message).toBe('the provider answered HTTP 503')
    const h = await c.admissionFailure(resp(408, '', {}))
    expect(h.code).toBe('SERVER')
  })
  it('context/quota message fallbacks when the wire omits a message', async () => {
    const c = client(fakeStore(account()))
    const f = await c.admissionFailure(resp(400, JSON.stringify({ error: { code: 'context_length_exceeded' } }), {}))
    expect(f.message).toBe('the request exceeded the model context window')
  })
})

describe('SiwcClient.buildRequestInit', () => {
  it('sets bearer, content-type, injected attribution, redirect:error, and session-id affinity', () => {
    const c = client(fakeStore(account()))
    const init = c.buildRequestInit({ prompt_cache_key: 'session-abc' }, 'tok-1')
    expect(init.method).toBe('POST')
    expect(init.redirect).toBe('error')
    const h = init.headers as Record<string, string>
    expect(h.authorization).toBe('Bearer tok-1')
    expect(h['content-type']).toBe('application/json')
    expect(h['user-agent']).toBe('test-agent/1.0')
    expect(h['session-id']).toBe('session-abc')
    expect(JSON.parse(init.body as string)).toEqual({ prompt_cache_key: 'session-abc' })
  })
  it('omits session-id when the body has no prompt_cache_key', () => {
    const c = client(fakeStore(account()))
    const h = c.buildRequestInit({}, 'tok-1').headers as Record<string, string>
    expect(Object.hasOwn(h, 'session-id')).toBe(false)
  })
})

describe('SiwcClient.cachedCatalog', () => {
  it('returns rows only when signed in, plan granted, and endpoint matches', () => {
    const c = client(fakeStore(account()))
    const rows = [row('terra')]
    expect(c.cachedCatalog(account({ models: rows }), BASE)).toEqual(rows)
    expect(c.cachedCatalog(account({ models: rows, modelsEndpoint: 'other' }), BASE)).toBeUndefined()
    expect(c.cachedCatalog(account({ models: rows, scopes: [] }), BASE)).toBeUndefined()
    expect(c.cachedCatalog(undefined, BASE)).toBeUndefined()
  })
})

describe('SiwcClient.resolveModelData precedence', () => {
  it('precedence modelOverrides > contextBudget > catalog, clamped <= catalog.contextWindow; maxContextWindow never exposed', async () => {
    const store = fakeStore(account({
      models: [
        row('terra', { contextWindow: 272000, maxContextWindow: 872000, reasoningEfforts: ['low', 'ultra'] }),
        row('nova', { contextWindow: 272000, maxContextWindow: 872000 }),
        row('atlas', { contextWindow: 500000 }),
        row('luna'),
      ],
    }))
    const c = client(store, {}, {
      contextBudget: () => 400000,
      modelOverrides: () => ({
        terra: { contextWindow: 999, efforts: ['mega', 'high'] },
        nova: { contextWindow: 500000 },
        luna: { contextWindow: 128000, efforts: ['minimal'] },
      }),
    })
    const terra = await c.resolveModelData('terra')
    expect(terra.contextWindow).toBe(999)
    expect(terra.levels).toEqual(['low', 'ultra'])
    const nova = await c.resolveModelData('nova')
    expect(nova.contextWindow).toBe(272000)
    const atlas = await c.resolveModelData('atlas')
    expect(atlas.contextWindow).toBe(400000)
    const luna = await c.resolveModelData('luna')
    expect(luna.contextWindow).toBe(128000)
    expect(luna.levels).toEqual(['minimal'])
    const unknown = await c.resolveModelData('nope')
    expect(unknown.row).toBeUndefined()
    expect(unknown.contextWindow).toBe(400000)
    expect(unknown.levels).toEqual([])
  })
  it('ignores a malformed override window (0)', async () => {
    const store = fakeStore(account({ models: [row('luna')] }))
    const c = client(store, {}, { modelOverrides: () => ({ luna: { contextWindow: 0 } }) })
    expect((await c.resolveModelData('luna')).contextWindow).toBeUndefined()
  })
})

describe('SiwcClient.listModels cache/bootstrap', () => {
  it('signed-out -> [] with no fetch', async () => {
    const fetchModels = vi.fn(async () => ({ models: [row('terra')], notModified: false }))
    const store = fakeStore(undefined)
    const c = client(store, { fetchModels })
    expect(await c.listModels()).toEqual([])
    expect(fetchModels).not.toHaveBeenCalled()
  })
  it('bootstraps once for concurrent lists (single-flight), then warm lists do not fetch', async () => {
    const fetchModels = vi.fn(async () => ({ models: [row('terra'), row('luna')], notModified: false }))
    const store = fakeStore(account({ models: undefined, modelsEndpoint: undefined }))
    const c = client(store, { fetchModels })
    const [a, b] = await Promise.all([c.listModels(), c.listModels()])
    expect(a.map(m => m.slug)).toEqual(['terra', 'luna'])
    expect(b.map(m => m.slug)).toEqual(['terra', 'luna'])
    expect(fetchModels).toHaveBeenCalledOnce()
    await c.listModels()
    expect(fetchModels).toHaveBeenCalledOnce()
  })
  it('refreshModels forces a rebuild', async () => {
    const fetchModels = vi.fn(async () => ({ models: [row('terra')], notModified: false }))
    const store = fakeStore(account({ models: [row('terra')], modelsFetchedAt: Date.now() }))
    const c = client(store, { fetchModels })
    await c.listModels()
    expect(fetchModels).not.toHaveBeenCalled()
    await c.refreshModels()
    expect(fetchModels).toHaveBeenCalledOnce()
  })
})

describe('SiwcClient.authenticate', () => {
  it('delegates to the injected ensureAccessToken with the fetch override', async () => {
    const ensureAccessToken = vi.fn(async () => ({ account: account(), accessToken: 'at-9' }))
    const store = fakeStore(account())
    const c = client(store, { ensureAccessToken })
    const auth = await c.authenticate()
    expect(auth.accessToken).toBe('at-9')
    expect(ensureAccessToken).toHaveBeenCalledOnce()
    expect((ensureAccessToken.mock.calls[0][1] as { overrides: { fetchFn: unknown } }).overrides.fetchFn).toBe(fetch)
    await c.authenticate({ forceRefresh: true })
    expect((ensureAccessToken.mock.calls[1][1] as { forceRefresh?: boolean }).forceRefresh).toBe(true)
  })
})


describe('SiwcClient.listModels visibility & utility-slug filter + rebuildCatalog merge', () => {
  it('excludes visibility:hide by default and filters utility slugs unless explicitly overridden', async () => {
    const store = fakeStore(account({
      modelsFetchedAt: Date.now(),
      models: [
        row('gpt-listed', { visibility: 'list' }),
        row('gpt-hidden', { visibility: 'hide' }),
        row('codex-auto-review', { visibility: 'hide' }),
        row('gpt-reserve', { visibility: 'hide' }),
        row('gpt-private', { visibility: 'private' }),
      ],
    }))
    const defaultClient = client(store)
    expect((await defaultClient.listModels()).map(m => m.slug)).toEqual(['gpt-listed'])

    const withHidden = client(store, {}, { includeHiddenModels: () => true })
    expect((await withHidden.listModels()).map(m => m.slug)).toEqual(['gpt-listed', 'gpt-hidden'])

    const withOverride = client(store, {}, {
      includeHiddenModels: () => true,
      modelOverrides: () => ({ 'gpt-reserve': { contextWindow: 64000 } }),
    })
    expect((await withOverride.listModels()).map(m => m.slug)).toEqual(['gpt-listed', 'gpt-hidden', 'gpt-reserve'])
  })

  it('rebuildCatalog merges thin incoming rows onto prior capabilities and unsupportedServiceTiers', async () => {
    const store = fakeStore(account({
      models: [
        row('gpt-rich', {
          displayName: 'GPT Rich',
          contextWindow: 272000,
          maxContextWindow: 872000,
          inputModalities: ['text', 'image'],
          reasoningEfforts: ['low', 'high'],
          serviceTiers: [{ id: 'priority', name: 'Fast' }],
          unsupportedServiceTiers: ['priority'],
          visibility: 'list',
        }),
      ],
    }))
    const c = client(store, {
      fetchModels: async () => ({
        models: [{ slug: 'gpt-rich', displayName: 'gpt-rich', raw: { id: 'gpt-rich' } }],
        notModified: false,
      }),
    })
    const refreshed = await c.refreshModels()
    expect(refreshed[0]).toMatchObject({
      slug: 'gpt-rich',
      displayName: 'GPT Rich',
      contextWindow: 272000,
      maxContextWindow: 872000,
      inputModalities: ['text', 'image'],
      reasoningEfforts: ['low', 'high'],
      serviceTiers: [{ id: 'priority', name: 'Fast' }],
      unsupportedServiceTiers: ['priority'],
      visibility: 'list',
    })
  })
})
