/**
 * The adapter's stream translation: Responses SSE events become harness
 * StreamChunks, provider failures become LlmErrors with the plain-language
 * plan-usage explanation, and the auth boundary holds before any request.
 */
import { describe, expect, it, vi } from 'vitest'
import { AssistantStreamAccumulator, BlockAssembler, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { ChatGptSiwcAdapter } from '../src/adapter.ts'
import { CATALOG_TTL_MS } from 'siwc-core/constants'
import { tempStore, signedInStore } from './store-fixture.ts'

/** Encode one SSE event frame. */
function sse(event: string, payload: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
}

/** A 200 response whose body streams the given SSE frames. */
function sseResponse(frames: readonly string[]): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame))
      controller.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

/** Collect every chunk of one stream attempt. */
async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

/** The signed-in adapter under test, with its fetch faked. */
async function adapterWith(fetchFn: (frames: () => readonly string[]) => Promise<Response>) {
  return new ChatGptSiwcAdapter({ store: await signedInStore(), fetchFn })
}

describe('ChatGptSiwcAdapter stream translation', () => {
  it('seeds a catalog once and resolves model-specific efforts without network requests', async () => {
    const store = await signedInStore()
    const fetchFn = vi.fn<typeof fetch>(async () => Response.json({
      models: [
        { slug: 'terra-fixture', display_name: 'Terra', visibility: 'list',
          supported_reasoning_levels: [{ effort: 'low' }, { effort: 'ultra' }],
          default_reasoning_level: 'low',
          supports_reasoning_summaries: true, supports_reasoning_summary_parameter: true },
        { slug: 'luna-fixture', visibility: 'list', supported_reasoning_levels: [{ effort: 'minimal' }] },
        { slug: 'internal-fixture', visibility: 'list', supported_in_api: false },
      ],
    }))
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn })
    const provider = 'siwc-dsh-core'
    const results = await Promise.all([adapter.listModels(provider), adapter.listModels(provider)])
    expect(results[0].map(row => row.id)).toEqual(['terra-fixture', 'luna-fixture'])
    expect(results[1]).toEqual(results[0])
    expect(fetchFn).toHaveBeenCalledTimes(1)
    const restarted = new ChatGptSiwcAdapter({ store, fetchFn })
    expect((await restarted.resolveModel(provider, 'terra-fixture')).reasoning?.efforts.map(row => row.id)).toEqual(['low', 'ultra'])
    expect((await restarted.resolveModel(provider, 'luna-fixture')).reasoning?.efforts.map(row => row.id)).toEqual(['minimal'])
    expect((await restarted.resolveModel(provider, 'unknown')).reasoning).toBeUndefined()
    await restarted.listModels(provider)
    expect(fetchFn).toHaveBeenCalledTimes(1)
    await restarted.refreshModelCatalog()
    expect(fetchFn).toHaveBeenCalledTimes(2)
    await store.clearTokens((await store.active())!.client_id)
    expect(await restarted.listModels(provider)).toEqual([])
    expect(fetchFn).toHaveBeenCalledTimes(2)
  })
  it.each(['completed', 'incomplete'] as const)('passes sparse %s usage through the native stream boundary', async (status) => {
    const frames = [
      sse('response.reasoning_summary_text.delta', { output_index: 0, delta: 'reason' }),
      sse('response.output_text.delta', { output_index: 1, delta: 'answer' }),
      sse('response.' + status, {
        response: {
          usage: { input_tokens: 4, output_tokens: 2, input_tokens_details: { cached_tokens: 0 } },
          incomplete_details: status === 'incomplete' ? { reason: 'max_output_tokens' } : undefined,
        },
      }),
    ]
    const fetchFn = vi.fn<typeof fetch>(async (_url, init) => {
      expect(JSON.parse(String(init?.body))).toMatchObject({
        reasoning: { effort: 'xhigh', summary: 'auto' },
        store: false,
        stream: true,
      })
      return sseResponse(frames)
    })
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), reasoningEffort: 'xhigh', fetchFn })
    const accumulator = new AssistantStreamAccumulator()
    const assembler = new BlockAssembler()
    let time = 0
    for await (const chunk of adapter.stream({ provider: 'siwc-dsh-core', model: 'gpt-test', messages: [] })) {
      assembler.push(accumulator.push({ time: time++, chunk }).chunk)
    }
    expect(assembler.usage).toStrictEqual({ inputTokens: 4, outputTokens: 2, cacheReadTokens: 0 })
    expect(assembler.blocks()).toStrictEqual([
      { type: 'reasoning', text: 'reason' },
      { type: 'text', text: 'answer' },
    ])
    expect(assembler.finish).toStrictEqual({ kind: status === 'completed' ? 'stop' : 'max-tokens' })
  })

  it('passes a nameless tool delta through the native stream boundary before the final item names it', async () => {
    const frames = [
      sse('response.output_item.added', { output_index: 0, item: { type: 'function_call', call_id: 'call_1' } }),
      sse('response.function_call_arguments.delta', { output_index: 0, delta: '{"a":' }),
      sse('response.function_call_arguments.delta', { output_index: 0, delta: '1}' }),
      sse('response.output_item.done', {
        output_index: 0, item: { type: 'function_call', call_id: 'call_1', name: 'ping', arguments: '{"a":1}' },
      }),
      sse('response.completed', {}),
    ]
    const adapter = await adapterWith(async () => sseResponse(frames))
    const accumulator = new AssistantStreamAccumulator()
    const assembler = new BlockAssembler()
    let time = 0
    for await (const chunk of adapter.stream({ provider: 'siwc-dsh-core', model: 'gpt-test', messages: [] })) {
      assembler.push(accumulator.push({ time: time++, chunk }).chunk)
      if (chunk.type === 'tool-call-delta') expect(Object.hasOwn(chunk, 'name')).toBe(false)
    }
    expect(assembler.blocks()).toStrictEqual([
      { type: 'tool-call', id: 'call_1', name: 'ping', arguments: '{"a":1}' },
    ])
    expect(assembler.finish).toStrictEqual({ kind: 'tool-calls' })
  })
  it('translates a text stream to blocks, usage, and a stop finish', async () => {
    const frames = [
      sse('response.output_text.delta', { output_index: 0, delta: 'Hel' }),
      sse('response.output_text.delta', { output_index: 0, delta: 'lo' }),
      sse('response.completed', {
        response: {
          usage: {
            input_tokens: 100,
            output_tokens: 50,
            total_tokens: 150,
            input_tokens_details: { cached_tokens: 20 },
            output_tokens_details: { reasoning_tokens: 30 },
          },
        },
      }),
    ]
    const adapter = await adapterWith(async () => sseResponse(frames))
    const chunks = await collect(adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] }))
    expect(chunks).toEqual([
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: 'Hel' },
      { type: 'text-delta', index: 0, text: 'lo' },
      { type: 'block-end', index: 0, block: { type: 'text', text: 'Hello' } },
      {
        type: 'usage',
        usage: {
          inputTokens: 80,
          outputTokens: 50,
          totalTokens: 150,
          cacheReadTokens: 20,
          reasoningTokens: 30,
        },
      },
      { type: 'finish', reason: { kind: 'stop' } },
    ])
  })

  it('keeps reasoning and text as separate blocks by output index', async () => {
    const frames = [
      sse('response.reasoning_summary_text.delta', { output_index: 0, delta: 'thinking' }),
      sse('response.output_text.delta', { output_index: 1, delta: 'answer' }),
      sse('response.output_item.done', { output_index: 0, item: { type: 'reasoning', summary: [{ type: 'summary_text', text: 'thinking' }] } }),
      sse('response.output_item.done', { output_index: 1, item: { type: 'message', content: [{ type: 'output_text', text: 'answer' }] } }),
      sse('response.completed', {}),
    ]
    const adapter = await adapterWith(async () => sseResponse(frames))
    const chunks = await collect(adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] }))
    expect(chunks).toEqual([
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 0, text: 'thinking' },
      { type: 'block-start', index: 1, blockType: 'text' },
      { type: 'text-delta', index: 1, text: 'answer' },
      { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'thinking' } },
      { type: 'block-end', index: 1, block: { type: 'text', text: 'answer' } },
      { type: 'finish', reason: { kind: 'stop' } },
    ])
  })

  it('translates a function-call stream to a tool-call block and a tool-calls finish', async () => {
    const frames = [
      sse('response.output_item.added', { output_index: 0, item: { type: 'function_call', call_id: 'call_1', id: 'item_1', name: 'ping' } }),
      sse('response.function_call_arguments.delta', { output_index: 0, delta: '{"a":' }),
      sse('response.function_call_arguments.delta', { output_index: 0, delta: '1}' }),
      sse('response.output_item.done', { output_index: 0, item: { type: 'function_call', call_id: 'call_1', name: 'ping', arguments: '{"a":1}' } }),
      sse('response.completed', {}),
    ]
    const adapter = await adapterWith(async () => sseResponse(frames))
    const chunks = await collect(adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] }))
    expect(chunks).toEqual([
      { type: 'block-start', index: 0, blockType: 'tool-call' },
      { type: 'tool-call-delta', index: 0, id: 'call_1', name: 'ping', argumentsDelta: '{"a":' },
      { type: 'tool-call-delta', index: 0, id: 'call_1', name: 'ping', argumentsDelta: '1}' },
      { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call_1', name: 'ping', arguments: '{"a":1}' } },
      { type: 'finish', reason: { kind: 'tool-calls' } },
    ])
  })

  it('rejects a malformed tool call instead of emitting an empty call id', async () => {
    const frames = [
      sse('response.function_call_arguments.delta', { output_index: 0, delta: '{}' }),
      sse('response.completed', {}),
    ]
    const adapter = await adapterWith(async () => sseResponse(frames))
    await expect(collect(adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] })))
      .rejects.toMatchObject({ code: 'MALFORMED_RESPONSE' })
  })

  it('backfills a message block the deltas never observed', async () => {
    const frames = [
      sse('response.output_item.done', { output_index: 0, item: { type: 'message', content: [{ type: 'output_text', text: 'Hello' }] } }),
      sse('response.completed', {}),
    ]
    const adapter = await adapterWith(async () => sseResponse(frames))
    const chunks = await collect(adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] }))
    expect(chunks).toEqual([
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'block-end', index: 0, block: { type: 'text', text: 'Hello' } },
      { type: 'finish', reason: { kind: 'stop' } },
    ])
  })

  it('translates refusal deltas and reconciles the final refusal content', async () => {
    const frames = [
      sse('response.refusal.delta', { output_index: 0, delta: 'I cannot help with that.' }),
      sse('response.completed', {
        response: {
          output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'I cannot help with that.' }] }],
        },
      }),
    ]
    const adapter = await adapterWith(async () => sseResponse(frames))
    const chunks = await collect(adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] }))
    expect(chunks).toEqual([
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: 'I cannot help with that.' },
      { type: 'block-end', index: 0, block: { type: 'text', text: 'I cannot help with that.' } },
      { type: 'finish', reason: { kind: 'stop' } },
    ])
  })

  it('uses the payload type for default message frames and ignores null JSON safely', async () => {
    const frames = [
      `data: null\n\n`,
      `data: ${JSON.stringify({ type: 'response.completed' })}\n\n`,
    ]
    const adapter = await adapterWith(async () => sseResponse(frames))
    await expect(collect(adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] })))
      .resolves.toEqual([{ type: 'finish', reason: { kind: 'stop' } }])
  })

  it('cancels a still-open transport after receiving a terminal event', async () => {
    let cancelled = false
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(sse('response.completed', {})))
      },
      cancel() { cancelled = true },
    })
    const adapter = new ChatGptSiwcAdapter({
      store: await signedInStore(),
      fetchFn: async () => new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    })
    await collect(adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] }))
    expect(cancelled).toBe(true)
  })

  it('maps a mid-stream plan-usage failure to the plain-language usage-limit error', async () => {
    const frames = [
      sse('response.output_text.delta', { output_index: 0, delta: 'par' }),
      sse('response.failed', { response: { error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'limit reached' } } }),
    ]
    const adapter = await adapterWith(async () => sseResponse(frames))
    await expect(collect(adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] })))
      .rejects.toMatchObject({ code: 'QUOTA', message: expect.stringContaining('Manage usage') })
  })

  it('maps a stream error event to the harness failure code', async () => {
    const frames = [
      sse('response.output_text.delta', { output_index: 0, delta: 'par' }),
      sse('error', { code: 'server_error', message: 'boom' }),
    ]
    const adapter = await adapterWith(async () => sseResponse(frames))
    await expect(collect(adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] })))
      .rejects.toMatchObject({ code: 'SERVER', message: 'boom' })
  })

  it('maps a rate-limit stream error event to the retryable RATE_LIMIT code', async () => {
    const frames = [sse('error', { code: 'rate_limit_exceeded', message: 'slow down' })]
    const adapter = await adapterWith(async () => sseResponse(frames))
    await expect(collect(adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] })))
      .rejects.toMatchObject({ code: 'RATE_LIMIT', message: 'slow down' })
  })

  it('classifies an unhandled provider HTTP status as HTTP_<status>', async () => {
    const adapter = await adapterWith(async () => new Response('bad request', { status: 400 }))
    await expect(collect(adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] })))
      .rejects.toMatchObject({ code: 'HTTP_400', message: 'bad request' })
  })

  it('fails a stream that ends without a terminal event', async () => {
    const frames = [sse('response.output_text.delta', { output_index: 0, delta: 'par' })]
    const adapter = await adapterWith(async () => sseResponse(frames))
    await expect(collect(adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] })))
      .rejects.toMatchObject({ code: 'TRANSPORT', message: expect.stringContaining('ended without a terminal event') })
  })

  it('maps transport read failures to retryable TRANSPORT', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.error(new Error('socket reset')) },
    })
    const adapter = new ChatGptSiwcAdapter({
      store: await signedInStore(),
      fetchFn: async () => new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    })
    await expect(collect(adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] })))
      .rejects.toMatchObject({ code: 'TRANSPORT', message: 'socket reset' })
  })

  it('maps a fetch network failure to retryable TRANSPORT', async () => {
    const adapter = new ChatGptSiwcAdapter({
      store: await signedInStore(),
      fetchFn: async () => { throw new TypeError('fetch failed') },
    })
    await expect(collect(adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] })))
      .rejects.toMatchObject({ code: 'TRANSPORT' })
  })

  it('finishes as aborted once the caller aborts mid-stream', async () => {
    const controller = new AbortController()
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      async start(c) {
        c.enqueue(encoder.encode(sse('response.output_text.delta', { output_index: 0, delta: 'Hel' })))
        await new Promise(resolve => setTimeout(resolve, 20))
        c.enqueue(encoder.encode(sse('response.output_text.delta', { output_index: 0, delta: 'lo' })))
        c.close()
      },
    })
    const adapter = new ChatGptSiwcAdapter({
      store: await signedInStore(),
      fetchFn: async () => new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    })
    const chunks: StreamChunk[] = []
    for await (const chunk of adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [], signal: controller.signal })) {
      chunks.push(chunk)
      if (chunks.length === 2) controller.abort()
    }
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'aborted' } })
  })

   it('refuses to call the provider when plan usage was not granted', async () => {
    const fetchFn = vi.fn()
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore({ plan: false }), fetchFn })
    await expect(collect(adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] })))
      .rejects.toMatchObject({ code: 'AUTH' })
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it('still reads a live-config store and base URL from provider functions', async () => {
    const store = await signedInStore()
    const seenUrls: string[] = []
    const adapter = new ChatGptSiwcAdapter({
      store: () => store,
      apiBaseUrl: () => 'http://127.0.0.1:8787/v1',
      fetchFn: async (input) => {
        seenUrls.push(String(input))
        return sseResponse([sse('response.completed', {})])
      },
    })
    await collect(adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] }))
    expect(seenUrls).toEqual(['http://127.0.0.1:8787/v1/responses'])
  })
})

