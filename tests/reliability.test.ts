/**
 * P3 reliability pass 1 (patch 0005):
 * - provider context-overflow failures map to the canonical host code
 *   CONTEXT_WINDOW_EXCEEDED (admission, mid-stream, and in-band wording) via
 *   the host's own classifier; other provider codes are unchanged;
 * - a configured default effort the model does not support is omitted (the
 *   model uses its own default) while an explicit per-request effort stays
 *   strict;
 * - the stream idle timeout defaults to 300s and honors an explicit override.
 */
import { describe, expect, it, vi } from 'vitest'
import { MessageId, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, Message } from '@deepseek-ai/dsh-llm'
import { ChatGptSiwcAdapter } from '../src/adapter.ts'
import type { AccountsStore } from '../src/store.ts'
import { signedInStore, tempStore } from './store-fixture.ts'

// Record the idleTimeoutMs the adapter hands the SSE watchdog. The mock
// delegates to the real parser (importOriginal), so every stream still runs
// for real; this only observes the argument, it never simulates a result.
const idleSeen = vi.hoisted(() => ({ values: [] as (number | undefined)[] }))
vi.mock('../src/sse.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/sse.ts')>()
  return {
    ...actual,
    parseSseEvents: (body: ReadableStream<Uint8Array>, onActivity?: () => void, signal?: AbortSignal, idleTimeoutMs?: number) => {
      idleSeen.values.push(idleTimeoutMs)
      return actual.parseSseEvents(body, onActivity, signal, idleTimeoutMs)
    },
  }
})

const user = (id: string, text: string): Message => ({ id: MessageId(id), role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } } as Message)
const base: GenerateOptions = { provider: 'siwc-dsh-core', model: 'gpt-test', messages: [user('u1', 'hi')] }

function sse(event: string, payload: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
}
function sseResponse(frames: readonly string[]): Response {
  const enc = new TextEncoder()
  return new Response(new ReadableStream<Uint8Array>({ start(c) { for (const f of frames) c.enqueue(enc.encode(f)); c.close() } }), { status: 200 })
}
const completed = [sse('response.output_text.delta', { output_index: 0, delta: 'ok' }), sse('response.completed', {})]
const run = (adapter: ChatGptSiwcAdapter, input: GenerateOptions = base): Promise<void> =>
  (async () => { for await (const _ of adapter.stream(input)) { /* drain */ } })()

async function seededStore(models: unknown[]): Promise<AccountsStore> {
  const store = await signedInStore()
  const seed = new ChatGptSiwcAdapter({ store, fetchFn: async () => Response.json({ models }) })
  await seed.refreshModelCatalog()
  return store
}
const luna = [{ slug: 'luna-fixture', visibility: 'list', supported_reasoning_levels: [{ effort: 'minimal' }] }]
const terra = [{ slug: 'terra-fixture', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }] }]

describe('context-window canonical code', () => {
  it('maps an admission context_length_exceeded to CONTEXT_WINDOW_EXCEEDED', async () => {
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), fetchFn: async () => Response.json({ error: { code: 'context_length_exceeded', message: 'maximum context length' } }, { status: 400 }) })
    await expect(run(adapter)).rejects.toMatchObject({ code: 'CONTEXT_WINDOW_EXCEEDED' })
  })
  it('maps a mid-stream error event to CONTEXT_WINDOW_EXCEEDED', async () => {
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), fetchFn: async () => sseResponse([sse('error', { code: 'context_length_exceeded', message: 'context length exceeded' })]) })
    await expect(run(adapter)).rejects.toMatchObject({ code: 'CONTEXT_WINDOW_EXCEEDED' })
  })
  it('maps a response.failed context overflow to CONTEXT_WINDOW_EXCEEDED', async () => {
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), fetchFn: async () => sseResponse([sse('response.failed', { response: { error: { code: 'context_length_exceeded', message: 'x' } } })]) })
    await expect(run(adapter)).rejects.toMatchObject({ code: 'CONTEXT_WINDOW_EXCEEDED' })
  })
  it('recognizes in-band maximum-context wording without a structured code', async () => {
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), fetchFn: async () => sseResponse([sse('error', { message: "This model's maximum context length is 8192 tokens" })]) })
    await expect(run(adapter)).rejects.toMatchObject({ code: 'CONTEXT_WINDOW_EXCEEDED' })
  })
  it('leaves server_error mapped to SERVER', async () => {
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), fetchFn: async () => sseResponse([sse('error', { code: 'server_error', message: 'boom' })]) })
    await expect(run(adapter)).rejects.toMatchObject({ code: 'SERVER' })
  })
  it('leaves rate_limit_exceeded mapped to RATE_LIMIT', async () => {
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), fetchFn: async () => sseResponse([sse('error', { code: 'rate_limit_exceeded', message: 'slow down' })]) })
    await expect(run(adapter)).rejects.toMatchObject({ code: 'RATE_LIMIT' })
  })
})

