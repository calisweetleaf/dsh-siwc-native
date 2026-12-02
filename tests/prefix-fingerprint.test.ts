/**
 * Prefix-fingerprint instrument contract (patch 0004):
 * - fingerprints are stable per field and sensitive to instructions, tool
 *   bytes, and each input item (order included);
 * - firstPrefixDiff names the first differing field; an append-only tail keeps
 *   the shared prefix intact (null diff);
 * - the tracker isolates sessions by prompt_cache_key and reports raw
 *   cached/input tokens;
 * - the adapter sink is a pure side-channel: it emits a record on usage and
 *   leaves the StreamChunk[] byte-identical to a run without the sink.
 */
import { describe, expect, it, vi } from 'vitest'
import { MessageId } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, Message, SessionId, StreamChunk } from '@deepseek-ai/dsh-llm'
import { ChatGptSiwcAdapter } from '../src/adapter.ts'
import { fingerprintRequest, firstPrefixDiff, PrefixCacheTracker } from '../src/prefix-fingerprint.ts'
import type { PrefixCacheRecord, RequestFingerprint } from '../src/prefix-fingerprint.ts'
import type { ResponsesRequest } from '../src/serialize.ts'
import { signedInStore } from './store-fixture.ts'

const sid = 'session-abc' as unknown as SessionId
const user = (id: string, text: string): Message => ({ id: MessageId(id), role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } } as Message)
const item = (text: string) => ({ type: 'message' as const, role: 'user' as const, content: [{ type: 'input_text' as const, text }] })
const body = (over: Partial<ResponsesRequest> = {}): ResponsesRequest => ({
  model: 'gpt-test',
  input: [item('hi')],
  store: false,
  stream: true,
  ...over,
})
const tool = (name: string) => ({ type: 'function' as const, name, description: 'd', parameters: {} })

function sse(event: string, payload: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
}
function sseResponse(frames: readonly string[]): Response {
  const enc = new TextEncoder()
  return new Response(new ReadableStream<Uint8Array>({ start(c) { for (const f of frames) c.enqueue(enc.encode(f)); c.close() } }), { status: 200 })
}
const completedFrames = (cached: number, input: number) => [
  sse('response.output_text.delta', { output_index: 0, delta: 'ok' }),
  sse('response.completed', { response: { usage: { input_tokens: input, input_tokens_details: { cached_tokens: cached }, output_tokens: 5 } } }),
]
const base: GenerateOptions = { provider: 'siwc-dsh-core', model: 'gpt-test', messages: [user('u1', 'hi')] }

describe('fingerprintRequest', () => {
  it('is deterministic and stable for equal bodies', () => {
    expect(fingerprintRequest(body())).toEqual(fingerprintRequest(body()))
  })
  it('hashes instructions, tools, and each input item; absent fields are null', () => {
    const fp = fingerprintRequest(body())
    expect(fp.instructions).toBeNull()
    expect(fp.tools).toBeNull()
    expect(fp.input).toHaveLength(1)
    expect(fp.input[0]).toMatch(/^[0-9a-f]{16}$/u)
    const full = fingerprintRequest(body({ instructions: 'P', tools: [tool('ping')], input: [item('a'), item('b')] }))
    expect(full.instructions).toMatch(/^[0-9a-f]{16}$/u)
    expect(full.tools).toMatch(/^[0-9a-f]{16}$/u)
    expect(full.input).toHaveLength(2)
  })
  it('changes the instructions digest when instructions change, leaving tools/input stable', () => {
    const a = fingerprintRequest(body({ instructions: 'P1', tools: [tool('ping')], input: [item('a')] }))
    const b = fingerprintRequest(body({ instructions: 'P2', tools: [tool('ping')], input: [item('a')] }))
    expect(a.instructions).not.toBe(b.instructions)
    expect(a.tools).toBe(b.tools)
    expect(a.input).toEqual(b.input)
  })
  it('changes the tools digest when tool bytes change', () => {
    const a = fingerprintRequest(body({ tools: [tool('ping')] }))
    const b = fingerprintRequest(body({ tools: [tool('pong')] }))
    expect(a.tools).not.toBe(b.tools)
  })
  it('changes only the affected input item digest', () => {
    const a = fingerprintRequest(body({ input: [item('a'), item('b')] }))
    const b = fingerprintRequest(body({ input: [item('a'), item('B')] }))
    expect(a.input[0]).toBe(b.input[0])
    expect(a.input[1]).not.toBe(b.input[1])
  })
  it('is order-sensitive across input items', () => {
    const a = fingerprintRequest(body({ input: [item('a'), item('b')] }))
    const b = fingerprintRequest(body({ input: [item('b'), item('a')] }))
    expect(a.input).not.toEqual(b.input)
  })
})