describe('ChatGptSiwcAdapter auth boundary', () => {
  it('fails as AUTH with no stored credentials, before any request', async () => {
    const adapter = new ChatGptSiwcAdapter({ store: tempStore(), fetchFn: vi.fn() })
    const chunks: unknown[] = []
    await expect(async () => {
      for await (const chunk of adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] })) {
        chunks.push(chunk)
      }
    }).rejects.toMatchObject({ code: 'AUTH' })
    expect(chunks).toEqual([])
  })

  it('advertises no models when signed out and nothing is cached', async () => {
    const adapter = new ChatGptSiwcAdapter({ store: tempStore(), fetchFn: vi.fn() })
    await expect(adapter.listModels('chatgpt')).resolves.toEqual([])
  })
})

describe('catalog freshness (TTL + ETag revalidation)', () => {
  /** A 200 subscription-catalog response with one listed model. */
  const catalogResponse = (slug: string, etag?: string) => new Response(
    JSON.stringify({ models: [{ slug, display_name: slug, visibility: 'list' }] }),
    { status: 200, headers: { 'content-type': 'application/json', ...(etag === undefined ? {} : { etag }) } },
  )
  /** Let the unref'd 0ms background timer and its file I/O settle. */
  const tick = () => new Promise(resolve => setTimeout(resolve, 50))
  /** Age the stored catalog past the TTL without changing its rows. */
  const age = async (store: Awaited<ReturnType<typeof signedInStore>>, etag?: string) => {
    const account = (await store.active())!
    await store.saveModels(account, account.modelsEndpoint!, account.models!, { fetchedAt: Date.now() - CATALOG_TTL_MS - 1000, etag })
  }

  it('serves a stale catalog from last-good rows and revalidates in the background', async () => {
    const store = await signedInStore()
    let calls = 0
    const fetchFn = vi.fn<typeof fetch>(async () => { calls += 1; return catalogResponse(calls === 1 ? 'old-model' : 'new-model') })
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn })
    await adapter.refreshModelCatalog()
    expect(calls).toBe(1)
    await age(store)
    const served = await adapter.listModels('chatgpt')
    expect(served.map(row => row.id)).toEqual(['old-model'])
    await tick()
    expect(calls).toBe(2)
    expect((await store.active())!.models!.map(m => m.slug)).toEqual(['new-model'])
  })

  it('a fresh catalog stays warm: no background fetch within the TTL', async () => {
    const store = await signedInStore()
    const fetchFn = vi.fn<typeof fetch>(async () => catalogResponse('warm-model'))
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn })
    await adapter.refreshModelCatalog()
    await adapter.listModels('chatgpt')
    await tick()
    expect(fetchFn).toHaveBeenCalledTimes(1)
  })

  it('a 304 revalidation keeps the last-good rows and extends freshness', async () => {
    const store = await signedInStore()
    let calls = 0
    const offered: (string | undefined)[] = []
    const fetchFn = vi.fn<typeof fetch>(async (_input, init) => {
      calls += 1
      offered.push((init?.headers as Record<string, string>)['if-none-match'])
      if (calls === 1) return catalogResponse('keep-model', 'W/"v1"')
      return new Response(null, { status: 304 })
    })
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn })
    await adapter.refreshModelCatalog()
    expect((await store.active())!.modelsEtag).toBe('W/"v1"')
    await age(store, 'W/"v1"')
    expect((await adapter.listModels('chatgpt')).map(row => row.id)).toEqual(['keep-model'])
    await tick()
    expect(calls).toBe(2)
    expect(offered).toEqual([undefined, 'W/"v1"'])
    const after = (await store.active())!
    expect(after.models!.map(m => m.slug)).toEqual(['keep-model'])
    expect(after.modelsEtag).toBe('W/"v1"')
    expect(after.modelsFetchedAt!).toBeGreaterThan(Date.now() - CATALOG_TTL_MS)
  })

  it('a failed background refresh keeps the last-good catalog untouched', async () => {
    const store = await signedInStore()
    let calls = 0
    const fetchFn = vi.fn<typeof fetch>(async () => {
      calls += 1
      if (calls === 1) return catalogResponse('survivor-model')
      return new Response('busy', { status: 503 })
    })
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn })
    await adapter.refreshModelCatalog()
    await age(store)
    expect((await adapter.listModels('chatgpt')).map(row => row.id)).toEqual(['survivor-model'])
    await tick()
    expect(calls).toBe(2)
    const after = (await store.active())!
    expect(after.models!.map(m => m.slug)).toEqual(['survivor-model'])
    expect(after.modelsFetchedAt!).toBeLessThan(Date.now() - CATALOG_TTL_MS)
  })

  it('an empty catalog response never displaces non-empty last-good rows', async () => {
    const store = await signedInStore()
    let calls = 0
    const fetchFn = vi.fn<typeof fetch>(async () => {
      calls += 1
      return calls === 1 ? catalogResponse('kept-model') : Response.json({ models: [] })
    })
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn })
    await adapter.refreshModelCatalog()
    const kept = await adapter.refreshModelCatalog()
    expect(kept.map(m => m.slug)).toEqual(['kept-model'])
    expect((await store.active())!.models!.map(m => m.slug)).toEqual(['kept-model'])
  })
})