describe('per-model effort resolution', () => {
  it('omits a configured default effort the model does not support', async () => {
    const store = await seededStore(luna)
    const bodies: Record<string, unknown>[] = []
    const fetchFn = vi.fn<typeof fetch>(async (_u, init) => { bodies.push(JSON.parse(String(init?.body))); return sseResponse(completed) })
    const adapter = new ChatGptSiwcAdapter({ store, reasoningEffort: 'xhigh', fetchFn })
    await run(adapter, { ...base, model: 'luna-fixture' })
    expect(bodies[0]).not.toHaveProperty('reasoning')
  })
  it('stays strict for an explicit per-request effort the model does not support', async () => {
    const store = await seededStore(luna)
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn: async () => sseResponse(completed) })
    await expect(run(adapter, { ...base, model: 'luna-fixture', reasoningEffort: ReasoningEffortId('xhigh') })).rejects.toMatchObject({ code: 'UNSUPPORTED_REASONING_EFFORT' })
  })
  it('keeps a configured default effort the model supports', async () => {
    const store = await seededStore(terra)
    const bodies: Record<string, unknown>[] = []
    const fetchFn = vi.fn<typeof fetch>(async (_u, init) => { bodies.push(JSON.parse(String(init?.body))); return sseResponse(completed) })
    const adapter = new ChatGptSiwcAdapter({ store, reasoningEffort: 'high', fetchFn })
    await run(adapter, { ...base, model: 'terra-fixture' })
    expect(bodies[0]).toMatchObject({ reasoning: { effort: 'high' } })
  })
})

describe('stream idle timeout', () => {
  it('hands the SSE watchdog a 300s default', async () => {
    idleSeen.values.length = 0
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), fetchFn: async () => sseResponse(completed) })
    await run(adapter)
    expect(idleSeen.values).toEqual([300_000])
  })
  it('hands the SSE watchdog an explicit override', async () => {
    idleSeen.values.length = 0
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), streamIdleTimeoutMs: 5_000, fetchFn: async () => sseResponse(completed) })
    await run(adapter)
    expect(idleSeen.values).toEqual([5_000])
  })
  it('fires TIMEOUT when a never-closing stream goes idle past the override', async () => {
    const response = new Response(new ReadableStream<Uint8Array>({ start() { /* never enqueues or closes */ } }), { status: 200 })
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), streamIdleTimeoutMs: 30, fetchFn: async () => response })
    const err = await run(adapter).catch((e: unknown) => e)
    expect(err).toMatchObject({ code: 'TIMEOUT' })
    expect((err as { cause?: { timeoutMs?: number } }).cause?.timeoutMs).toBe(30)
  })
})

