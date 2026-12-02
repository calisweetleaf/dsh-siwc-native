/**
 * Pre-header admission deadline, ported from the published 2.0.0 adapter (which
 * 2.0.2 reverted). A POST that never returns HTTP headers is bounded, named, and
 * never retried: its fate is unknown, so a second send could spend plan usage
 * twice. Also covers the two adjacent classifications 2.0.0 separated out --
 * a 2xx with no body, and a caller abort that arrives as a socket rejection.
 *
 * Every fetch here is a local fake and every token is a fixture string. No real
 * endpoint or account is touched.
 */
import { describe, expect, it } from 'vitest'
import { MessageId } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, Message, StreamChunk } from '@deepseek-ai/dsh-llm'
import { ChatGptSiwcAdapter } from '../src/adapter.ts'
import { signedInStore } from './store-fixture.ts'

const user = (id: string, text: string): Message => ({ id: MessageId(id), role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } } as Message)
const base: GenerateOptions = { provider: 'siwc-dsh-core', model: 'gpt-test', messages: [user('u1', 'hi')] }

function sse(event: string, payload: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
}
const enc = new TextEncoder()
const completedFrame = sse('response.completed', { response: { usage: { input_tokens: 1, output_tokens: 1 } } })

function sseResponse(frames: readonly string[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(enc.encode(frame))
      controller.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

async function collect(adapter: ChatGptSiwcAdapter, options: GenerateOptions = base): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of adapter.stream(options)) chunks.push(chunk)
  return chunks
}

async function catchErr(adapter: ChatGptSiwcAdapter, options: GenerateOptions = base): Promise<{ code?: string; message?: string }> {
  try {
    await collect(adapter, options)
  } catch (err) {
    return err as { code?: string; message?: string }
  }
  throw new Error('expected the stream to fail')
}

/** The terminal chunk, typed narrowly enough to assert on. */
function lastFinish(chunks: readonly StreamChunk[]): { kind?: string; code?: string } {
  const last = chunks[chunks.length - 1] as { type?: string; reason?: { kind?: string; failure?: { code?: string } } } | undefined
  expect(last?.type).toBe('finish')
  return { kind: last?.reason?.kind, code: last?.reason?.failure?.code }
}

/** A /responses fetch that never settles until its own signal aborts. */
function hangingResponses(): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).endsWith('/responses')) return Response.json({})
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal
      const abort = (): void => reject(new DOMException('the operation was aborted', 'AbortError'))
      if (signal?.aborted) { abort(); return }
      signal?.addEventListener('abort', abort, { once: true })
    })
  }) as typeof fetch
}

const tokenOk = (): Response => Response.json({
  access_token: 'at-2', refresh_token: 'rt-2', token_type: 'bearer', expires_in: 3600,
  scope: 'openid offline_access chatgpt.tokens.use.direct',
})