describe('catalog capacity declarations', () => {
  it('declares contextWindow only when the catalog disclosed it', async () => {
    const store = await signedInStore()
    const fetchFn = vi.fn<typeof fetch>(async () => Response.json({ models: [
      { slug: 'sized-model', visibility: 'list', context_window: 272000 },
      { slug: 'unsized-model', visibility: 'list' },
    ] }))
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn })
    await adapter.refreshModelCatalog()
    expect((await adapter.resolveModel('chatgpt', 'sized-model')).context).toEqual({ contextWindow: 272000 })
    expect((await adapter.resolveModel('chatgpt', 'unsized-model')).context).toBeUndefined()
    expect((await adapter.resolveModel('chatgpt', 'unknown-model')).context).toBeUndefined()
  })

  it('modalities are derived: only a row that discloses image input is image-capable', async () => {
    const store = await signedInStore()
    const fetchFn = vi.fn<typeof fetch>(async () => Response.json({ models: [
      { slug: 'vision-model', visibility: 'list', input_modalities: ['text', 'image'] },
      { slug: 'silent-model', visibility: 'list' },
    ] }))
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn })
    const listed = await adapter.listModels('chatgpt')
    expect(listed.map(row => row.inputModalities)).toEqual([['text', 'image'], ['text']])
    expect((await adapter.resolveModel('chatgpt', 'vision-model')).inputModalities).toEqual(['text', 'image'])
    expect((await adapter.resolveModel('chatgpt', 'silent-model')).inputModalities).toEqual(['text'])
    // The advertised fact is stored verbatim in the catalog.
    expect((await store.active())!.models!.find(m => m.slug === 'vision-model')!.inputModalities).toEqual(['text', 'image'])
  })
})

