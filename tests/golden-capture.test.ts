/**
 * M2 golden capture (lane8 §5, row M2).
 *
 * Freezes today's wire behavior as data BEFORE the core/host split moves
 * anything: one JSON golden per scenario under tests/golden/. Each golden
 * holds the request body sent to the provider (or produced by serializeRequest),
 * the session-id header when present, the raw StreamChunk[] the adapter yields,
 * and any terminal error {code,message}. UPDATE_GOLDENS=1 rewrites the goldens;
 * normal runs assert deep equality, so M4 (request builder) and M5 (translator)
 * become byte-diffable instead of "looks right".
 *
 * Drives the same inputs as adapter.test.ts / prompt-cache.test.ts /
 * unsupported-content.test.ts without modifying them. All scenarios are
 * deterministic: no clock/random values reach bodies or chunks.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  AssistantStreamAccumulator, BlockAssembler, MessageId, ReasoningEffortId, ToolCallId,
  type ContentBlock, type GenerateOptions, type Message, type SessionId, type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { ChatGptSiwcAdapter } from '../src/adapter.ts'
import { replayKey, serializeRequest } from '../src/serialize.ts'
import { signedInStore, tempStore } from './store-fixture.ts'

const goldenDir = resolve(import.meta.dirname, 'golden')
const UPDATE = process.env.UPDATE_GOLDENS === '1'

// ---- shared fixtures (mirrors the three source test files) ----
const sid = 'session-abc' as unknown as SessionId
const user = (id: string, text: string): Message =>
  ({ id: MessageId(id), role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } } as Message)
const system = (id: string, text: string): Message =>
  ({ id: MessageId(id), role: 'system', content: [{ type: 'text', text }], source: { kind: 'system-prompt' } } as Message)
const adapterInput: GenerateOptions = { provider: 'chatgpt', model: 'gpt-test', messages: [] }
const coreInput: GenerateOptions = { provider: 'siwc-dsh-core', model: 'gpt-test', messages: [] }
const cacheBase: GenerateOptions = { provider: 'siwc-dsh-core', model: 'gpt-test', messages: [user('u1', 'hi')] }

const imageBlock = {
  type: 'image',
  attachment: { attachmentId: 'sha256:synthetic-image-fixture', mediaType: 'image/png', bytes: 12, width: 2, height: 2, name: 'fixture.png' },
} as ContentBlock
const fileBlock = {
  type: 'file',
  attachment: { attachmentId: 'sha256:synthetic-file-fixture', name: 'fixture.txt', bytes: 12 },
} as ContentBlock
const unsupportedUser = (content: readonly ContentBlock[]): Message =>
  ({ id: MessageId('unsupported-content-fixture'), role: 'user', content, source: { kind: 'user' } } as Message)
const unsupportedInput = (block: ContentBlock): GenerateOptions => ({
  provider: 'siwc-dsh-core', model: 'gpt-fixture',
  messages: [unsupportedUser([{ type: 'text', text: 'inspect this' }, block])],
})
const nestedImageInput: GenerateOptions = {
  provider: 'siwc-dsh-core', model: 'gpt-fixture',
  messages: [unsupportedUser([{ type: 'tool-result', toolCallId: 'fixture-call' as never, content: [imageBlock] } as ContentBlock])],
}

function sse(event: string, payload: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
}
function sseResponse(frames: readonly string[]): Response {
  const enc = new TextEncoder()
  return new Response(new ReadableStream<Uint8Array>({
    start(c) { for (const f of frames) c.enqueue(enc.encode(f)); c.close() },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

// ---- capture plumbing ----
interface Captured {
  url?: string
  request?: unknown
  sessionIdHeader?: string
  chunks?: unknown[]
  error?: { code: string; message: string }
}
interface Seen { url?: string; request?: unknown; sessionIdHeader?: string }

function errOf(e: unknown): { code: string; message: string } {
  const err = e as { code?: unknown; message?: unknown }
  return { code: String(err.code ?? 'UNKNOWN'), message: String(err.message ?? '') }
}

async function drain(
  adapter: ChatGptSiwcAdapter, input: GenerateOptions, abortAfter?: number,
): Promise<{ chunks: StreamChunk[]; error?: { code: string; message: string } }> {
  const chunks: StreamChunk[] = []
  const controller = abortAfter !== undefined ? new AbortController() : undefined
  const opts = controller ? { ...input, signal: controller.signal } : input
  try {
    for await (const chunk of adapter.stream(opts)) {
      chunks.push(chunk)
      if (controller && chunks.length === abortAfter) controller.abort()
    }
  } catch (e) {
    return { chunks, error: errOf(e) }
  }
  return { chunks }
}

interface StreamSpec {
  name: string
  effort?: string
  apiBaseUrl?: string
  useFunctions?: boolean
  storeKind?: 'signed-in' | 'no-plan' | 'empty'
  input?: GenerateOptions
  frames?: readonly string[]
  responseKind?: 'sse' | 'http500' | 'errored' | 'never-close' | 'timed-abort'
  abortAfter?: number
}

async function captureStream(spec: StreamSpec): Promise<Captured> {
  const seen: Seen = {}
  const store = spec.storeKind === 'empty' ? tempStore()
    : spec.storeKind === 'no-plan' ? await signedInStore({ plan: false })
    : await signedInStore()
  const enc = new TextEncoder()
  const respond = (): Response => {
    switch (spec.responseKind ?? 'sse') {
      case 'http500':
        return new Response('upstream exploded', { status: 500 })
      case 'errored':
        return new Response(new ReadableStream<Uint8Array>({ start(c) { c.error(new Error('socket reset')) } }),
          { status: 200, headers: { 'content-type': 'text/event-stream' } })
      case 'never-close':
        return new Response(new ReadableStream<Uint8Array>({ start(c) { c.enqueue(enc.encode(sse('response.completed', {}))) } }),
          { status: 200, headers: { 'content-type': 'text/event-stream' } })
      case 'timed-abort':
        return new Response(new ReadableStream<Uint8Array>({
          async start(c) {
            c.enqueue(enc.encode(sse('response.output_text.delta', { output_index: 0, delta: 'Hel' })))
            await new Promise(r => setTimeout(r, 20))
            c.enqueue(enc.encode(sse('response.output_text.delta', { output_index: 0, delta: 'lo' })))
            c.close()
          },
        }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
      default:
        return sseResponse(spec.frames ?? [])
    }
  }
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.url = String(input)
    if (init?.body) seen.request = JSON.parse(String(init.body))
    const headers = (init?.headers ?? {}) as Record<string, string>
    if (headers['session-id'] !== undefined) seen.sessionIdHeader = headers['session-id']
    return respond()
  }) as typeof fetch
  const adapter = new ChatGptSiwcAdapter({
    store: spec.useFunctions ? () => store : store,
    reasoningEffort: spec.effort,
    apiBaseUrl: spec.apiBaseUrl === undefined ? undefined : (spec.useFunctions ? () => spec.apiBaseUrl : spec.apiBaseUrl),
    fetchFn,
  })
  const { chunks, error } = await drain(adapter, spec.input ?? adapterInput, spec.abortAfter)
  return { ...seen, chunks, ...(error ? { error } : {}) }
}

function captureSerialize(options: GenerateOptions, defaults?: { reasoningEffort?: string; reasoningSummary?: boolean; replayKey?: string }): Captured {
  try {
    return { request: serializeRequest(options, defaults) }
  } catch (e) {
    return { error: errOf(e) }
  }
}

// P5 replay fixture: run the encrypted-reasoning stream through the host
// accumulator + assembler exactly as prompt-cache.test.ts does, then build the
// history that serializeRequest must replay.
async function replayFixture(): Promise<{ history: Message[]; key: string; otherKey: string }> {
  const store = await signedInStore()
  const account = (await store.active())!
  const frames = [
    sse('response.reasoning_summary_text.delta', { output_index: 0, delta: 'think' }),
    sse('response.output_item.done', { output_index: 0, item: { type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: 'think' }], encrypted_content: 'ENC1' } }),
    sse('response.output_item.done', { output_index: 1, item: { type: 'function_call', call_id: 'call_1', name: 'ping', arguments: '{}' } }),
    sse('response.completed', {}),
  ]
  const adapter = new ChatGptSiwcAdapter({ store, reasoningEffort: 'high', fetchFn: async () => sseResponse(frames) })
  const acc = new AssistantStreamAccumulator()
  const asm = new BlockAssembler()
  let t = 0
  for await (const chunk of adapter.stream({ ...cacheBase, sessionId: sid })) asm.push(acc.push({ time: t++, chunk }).chunk)
  const assistant = asm.message({ provider: 'siwc-dsh-core', model: 'gpt-test', replayState: asm.replayState })
  const tool: Message = { id: MessageId('t1'), role: 'tool', toolCallId: ToolCallId('call_1'), content: [{ type: 'text', text: 'pong' }], source: { kind: 'tool', callId: ToolCallId('call_1') } } as Message
  return {
    history: [user('u1', 'hi'), assistant, tool],
    key: replayKey(account.client_id, account.subject, 'gpt-test'),
    otherKey: replayKey(account.client_id, account.subject, 'gpt-other'),
  }
}

// ---- scenario registry: one golden per scenario ----
const completedUsage = (status: string) => [
  sse('response.reasoning_summary_text.delta', { output_index: 0, delta: 'reason' }),
  sse('response.output_text.delta', { output_index: 1, delta: 'answer' }),
  sse('response.' + status, { response: { usage: { input_tokens: 4, output_tokens: 2, input_tokens_details: { cached_tokens: 0 } }, incomplete_details: status === 'incomplete' ? { reason: 'max_output_tokens' } : undefined } }),
]
const namelessToolFrames = [
  sse('response.output_item.added', { output_index: 0, item: { type: 'function_call', call_id: 'call_1' } }),
  sse('response.function_call_arguments.delta', { output_index: 0, delta: '{"a":' }),
  sse('response.function_call_arguments.delta', { output_index: 0, delta: '1}' }),
  sse('response.output_item.done', { output_index: 0, item: { type: 'function_call', call_id: 'call_1', name: 'ping', arguments: '{"a":1}' } }),
  sse('response.completed', {}),
]

const SCENARIOS: { name: string; run: () => Captured | Promise<Captured> }[] = [
  // adapter.test.ts — stream translation + failure mapping
  { name: 'adapter-usage-sparse-completed', run: () => captureStream({ name: 'x', effort: 'xhigh', input: coreInput, frames: completedUsage('completed') }) },
  { name: 'adapter-usage-sparse-incomplete', run: () => captureStream({ name: 'x', effort: 'xhigh', input: coreInput, frames: completedUsage('incomplete') }) },
  { name: 'adapter-tool-delta-nameless', run: () => captureStream({ name: 'x', input: coreInput, frames: namelessToolFrames }) },
  { name: 'adapter-text-stream-full-usage', run: () => captureStream({ name: 'x', frames: [
    sse('response.output_text.delta', { output_index: 0, delta: 'Hel' }),
    sse('response.output_text.delta', { output_index: 0, delta: 'lo' }),
    sse('response.completed', { response: { usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150, input_tokens_details: { cached_tokens: 20 }, output_tokens_details: { reasoning_tokens: 30 } } } }),
  ] }) },
  { name: 'adapter-reasoning-text-separate-index', run: () => captureStream({ name: 'x', frames: [
    sse('response.reasoning_summary_text.delta', { output_index: 0, delta: 'thinking' }),
    sse('response.output_text.delta', { output_index: 1, delta: 'answer' }),
    sse('response.output_item.done', { output_index: 0, item: { type: 'reasoning', summary: [{ type: 'summary_text', text: 'thinking' }] } }),
    sse('response.output_item.done', { output_index: 1, item: { type: 'message', content: [{ type: 'output_text', text: 'answer' }] } }),
    sse('response.completed', {}),
  ] }) },
  { name: 'adapter-tool-call-named', run: () => captureStream({ name: 'x', frames: [
    sse('response.output_item.added', { output_index: 0, item: { type: 'function_call', id: 'item_1', call_id: 'call_1', name: 'ping' } }),
    sse('response.function_call_arguments.delta', { output_index: 0, delta: '{"a":' }),
    sse('response.function_call_arguments.delta', { output_index: 0, delta: '1}' }),
    sse('response.output_item.done', { output_index: 0, item: { type: 'function_call', call_id: 'call_1', name: 'ping', arguments: '{"a":1}' } }),
    sse('response.completed', {}),
  ] }) },
  { name: 'adapter-malformed-tool-call', run: () => captureStream({ name: 'x', frames: [
    sse('response.function_call_arguments.delta', { output_index: 0, delta: '{}' }),
    sse('response.completed', {}),
  ] }) },
  { name: 'adapter-message-backfill', run: () => captureStream({ name: 'x', frames: [
    sse('response.output_item.done', { output_index: 0, item: { type: 'message', content: [{ type: 'output_text', text: 'Hello' }] } }),
    sse('response.completed', {}),
  ] }) },
  { name: 'adapter-refusal-deltas', run: () => captureStream({ name: 'x', frames: [
    sse('response.refusal.delta', { output_index: 0, delta: 'I cannot help with that.' }),
    sse('response.completed', { response: { output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'I cannot help with that.' }] }] } }),
  ] }) },
  { name: 'adapter-null-data-typeless-completed', run: () => captureStream({ name: 'x', frames: [
    'data: null\n\n',
    `data: ${JSON.stringify({ type: 'response.completed' })}\n\n`,
  ] }) },
  { name: 'adapter-terminal-cancels-transport', run: () => captureStream({ name: 'x', responseKind: 'never-close' }) },
  { name: 'adapter-midstream-plan-usage-limit', run: () => captureStream({ name: 'x', frames: [
    sse('response.output_text.delta', { output_index: 0, delta: 'par' }),
    sse('response.failed', { response: { error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'limit reached' } } }),
  ] }) },
  { name: 'adapter-midstream-server-error', run: () => captureStream({ name: 'x', frames: [
    sse('response.output_text.delta', { output_index: 0, delta: 'par' }),
    sse('error', { code: 'server_error', message: 'boom' }),
  ] }) },
  { name: 'adapter-midstream-rate-limit', run: () => captureStream({ name: 'x', frames: [sse('error', { code: 'rate_limit_exceeded', message: 'slow down' })] }) },
  { name: 'adapter-http-500', run: () => captureStream({ name: 'x', responseKind: 'http500' }) },
  { name: 'adapter-stream-closed-no-terminal', run: () => captureStream({ name: 'x', frames: [sse('response.output_text.delta', { output_index: 0, delta: 'par' })] }) },
  { name: 'adapter-transport-read-failure', run: () => captureStream({ name: 'x', responseKind: 'errored' }) },
  { name: 'adapter-abort-midstream', run: () => captureStream({ name: 'x', responseKind: 'timed-abort', abortAfter: 2 }) },
  { name: 'adapter-plan-not-granted', run: () => captureStream({ name: 'x', storeKind: 'no-plan' }) },
  { name: 'adapter-live-config-functions', run: () => captureStream({ name: 'x', useFunctions: true, apiBaseUrl: 'http://127.0.0.1:8787/v1', frames: [sse('response.completed', {})] }) },
  { name: 'adapter-auth-no-credentials', run: () => captureStream({ name: 'x', storeKind: 'empty' }) },
  // prompt-cache.test.ts — session header + replay stream
  { name: 'cache-session-header-short-id', run: () => captureStream({ name: 'x', input: { ...cacheBase, sessionId: sid }, frames: [sse('response.completed', {})] }) },
  { name: 'cache-session-header-long-id', run: () => captureStream({ name: 'x', input: { ...cacheBase, sessionId: 'y'.repeat(200) as unknown as SessionId }, frames: [sse('response.completed', {})] }) },
  { name: 'cache-session-header-absent', run: () => captureStream({ name: 'x', input: cacheBase, frames: [sse('response.completed', {})] }) },
  { name: 'cache-encrypted-reasoning-replay', run: () => captureStream({ name: 'x', effort: 'high', input: { ...cacheBase, sessionId: sid }, frames: [
    sse('response.reasoning_summary_text.delta', { output_index: 0, delta: 'think' }),
    sse('response.output_item.done', { output_index: 0, item: { type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: 'think' }], encrypted_content: 'ENC1' } }),
    sse('response.output_item.done', { output_index: 1, item: { type: 'function_call', call_id: 'call_1', name: 'ping', arguments: '{}' } }),
    sse('response.completed', {}),
  ] }) },
  { name: 'cache-no-replay-state', run: () => captureStream({ name: 'x', input: cacheBase, frames: [
    sse('response.output_text.delta', { output_index: 0, delta: 'ok' }),
    sse('response.completed', {}),
  ] }) },
  // unsupported-content.test.ts — pre-fetch refusal
  { name: 'unsupported-image-stream', run: () => captureStream({ name: 'x', input: unsupportedInput(imageBlock) }) },
  { name: 'unsupported-file-stream', run: () => captureStream({ name: 'x', input: unsupportedInput(fileBlock) }) },
  // prompt-cache.test.ts — serialize-only bodies
  { name: 'serialize-cache-key-session-id', run: () => captureSerialize({ ...cacheBase, sessionId: sid }) },
  { name: 'serialize-cache-key-absent', run: () => captureSerialize(cacheBase) },
  { name: 'serialize-system-prompt-turn1', run: () => captureSerialize({ ...cacheBase, messages: [system('s0', 'P1'), user('u1', 'a')] }) },
  { name: 'serialize-system-prompt-turn2', run: () => captureSerialize({ ...cacheBase, messages: [system('s0', 'P1'), user('u1', 'a'), system('s1', 'P2'), user('u2', 'b')] }) },
  { name: 'serialize-reasoning-include-high', run: () => captureSerialize({ ...cacheBase, reasoningEffort: ReasoningEffortId('high') }) },
  { name: 'serialize-reasoning-include-none', run: () => captureSerialize({ ...cacheBase, reasoningEffort: ReasoningEffortId('none') }) },
  { name: 'serialize-reasoning-include-default', run: () => captureSerialize(cacheBase) },
  { name: 'serialize-replay-history-same-model', run: async () => { const f = await replayFixture(); return captureSerialize({ ...cacheBase, messages: f.history }, { reasoningEffort: 'high', replayKey: f.key }) } },
  { name: 'serialize-replay-history-other-model', run: async () => { const f = await replayFixture(); return captureSerialize({ ...cacheBase, messages: f.history }, { replayKey: f.otherKey }) } },
  // unsupported-content.test.ts — serialize throws
  { name: 'serialize-unsupported-image', run: () => captureSerialize(unsupportedInput(imageBlock)) },
  { name: 'serialize-unsupported-file', run: () => captureSerialize(unsupportedInput(fileBlock)) },
  { name: 'serialize-unsupported-nested-tool-result', run: () => captureSerialize(nestedImageInput) },
]

function normalize(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value))
}

async function checkGolden(name: string, run: () => Captured | Promise<Captured>): Promise<void> {
  const actual = normalize(await run())
  const file = join(goldenDir, `${name}.json`)
  if (UPDATE) {
    mkdirSync(goldenDir, { recursive: true })
    writeFileSync(file, JSON.stringify(actual, null, 2) + '\n')
    return
  }
  expect(existsSync(file), `missing golden ${name}.json — run UPDATE_GOLDENS=1 once`).toBe(true)
  expect(actual, `golden drift: ${name}`).toEqual(JSON.parse(readFileSync(file, 'utf8')))
}

describe('M2 golden capture', () => {
  for (const scenario of SCENARIOS) {
    it(scenario.name, () => checkGolden(scenario.name, scenario.run))
  }
})