describe('provider retry policy (host-owned execution)', () => {
  it('exposes the resolved normal default policy', () => {
    const adapter = new ChatGptSiwcAdapter({ store: tempStore() })
    const policy = adapter.providerRetryPolicy('chatgpt')
    expect(policy).toEqual({ mode: 'normal', maxRetries: 5, retryableCodes: ['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT'], initialDelayMs: 500, maxDelayMs: 10_000, jitterRatio: 0.1 })
    expect(Object.isFrozen(policy)).toBe(true)
  })
  it('resolves a configured normal policy through the host resolver', () => {
    const adapter = new ChatGptSiwcAdapter({ store: tempStore(), retryPolicy: { mode: 'normal', maxRetries: 2, retryableCodes: ['RATE_LIMIT'], backoff: { initialDelayMs: 100 } } })
    expect(adapter.providerRetryPolicy('chatgpt')).toEqual({ mode: 'normal', maxRetries: 2, retryableCodes: ['RATE_LIMIT'], initialDelayMs: 100, maxDelayMs: 10_000, jitterRatio: 0.1 })
  })
  it('resolves an always-mode policy', () => {
    const adapter = new ChatGptSiwcAdapter({ store: tempStore(), retryPolicy: { mode: 'always' } })
    expect(adapter.providerRetryPolicy('chatgpt')).toEqual({ mode: 'always', initialDelayMs: 500, maxDelayMs: 10_000, jitterRatio: 0.1 })
  })
})

describe('admission retry facts', () => {
  const catchErr = (adapter: ChatGptSiwcAdapter): Promise<unknown> => run(adapter).catch((e: unknown) => e)
  it('surfaces Retry-After seconds as providerRetryAfterMs and x-request-id as requestId on 429', async () => {
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), fetchFn: async () => new Response('slow down', { status: 429, headers: { 'retry-after': '2', 'x-request-id': 'req-429' } }) })
    const err = await catchErr(adapter) as { code?: string; failure?: { status?: number; providerRetryAfterMs?: number; requestId?: string } }
    expect(err.code).toBe('RATE_LIMIT')
    expect(err.failure).toMatchObject({ status: 429, providerRetryAfterMs: 2000, requestId: 'req-429' })
  })
  it('omits providerRetryAfterMs when no Retry-After header is present', async () => {
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), fetchFn: async () => new Response('slow down', { status: 429 }) })
    const err = await catchErr(adapter) as { code?: string; failure?: { providerRetryAfterMs?: number } }
    expect(err.code).toBe('RATE_LIMIT')
    expect(err.failure?.providerRetryAfterMs).toBeUndefined()
  })
  it('carries x-request-id on a generic provider HTTP failure', async () => {
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), fetchFn: async () => new Response('upstream exploded', { status: 500, headers: { 'x-request-id': 'req-500' } }) })
    const err = await catchErr(adapter) as { code?: string; failure?: { requestId?: string } }
    expect(err.code).toBe('SERVER')
    expect(err.failure).toMatchObject({ requestId: 'req-500' })
  })
  it('maps a gated refresh to retryable SERVER with a providerRetryAfterMs hint', async () => {
    const store = await signedInStore({ expiresIn: -10, earliestRefreshAt: (Date.now() + 60_000) / 1000 })
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn: async () => Response.json({}) })
    const err = await catchErr(adapter) as { code?: string; failure?: { providerRetryAfterMs?: number } }
    expect(err.code).toBe('SERVER')
    expect(err.failure?.providerRetryAfterMs).toBeGreaterThan(0)
  })
})