describe('modelOverrides & contextBudget (user metadata and clamping)', () => {
  it('gives modelOverrides precedence over contextBudget and catalog, clamped <= catalog contextWindow', async () => {
    const store = await signedInStore()
    const fetchFn = vi.fn<typeof fetch>(async () => Response.json({ models: [
      { slug: 'sized-model', visibility: 'list', context_window: 272000, max_context_window: 872000 },
      { slug: 'clamped-model', visibility: 'list', context_window: 272000, max_context_window: 872000 },
      { slug: 'budget-model', visibility: 'list', context_window: 500000 },
      { slug: 'unsized-model', visibility: 'list' },
    ] }))
    const adapter = new ChatGptSiwcAdapter({
      store,
      fetchFn,
      contextBudget: 300000,
      modelOverrides: {
        'sized-model': { contextWindow: 111 },
        'clamped-model': { contextWindow: 500000 },
        'unsized-model': { contextWindow: 222 },
        'uncataloged-model': { contextWindow: 333 },
      },
    })
    await adapter.refreshModelCatalog()
    expect((await adapter.resolveModel('chatgpt', 'sized-model')).context).toEqual({ contextWindow: 111 })
    expect((await adapter.resolveModel('chatgpt', 'clamped-model')).context).toEqual({ contextWindow: 272000 })
    expect((await adapter.resolveModel('chatgpt', 'budget-model')).context).toEqual({ contextWindow: 300000 })
    expect((await adapter.resolveModel('chatgpt', 'unsized-model')).context).toEqual({ contextWindow: 222 })
    expect((await adapter.resolveModel('chatgpt', 'uncataloged-model')).context).toEqual({ contextWindow: 333 })
  })

  it('passes description and effortDescriptions through listModels/resolveModel without exposing maxContextWindow', async () => {
    const store = await signedInStore()
    const fetchFn = vi.fn<typeof fetch>(async () => Response.json({ models: [
      {
        slug: 'rich-model',
        display_name: 'Rich Model',
        visibility: 'list',
        description: 'Flagship reasoning model',
        context_window: 272000,
        max_context_window: 872000,
        supported_reasoning_levels: [
          { effort: 'low', description: 'Fast pass' },
          { effort: 'high', description: 'Thorough pass' },
        ],
      },
    ] }))
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn })
    const listed = await adapter.listModels('chatgpt')
    expect(listed).toEqual([
      {
        provider: 'chatgpt',
        id: 'rich-model',
        name: 'Rich Model',
        description: 'Flagship reasoning model',
        inputModalities: ['text'],
      },
    ])
    expect('context' in listed[0]!).toBe(false)
    expect('maxContextWindow' in listed[0]!).toBe(false)
    const resolved = await adapter.resolveModel('chatgpt', 'rich-model')
    expect(resolved.description).toBe('Flagship reasoning model')
    expect(resolved.context).toEqual({ contextWindow: 272000 })
    expect(resolved.reasoning?.efforts).toEqual([
      { id: 'low', name: 'low', description: 'Fast pass' },
      { id: 'high', name: 'high', description: 'Thorough pass' },
    ])
  })

  it('fills efforts only when the catalog is silent, filtered to the known vocabulary', async () => {
    const store = await signedInStore()
    const fetchFn = vi.fn<typeof fetch>(async () => Response.json({ models: [
      { slug: 'queried-model', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }] },
      { slug: 'silent-model', visibility: 'list' },
    ] }))
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn, modelOverrides: {
      'queried-model': { efforts: ['high'] },
      'silent-model': { efforts: ['high', 'mega'] },
    } })
    await adapter.refreshModelCatalog()
    expect((await adapter.resolveModel('chatgpt', 'queried-model')).reasoning?.efforts.map(e => e.id)).toEqual(['low'])
    expect((await adapter.resolveModel('chatgpt', 'silent-model')).reasoning?.efforts.map(e => e.id)).toEqual(['high'])
  })

  it('ignores malformed override windows and honors a live overrides source', async () => {
    const store = await signedInStore()
    let overrides: Record<string, { contextWindow?: number }> = { m: { contextWindow: 0 } }
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn: vi.fn<typeof fetch>(), modelOverrides: () => overrides })
    expect((await adapter.resolveModel('chatgpt', 'm')).context).toBeUndefined()
    overrides = { m: { contextWindow: 400000 } }
    expect((await adapter.resolveModel('chatgpt', 'm')).context).toEqual({ contextWindow: 400000 })
  })
})