describe('pre-header admission deadline', () => {
  it('names a header timeout and never retries the ambiguous POST', async () => {
    let responsesCalls = 0
    const hang = hangingResponses()
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/responses')) responsesCalls++
      return hang(input, init)
    }) as typeof fetch
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), streamIdleTimeoutMs: 25, fetchFn })
    const err = await catchErr(adapter)
    expect(err.code).toBe('TIMEOUT')
    expect(err.message).toContain('waiting for the Responses HTTP headers')
    expect(err.message).toContain('25 ms')
    expect(responsesCalls).toBe(1)
  })

  it('classifies a connection failure before headers as TRANSPORT, not a timeout', async () => {
    let responsesCalls = 0
    const fetchFn = (async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/responses')) { responsesCalls++; throw new TypeError('fetch failed') }
      return Response.json({})
    }) as typeof fetch
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), streamIdleTimeoutMs: 25, fetchFn })
    const err = await catchErr(adapter)
    expect(err.code).toBe('TRANSPORT')
    expect(err.message).toContain('before receiving HTTP headers')
    expect(responsesCalls).toBe(1)
  })

  it('finishes aborted when the caller aborts before headers arrive', async () => {
    const controller = new AbortController()
    const adapter = new ChatGptSiwcAdapter({
      store: await signedInStore(), streamIdleTimeoutMs: 5_000, fetchFn: hangingResponses(),
    })
    const pending = collect(adapter, { ...base, signal: controller.signal })
    setTimeout(() => controller.abort(), 10)
    expect(lastFinish(await pending)).toEqual({ kind: 'aborted', code: 'ABORTED' })
  })

  it('bounds the 401 retry as well, without turning it into an AUTH failure', async () => {
    let responsesCalls = 0
    const hang = hangingResponses()
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/responses')) {
        responsesCalls++
        return responsesCalls === 1 ? new Response('token refused', { status: 401 }) : hang(input, init)
      }
      if (url.includes('/oauth/token')) return tokenOk()
      return Response.json({})
    }) as typeof fetch
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), streamIdleTimeoutMs: 25, fetchFn })
    const err = await catchErr(adapter)
    expect(err.code).toBe('TIMEOUT')
    expect(responsesCalls).toBe(2)
  })

  it('bounds the wait for headers, not the lifetime of the stream', async () => {
    // Headers arrive at once; the body then takes far longer than the 40 ms
    // header budget, staying active every 10 ms so the idle watchdog never trips.
    let emitted = 0
    const fetchFn = (async (input: RequestInfo | URL) => {
      if (!String(input).endsWith('/responses')) return Response.json({})
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          await new Promise(resolve => setTimeout(resolve, 10))
          if (emitted < 6) {
            controller.enqueue(enc.encode(sse('response.output_text.delta', { output_index: 0, delta: 'x' })))
            emitted++
          } else {
            controller.enqueue(enc.encode(completedFrame))
            controller.close()
          }
        },
      })
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }) as typeof fetch
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), streamIdleTimeoutMs: 40, fetchFn })
    const chunks = await collect(adapter)
    // The harness names a completed response's terminal reason 'stop'.
    expect(lastFinish(chunks).kind).toBe('stop')
    expect(emitted).toBe(6)
  })

  it('leaves a non-2xx admission failure classified exactly as before', async () => {
    const fetchFn = (async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/responses')) {
        return new Response('upstream exploded', { status: 500, headers: { 'x-request-id': 'req-500' } })
      }
      return Response.json({})
    }) as typeof fetch
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), streamIdleTimeoutMs: 25, fetchFn })
    const err = await catchErr(adapter) as { code?: string; failure?: { requestId?: string } }
    expect(err.code).toBe('SERVER')
    expect(err.failure?.requestId).toBe('req-500')
  })
})

describe('admission classifications separated from the header wait', () => {
  it('treats a 2xx with no body as a malformed response, not a refused admission', async () => {
    const fetchFn = (async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/responses')) return new Response(null, { status: 200 })
      return Response.json({})
    }) as typeof fetch
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), fetchFn })
    const err = await catchErr(adapter)
    expect(err.code).toBe('MALFORMED_RESPONSE')
    expect(err.message).toBe('the Responses API returned no stream body')
  })

  it('finishes aborted when the abort reaches the reader as a socket rejection', async () => {
    const controller = new AbortController()
    const fetchFn = (async (input: RequestInfo | URL) => {
      if (!String(input).endsWith('/responses')) return Response.json({})
      // No frame is ever enqueued, so the only way out of the pending read is
      // the rejection below -- the stream-read catch, not the per-event check.
      const stream = new ReadableStream<Uint8Array>({
        start(streamController) {
          controller.signal.addEventListener('abort', () => streamController.error(new Error('socket died mid-body')), { once: true })
        },
      })
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }) as typeof fetch
    const adapter = new ChatGptSiwcAdapter({ store: await signedInStore(), fetchFn })
    const pending = collect(adapter, { ...base, signal: controller.signal })
    setTimeout(() => controller.abort(), 15)
    expect(lastFinish(await pending)).toEqual({ kind: 'aborted', code: 'ABORTED' })
  })
})