describe('firstPrefixDiff', () => {
  const fp = (over: Partial<ResponsesRequest> = {}): RequestFingerprint => fingerprintRequest(body(over))
  it('returns null for identical prefixes', () => {
    expect(firstPrefixDiff(fp(), fp())).toBeNull()
  })
  it('names instructions when they differ', () => {
    const d = firstPrefixDiff(fp({ instructions: 'P1' }), fp({ instructions: 'P2' }))
    expect(d?.field).toBe('instructions')
  })
  it('names tools when they differ', () => {
    const d = firstPrefixDiff(fp({ tools: [tool('ping')] }), fp({ tools: [tool('pong')] }))
    expect(d?.field).toBe('tools')
  })
  it('names the first differing input item with its index', () => {
    const d = firstPrefixDiff(fp({ input: [item('a'), item('b')] }), fp({ input: [item('a'), item('B')] }))
    expect(d).toMatchObject({ field: 'input', index: 1 })
  })
  it('returns null for an append-only tail (shared prefix intact)', () => {
    const prev = fp({ input: [item('a')] })
    const next = fp({ input: [item('a'), item('b')] })
    expect(firstPrefixDiff(prev, next)).toBeNull()
  })
})

describe('PrefixCacheTracker', () => {
  it('reports raw cached/input tokens and no diff on the first request', () => {
    const t = new PrefixCacheTracker()
    const r = t.observe(body({ prompt_cache_key: 'session-abc' }), { input_tokens: 100, input_tokens_details: { cached_tokens: 80 } })
    expect(r).toMatchObject({ promptCacheKey: 'session-abc', cachedTokens: 80, inputTokens: 100, firstDiff: null })
    expect(r.fingerprint.input).toHaveLength(1)
  })
  it('returns null diff for an identical repeat in the same session', () => {
    const t = new PrefixCacheTracker()
    t.observe(body({ prompt_cache_key: 's' }), undefined)
    const r = t.observe(body({ prompt_cache_key: 's' }), { input_tokens: 10, input_tokens_details: { cached_tokens: 10 } })
    expect(r.firstDiff).toBeNull()
    expect(r.cachedTokens).toBe(10)
  })
  it('names the changed field on a miss in the same session', () => {
    const t = new PrefixCacheTracker()
    t.observe(body({ prompt_cache_key: 's', instructions: 'P1' }), undefined)
    const r = t.observe(body({ prompt_cache_key: 's', instructions: 'P2' }), { input_tokens: 10, input_tokens_details: { cached_tokens: 0 } })
    expect(r.firstDiff?.field).toBe('instructions')
    expect(r.cachedTokens).toBe(0)
  })
  it('isolates sessions by prompt_cache_key', () => {
    const t = new PrefixCacheTracker()
    t.observe(body({ prompt_cache_key: 's1', instructions: 'P1' }), undefined)
    const r = t.observe(body({ prompt_cache_key: 's2', instructions: 'P2' }), undefined)
    expect(r.firstDiff).toBeNull()
  })
  it('does not track requests without a session key', () => {
    const t = new PrefixCacheTracker()
    t.observe(body({ instructions: 'P1' }), undefined)
    const r = t.observe(body({ instructions: 'P2' }), undefined)
    expect(r.promptCacheKey).toBeUndefined()
    expect(r.firstDiff).toBeNull()
  })
  it('defaults missing usage to zero tokens', () => {
    const r = new PrefixCacheTracker().observe(body({ prompt_cache_key: 's' }), undefined)
    expect(r.cachedTokens).toBe(0)
    expect(r.inputTokens).toBe(0)
  })
})

describe('adapter prefixLog side-channel', () => {
  it('emits one record with raw cached tokens and leaves StreamChunks identical to a no-sink run', async () => {
    const store = await signedInStore()
    const records: PrefixCacheRecord[] = []
    const withSink: StreamChunk[] = []
    const a1 = new ChatGptSiwcAdapter({ store, fetchFn: async () => sseResponse(completedFrames(80, 100)), prefixLog: r => records.push(r) })
    for await (const c of a1.stream({ ...base, sessionId: sid })) withSink.push(c)
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ promptCacheKey: 'session-abc', cachedTokens: 80, inputTokens: 100, firstDiff: null })
    expect(records[0]!.fingerprint.input).toHaveLength(1)

    const withoutSink: StreamChunk[] = []
    const a2 = new ChatGptSiwcAdapter({ store, fetchFn: async () => sseResponse(completedFrames(80, 100)) })
    for await (const c of a2.stream({ ...base, sessionId: sid })) withoutSink.push(c)
    expect(withSink).toEqual(withoutSink)
  })
  it('names the first differing field across two turns of one session', async () => {
    const store = await signedInStore()
    const records: PrefixCacheRecord[] = []
    const fetchFn = vi.fn<typeof fetch>(async () => sseResponse(completedFrames(0, 100)))
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn, prefixLog: r => records.push(r) })
    const turn1: GenerateOptions = { ...base, sessionId: sid, system: 'P1' }
    const turn2: GenerateOptions = { ...base, sessionId: sid, system: 'P2' }
    for await (const _ of adapter.stream(turn1)) { /* drain */ }
    for await (const _ of adapter.stream(turn2)) { /* drain */ }
    expect(records).toHaveLength(2)
    expect(records[0]!.firstDiff).toBeNull()
    expect(records[1]!.firstDiff?.field).toBe('instructions')
  })
  it('emits nothing when no sink is configured', async () => {
    const store = await signedInStore()
    const adapter = new ChatGptSiwcAdapter({ store, fetchFn: async () => sseResponse(completedFrames(80, 100)) })
    const chunks: StreamChunk[] = []
    for await (const c of adapter.stream({ ...base, sessionId: sid })) chunks.push(c)
    expect(chunks.at(-1)).toMatchObject({ type: 'finish' })
  })
})