describe('local spend meter', () => {
  const usageFrames = (input: number, cached: number, output: number, reasoning: number) => [
    sse('response.output_text.delta', { output_index: 0, delta: 'answer' }),
    sse('response.completed', { response: { usage: { input_tokens: input, output_tokens: output, input_tokens_details: { cached_tokens: cached }, output_tokens_details: { reasoning_tokens: reasoning } } } }),
  ]
  const settle = () => new Promise(resolve => setTimeout(resolve, 50))
  // Spend writes are fire-and-forget; wait for the recorded condition rather
  // than a fixed sleep so the assertion never races the writer-lock disk write.
  const waitForUsage = async (store: Awaited<ReturnType<typeof signedInStore>>, requests: number): Promise<void> => {
    const deadline = Date.now() + 2000
    while (Date.now() < deadline) {
      if (((await store.active())?.usage?.requests ?? 0) >= requests) return
      await new Promise(resolve => setTimeout(resolve, 5))
    }
  }

  it('records provider-reported spend into the account store on completion', async () => {
    const store = await signedInStore()
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn: vi.fn<typeof fetch>(async () => sseResponse(usageFrames(100, 40, 20, 8))) })
    await collect(adapter.stream({ provider: 'siwc-dsh-core', model: 'gpt-test', messages: [] }))
    await waitForUsage(store, 1)
    const usage = (await store.active())?.usage
    expect(usage).toMatchObject({ requests: 1, inputTokens: 60, cacheReadTokens: 40, outputTokens: 20, reasoningTokens: 8 })
    expect(usage?.since).toBeDefined()
    expect(usage?.lastAt).toBeDefined()
  })

  it('accumulates across responses and records an incomplete response too', async () => {
    const store = await signedInStore()
    const frames = [
      sse('response.output_text.delta', { output_index: 0, delta: 'partial' }),
      sse('response.incomplete', { response: { usage: { input_tokens: 50, output_tokens: 10, input_tokens_details: { cached_tokens: 5 } }, incomplete_details: { reason: 'max_output_tokens' } } }),
    ]
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn: vi.fn<typeof fetch>(async () => sseResponse(frames)) })
    await collect(adapter.stream({ provider: 'siwc-dsh-core', model: 'gpt-test', messages: [] }))
    await collect(adapter.stream({ provider: 'siwc-dsh-core', model: 'gpt-test', messages: [] }))
    await waitForUsage(store, 2)
    expect((await store.active())?.usage).toMatchObject({ requests: 2, inputTokens: 90, cacheReadTokens: 10, outputTokens: 20, reasoningTokens: 0 })
  })

  it('a failing spend write never breaks the stream', async () => {
    const store = await signedInStore()
    vi.spyOn(store, 'recordUsage').mockRejectedValue(new Error('disk full'))
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn: vi.fn<typeof fetch>(async () => sseResponse(usageFrames(10, 0, 5, 0))) })
    const chunks = await collect(adapter.stream({ provider: 'siwc-dsh-core', model: 'gpt-test', messages: [] }))
    expect(chunks.some(chunk => chunk.type === 'usage')).toBe(true)
    expect(chunks[chunks.length - 1]!.type).toBe('finish')
    await settle()
  })
})