describe('401 forced refresh and single retry', () => {
  const tokenOk = (): Response => Response.json({ access_token: 'at-2', refresh_token: 'rt-2', token_type: 'bearer', expires_in: 3600, scope: 'openid offline_access chatgpt.tokens.use.direct' })
  it('force-refreshes once and retries the request with the new token', async () => {
    const store = await signedInStore()
    let responsesCalls = 0
    const seenAuth: string[] = []
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/responses')) {
        responsesCalls++
        seenAuth.push((init?.headers as Record<string, string>).authorization)
        return responsesCalls === 1 ? new Response('token refused', { status: 401 }) : sseResponse(completed)
      }
      if (url.includes('/oauth/token')) return tokenOk()
      return Response.json({}) // discovery: issuer mismatch -> documented fallback endpoints
    }) as typeof fetch
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn })
    await run(adapter)
    expect(responsesCalls).toBe(2)
    expect(seenAuth).toEqual(['Bearer at-1', 'Bearer at-2'])
  })
  it('surfaces AUTH when the forced refresh is refused (invalid_grant)', async () => {
    const store = await signedInStore()
    let responsesCalls = 0
    const fetchFn = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/responses')) { responsesCalls++; return new Response('token refused', { status: 401 }) }
      if (url.includes('/oauth/token')) return Response.json({ error: 'invalid_grant' }, { status: 400 })
      return Response.json({})
    }) as typeof fetch
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn })
    await expect(run(adapter)).rejects.toMatchObject({ code: 'AUTH' })
    expect(responsesCalls).toBe(1)
  })
  it('surfaces AUTH after one retry when the refreshed token is still refused', async () => {
    const store = await signedInStore()
    let responsesCalls = 0
    const fetchFn = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/responses')) { responsesCalls++; return new Response('token refused', { status: 401 }) }
      if (url.includes('/oauth/token')) return tokenOk()
      return Response.json({})
    }) as typeof fetch
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn })
    await expect(run(adapter)).rejects.toMatchObject({ code: 'AUTH' })
    expect(responsesCalls).toBe(2)
  })
  it('surfaces TRANSPORT when the retry fetch fails on the network, not AUTH', async () => {
    const store = await signedInStore()
    let responsesCalls = 0
    const fetchFn = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/responses')) {
        responsesCalls++
        if (responsesCalls === 1) return new Response('token refused', { status: 401 })
        throw new TypeError('fetch failed')
      }
      if (url.includes('/oauth/token')) return tokenOk()
      return Response.json({})
    }) as typeof fetch
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn })
    await expect(run(adapter)).rejects.toMatchObject({ code: 'TRANSPORT' })
    expect(responsesCalls).toBe(2)
  })
})

describe('quota classification (host code)', () => {
  it('maps an admission insufficient_quota to QUOTA', async () => {
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), fetchFn: async () => Response.json({ error: { code: 'insufficient_quota', message: 'You exceeded your current quota' } }, { status: 429 }) })
    await expect(run(adapter)).rejects.toMatchObject({ code: 'QUOTA' })
  })
  it('maps a mid-stream insufficient-quota wording to QUOTA', async () => {
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), fetchFn: async () => sseResponse([sse('error', { message: 'insufficient quota' })]) })
    await expect(run(adapter)).rejects.toMatchObject({ code: 'QUOTA' })
  })
  it('keeps the subscription usage-limit family on QUOTA with its plain-language message', async () => {
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), fetchFn: async () => sseResponse([sse('response.failed', { response: { error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'limit reached' } } })]) })
    await expect(run(adapter)).rejects.toMatchObject({ code: 'QUOTA', message: expect.stringContaining('Manage usage') })
  })
})

describe('empty catalog is not cached forever', () => {
  it('rebuilds a saved empty catalog on the next listModels', async () => {
    const store = await signedInStore()
    let calls = 0
    const fetchFn = vi.fn<typeof fetch>(async () => { calls++; return Response.json({ models: calls === 1 ? [] : luna }) })
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn })
    expect(await adapter.listModels('chatgpt')).toEqual([])
    const again = await adapter.listModels('chatgpt')
    expect(again.map(m => m.id)).toEqual(['luna-fixture'])
    expect(calls).toBe(2)
  })
})

describe('degenerate empty completion', () => {
  it('classifies a completed response with an explicit empty output as EMPTY_RESPONSE', async () => {
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), fetchFn: async () => sseResponse([sse('response.completed', { response: { output: [] } })]) })
    await expect(run(adapter)).rejects.toMatchObject({ code: 'EMPTY_RESPONSE' })
  })
  it('still finishes stop for a completed event with no output field', async () => {
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), fetchFn: async () => sseResponse([sse('response.completed', {})]) })
    await run(adapter)
  })
})