describe('serviceTier gating, 400 fallback, 401 ordering, and passive usage headers', () => {
  const catalogWithTier = async (store: Awaited<ReturnType<typeof signedInStore>>, withPriority: boolean) => {
    const account = (await store.active())!
    await store.saveModels(account, 'https://api.openai.com/v1/models', [{
      slug: 'gpt-test',
      displayName: 'GPT Test',
      visibility: 'list',
      ...(withPriority ? { serviceTiers: [{ id: 'priority', name: 'Fast' }] } : {}),
    }])
  }

  it('omits service_tier when serviceTier is default or model lacks priority support', async () => {
    const bodies: Record<string, unknown>[] = []
    const fetchFn = vi.fn<typeof fetch>(async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      return sseResponse([sse('response.completed', {})])
    })

    const storeA = await signedInStore()
    await catalogWithTier(storeA, true)
    const defaultAdapter = new ChatGptSiwcAdapter({ store: storeA, serviceTier: 'default', fetchFn })
    await collect(defaultAdapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] }))
    expect(Object.hasOwn(bodies[0]!, 'service_tier')).toBe(false)

    const storeB = await signedInStore()
    await catalogWithTier(storeB, false)
    const unsupportedAdapter = new ChatGptSiwcAdapter({ store: storeB, serviceTier: 'priority', fetchFn })
    await collect(unsupportedAdapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] }))
    expect(Object.hasOwn(bodies[1]!, 'service_tier')).toBe(false)
  })

  it('sends service_tier:priority when eligible, and on 400 service_tier drains body, persists unsupported mark across refreshes, and retries once', async () => {
    const store = await signedInStore()
    await catalogWithTier(store, true)
    const cancelSpy = vi.spyOn(ReadableStream.prototype, 'cancel')
    const bodies: Record<string, unknown>[] = []
    let responseCall = 0
    const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/models')) {
        return Response.json({ models: [{ slug: 'gpt-test', visibility: 'list', service_tiers: [{ id: 'priority' }] }] })
      }
      responseCall += 1
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
      if (responseCall === 1) {
        return new Response(
          JSON.stringify({ error: { param: 'service_tier', message: 'Invalid service_tier priority' } }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        )
      }
      return sseResponse([sse('response.output_text.delta', { output_index: 0, delta: 'ok' }), sse('response.completed', {})])
    })

    const adapter = new ChatGptSiwcAdapter({ store, serviceTier: 'priority', fetchFn })
    try {
      const chunks = await collect(adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] }))
      expect(chunks.some(c => c.type === 'text-delta' && c.text === 'ok')).toBe(true)
      expect(responseCall).toBe(2)
      expect(bodies[0]!.service_tier).toBe('priority')
      expect(Object.hasOwn(bodies[1]!, 'service_tier')).toBe(false)
      expect(cancelSpy).toHaveBeenCalled()
    } finally {
      cancelSpy.mockRestore()
    }

    // Persisted unsupportedServiceTiers survives subsequent catalog refreshes
    await adapter.refreshModelCatalog()
    const storedModel = (await store.active())!.models!.find(m => m.slug === 'gpt-test')
    expect(storedModel?.unsupportedServiceTiers).toEqual(['priority'])

    // Next stream call omits service_tier upfront (1 fetch, no 400 roundtrip)
    await collect(adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] }))
    expect(responseCall).toBe(3)
    expect(Object.hasOwn(bodies[2]!, 'service_tier')).toBe(false)
  })

  it('never loops if the one-shot service_tier retry also returns 400', async () => {
    const store = await signedInStore()
    await catalogWithTier(store, true)
    let calls = 0
    const fetchFn = vi.fn<typeof fetch>(async () => {
      calls += 1
      return new Response(JSON.stringify({ error: { param: 'service_tier', message: 'still rejected' } }), { status: 400 })
    })
    const adapter = new ChatGptSiwcAdapter({ store, serviceTier: 'priority', fetchFn })
    await expect(collect(adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] })))
      .rejects.toMatchObject({ code: 'HTTP_400' })
    expect(calls).toBe(2)
  })

  it('orders 401 token refresh before 400 service_tier fallback (401 -> 400 -> 200)', async () => {
    const store = await signedInStore()
    await catalogWithTier(store, true)
    const sent: { auth: string; body: Record<string, unknown> }[] = []
    let responsesCalls = 0
    const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input)
      if (url.includes('/oauth/token')) {
        return Response.json({ access_token: 'at-refreshed', refresh_token: 'rt-2', token_type: 'bearer', expires_in: 3600, scope: 'openid offline_access chatgpt.tokens.use.direct' })
      }
      if (url.endsWith('/responses')) {
        responsesCalls += 1
        const headers = init?.headers as Record<string, string>
        sent.push({ auth: headers.authorization, body: JSON.parse(String(init?.body)) as Record<string, unknown> })
        if (responsesCalls === 1) return new Response('expired', { status: 401 })
        if (responsesCalls === 2) return new Response(JSON.stringify({ detail: 'unsupported service_tier' }), { status: 400 })
        return sseResponse([sse('response.completed', {})])
      }
      return Response.json({})
    })
    const adapter = new ChatGptSiwcAdapter({ store, serviceTier: 'priority', fetchFn })
    const chunks = await collect(adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] }))
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    expect(responsesCalls).toBe(3)
    expect(sent[0]!.auth).toBe('Bearer at-1')
    expect(sent[0]!.body.service_tier).toBe('priority')
    expect(sent[1]!.auth).toBe('Bearer at-refreshed')
    expect(sent[1]!.body.service_tier).toBe('priority')
    expect(sent[2]!.auth).toBe('Bearer at-refreshed')
    expect(Object.hasOwn(sent[2]!.body, 'service_tier')).toBe(false)
  })

  it('retries even if store.modify fails and reconstructs non-service_tier 400 without .clone()', async () => {
    const storeA = await signedInStore()
    await catalogWithTier(storeA, true)
    vi.spyOn(storeA, 'modify').mockRejectedValueOnce(new Error('disk full'))
    let callsA = 0
    const adapterA = new ChatGptSiwcAdapter({
      store: storeA,
      serviceTier: 'priority',
      fetchFn: vi.fn<typeof fetch>(async () => {
        callsA += 1
        if (callsA === 1) return new Response(JSON.stringify({ error: { param: 'service_tier', message: 'bad tier' } }), { status: 400 })
        return sseResponse([sse('response.completed', {})])
      }),
    })
    const chunksA = await collect(adapterA.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] }))
    expect(chunksA.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    expect(callsA).toBe(2)

    const storeB = await signedInStore()
    await catalogWithTier(storeB, true)
    const payloadB = JSON.stringify({ error: { code: 'context_length_exceeded', message: 'too long' } })
    let readUsed = false
    const noCloneResponse = {
      status: 400,
      ok: false,
      get bodyUsed() { return readUsed },
      headers: new Headers({ 'x-request-id': 'req-noclone' }),
      text: async () => { readUsed = true; return payloadB },
    } as unknown as Response
    const adapterB = new ChatGptSiwcAdapter({
      store: storeB,
      serviceTier: 'priority',
      fetchFn: vi.fn<typeof fetch>(async () => noCloneResponse),
    })
    await expect(collect(adapterB.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] })))
      .rejects.toMatchObject({ code: 'CONTEXT_WINDOW_EXCEEDED', message: 'too long' })
  })

  it('passively captures non-secret x-codex-* / x-ratelimit-* headers on 2xx and persists usageWindow', async () => {
    const store = await signedInStore()
    const adapter = new ChatGptSiwcAdapter({
      store,
      fetchFn: vi.fn<typeof fetch>(async () => {
        const res = sseResponse([sse('response.completed', {})])
        return new Response(res.body, {
          status: 200,
          headers: {
            'content-type': 'text/event-stream',
            'x-codex-primary-used-percent': '42',
            'x-codex-primary-window-minutes': '300',
            'x-codex-primary-reset-after-seconds': '1800',
            'x-codex-secondary-used-percent': '12',
            'x-codex-secondary-reset-at': '1796200000',
            'x-ratelimit-remaining-requests': '99',
            'x-codex-turn-state': 'opaque-turn-state',
            'x-ratelimit-secret-leak': 'Bearer at-1',
          },
        })
      }),
    })
    await collect(adapter.stream({ provider: 'chatgpt', model: 'gpt-test', messages: [] }))
    expect(adapter.lastUsageWindow).toMatchObject({
      primary: { usedPercent: 42, windowMinutes: 300, resetAfterSeconds: 1800 },
      secondary: { usedPercent: 12 },
      headers: {
        'x-codex-primary-used-percent': '42',
        'x-codex-primary-window-minutes': '300',
        'x-codex-primary-reset-after-seconds': '1800',
        'x-codex-secondary-used-percent': '12',
        'x-ratelimit-remaining-requests': '99',
      },
    })
    expect(adapter.lastUsageWindow?.headers).not.toHaveProperty('x-codex-turn-state')
    expect(adapter.lastUsageWindow?.headers).not.toHaveProperty('x-ratelimit-secret-leak')
    await vi.waitFor(async () => {
      expect((await store.active())?.usageWindow?.primary?.usedPercent).toBe(42)
    })
  })
})
