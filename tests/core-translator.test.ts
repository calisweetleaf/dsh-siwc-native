/**
 * M5 translator unit tests (lane8 §2.2 contracts, §2.3 internals). These drive
 * the pure core translator directly on framed events — no host, no fetch — and
 * pin the SiwcEvent[] output and the terminalError surface. The adapter-level
 * StreamChunk[] equivalence is pinned separately by the M2 chunk goldens and
 * adapter.test.ts / prompt-cache.test.ts / sse.test.ts (all unchanged by M5).
 */
import { describe, expect, it } from 'vitest'
import { ResponsesTranslator, KNOWN_RESPONSES_EVENTS, IGNORED_RESPONSES_EVENTS } from 'siwc-core/core/stream/translator'
import type { SiwcEvent } from 'siwc-core/core/stream/events'

const KEY = 'replay-key-fixture'
const tr = () => new ResponsesTranslator({ replayKey: KEY })
const frame = (payload: unknown) => JSON.stringify(payload)
/** Feed a named event and return its events. */
const feed = (t: ResponsesTranslator, event: string, payload: unknown): SiwcEvent[] => t.feed(event, frame(payload))
/** Drain a whole stream of named frames through one translator. */
function run(frames: readonly [string, unknown][]): { events: SiwcEvent[]; t: ResponsesTranslator } {
  const t = tr()
  const events: SiwcEvent[] = []
  for (const [name, payload] of frames) events.push(...t.feed(name, frame(payload)))
  return { events, t }
}

describe('KNOWN_RESPONSES_EVENTS', () => {
  it('lists the twelve handled wire events and starts with an empty ignored set', () => {
    expect(KNOWN_RESPONSES_EVENTS).toHaveLength(12)
    expect(IGNORED_RESPONSES_EVENTS).toEqual([])
  })
})

describe('text and refusal deltas', () => {
  it('opens a text block on the first delta and accumulates text', () => {
    const t = tr()
    expect(feed(t, 'response.output_text.delta', { output_index: 0, delta: 'Hel' })).toEqual([
      { type: 'block.start', index: 0, kind: 'text' },
      { type: 'text.delta', index: 0, text: 'Hel' },
    ])
    expect(feed(t, 'response.output_text.delta', { output_index: 0, delta: 'lo' })).toEqual([
      { type: 'text.delta', index: 0, text: 'lo' },
    ])
  })
  it('folds refusal deltas into text with a refusal marker', () => {
    const t = tr()
    expect(feed(t, 'response.refusal.delta', { output_index: 0, delta: 'no' })).toEqual([
      { type: 'block.start', index: 0, kind: 'text' },
      { type: 'text.delta', index: 0, text: 'no', refusal: true },
    ])
  })
  it('emits no delta event for an empty delta but still opens the block', () => {
    const t = tr()
    expect(feed(t, 'response.output_text.delta', { output_index: 0, delta: '' })).toEqual([
      { type: 'block.start', index: 0, kind: 'text' },
    ])
  })
})

describe('reasoning deltas', () => {
  it('tags summary vs raw reasoning source', () => {
    const t = tr()
    expect(feed(t, 'response.reasoning_summary_text.delta', { output_index: 0, delta: 'think' })).toEqual([
      { type: 'block.start', index: 0, kind: 'reasoning' },
      { type: 'reasoning.delta', index: 0, text: 'think', source: 'summary' },
    ])
    const t2 = tr()
    expect(feed(t2, 'response.reasoning_text.delta', { output_index: 0, delta: 'raw' })).toEqual([
      { type: 'block.start', index: 0, kind: 'reasoning' },
      { type: 'reasoning.delta', index: 0, text: 'raw', source: 'raw' },
    ])
  })
})

describe('tool-call deltas', () => {
  it('emits a nameless tool delta with an empty callId until the item names it', () => {
    const t = tr()
    expect(feed(t, 'response.function_call_arguments.delta', { output_index: 0, delta: '{}' })).toEqual([
      { type: 'block.start', index: 0, kind: 'tool-call' },
      { type: 'tool-call.delta', index: 0, callId: '', argumentsDelta: '{}' },
    ])
  })
  it('carries callId and name once output_item.added supplied them', () => {
    const t = tr()
    feed(t, 'response.output_item.added', { output_index: 0, item: { type: 'function_call', call_id: 'call_1', name: 'ping' } })
    expect(feed(t, 'response.function_call_arguments.delta', { output_index: 0, delta: '{"a":1}' })).toEqual([
      { type: 'block.start', index: 0, kind: 'tool-call' },
      { type: 'tool-call.delta', index: 0, callId: 'call_1', name: 'ping', argumentsDelta: '{"a":1}' },
    ])
  })
})

describe('block finalization and ordering', () => {
  it('backfills a delta-less message item at output_item.done', () => {
    const t = tr()
    expect(feed(t, 'response.output_item.done', { output_index: 0, item: { type: 'message', content: [{ type: 'output_text', text: 'Hello' }] } })).toEqual([
      { type: 'block.start', index: 0, kind: 'text' },
      { type: 'block.end', index: 0, block: { kind: 'text', text: 'Hello' } },
    ])
  })
  it('assigns indices in first-seen order and finalizes all blocks at completed', () => {
    const { events, t } = run([
      ['response.reasoning_summary_text.delta', { output_index: 0, delta: 'thinking' }],
      ['response.output_text.delta', { output_index: 1, delta: 'answer' }],
      ['response.completed', {}],
    ])
    expect(events).toEqual([
      { type: 'block.start', index: 0, kind: 'reasoning' },
      { type: 'reasoning.delta', index: 0, text: 'thinking', source: 'summary' },
      { type: 'block.start', index: 1, kind: 'text' },
      { type: 'text.delta', index: 1, text: 'answer' },
      { type: 'block.end', index: 0, block: { kind: 'reasoning', text: 'thinking' } },
      { type: 'block.end', index: 1, block: { kind: 'text', text: 'answer' } },
      { type: 'finish', reason: 'stop' },
    ])
    expect(t.done).toBe(true)
    expect(t.terminalError).toBeUndefined()
  })
  it('reconciles final message content over the streamed text', () => {
    const { events } = run([
      ['response.refusal.delta', { output_index: 0, delta: 'I cannot' }],
      ['response.completed', { response: { output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'I cannot help with that.' }] }] }}],
    ])
    expect(events.at(-2)).toEqual({ type: 'block.end', index: 0, block: { kind: 'text', text: 'I cannot help with that.' } })
    expect(events.at(-1)).toEqual({ type: 'finish', reason: 'stop' })
  })
})

describe('usage and finish', () => {
  it('keeps raw usage (cached included) and finishes stop without tools', () => {
    const { events } = run([
      ['response.output_text.delta', { output_index: 0, delta: 'ok' }],
      ['response.completed', { response: { usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150, input_tokens_details: { cached_tokens: 20 }, output_tokens_details: { reasoning_tokens: 30 } } } }],
    ])
    expect(events).toContainEqual({ type: 'usage', usage: { inputTokens: 100, cachedInputTokens: 20, outputTokens: 50, reasoningTokens: 30, totalTokens: 150 } })
    expect(events.at(-1)).toEqual({ type: 'finish', reason: 'stop' })
  })
  it('finishes tool-calls when a function call was seen', () => {
    const { events } = run([
      ['response.output_item.added', { output_index: 0, item: { type: 'function_call', call_id: 'call_1', name: 'ping' } }],
      ['response.function_call_arguments.delta', { output_index: 0, delta: '{}' }],
      ['response.output_item.done', { output_index: 0, item: { type: 'function_call', call_id: 'call_1', name: 'ping', arguments: '{}' } }],
      ['response.completed', {}],
    ])
    expect(events.at(-1)).toEqual({ type: 'finish', reason: 'tool-calls' })
  })
  it('omits usage when the terminal carries none', () => {
    const { events } = run([['response.completed', {}]])
    expect(events).toEqual([{ type: 'finish', reason: 'stop' }])
  })
  it('emits usage at most once, before finish', () => {
    const { events } = run([
      ['response.output_text.delta', { output_index: 0, delta: 'ok' }],
      ['response.completed', { response: { usage: { input_tokens: 4, output_tokens: 2, input_tokens_details: { cached_tokens: 0 } } } }],
    ])
    const usageIdx = events.findIndex(e => e.type === 'usage')
    const finishIdx = events.findIndex(e => e.type === 'finish')
    expect(usageIdx).toBeGreaterThanOrEqual(0)
    expect(finishIdx).toBe(events.length - 1)
    expect(usageIdx).toBeLessThan(finishIdx)
    expect(events.filter(e => e.type === 'usage')).toHaveLength(1)
  })
})

describe('replay record', () => {
  it('builds a replay record keyed by the constructor key when reasoning is encrypted', () => {
    const { events } = run([
      ['response.reasoning_summary_text.delta', { output_index: 0, delta: 'think' }],
      ['response.output_item.done', { output_index: 0, item: { type: 'reasoning', summary: [{ type: 'summary_text', text: 'think' }], encrypted_content: 'ENC1' } }],
      ['response.output_item.done', { output_index: 1, item: { type: 'function_call', call_id: 'call_1', name: 'ping', arguments: '{}' } }],
      ['response.completed', {}],
    ])
    expect(events.at(-1)).toEqual({
      type: 'finish', reason: 'tool-calls',
      replay: { v: 1, key: KEY, blocks: [{ encrypted_content: 'ENC1', summary: [{ type: 'summary_text', text: 'think' }] }, null] },
    })
  })
  it('omits replay when no reasoning was encrypted', () => {
    const { events } = run([
      ['response.output_text.delta', { output_index: 0, delta: 'ok' }],
      ['response.completed', {}],
    ])
    expect(events.at(-1)).toEqual({ type: 'finish', reason: 'stop' })
  })
})

describe('incomplete terminals', () => {
  it('finishes max-tokens for max_output_tokens', () => {
    const { events, t } = run([
      ['response.output_text.delta', { output_index: 0, delta: 'partial' }],
      ['response.incomplete', { response: { usage: { input_tokens: 50, output_tokens: 10, input_tokens_details: { cached_tokens: 5 } }, incomplete_details: { reason: 'max_output_tokens' } } }],
    ])
    expect(events).toContainEqual({ type: 'usage', usage: { inputTokens: 50, cachedInputTokens: 5, outputTokens: 10 } })
    expect(events.at(-1)).toEqual({ type: 'finish', reason: 'max-tokens' })
    expect(t.terminalError).toBeUndefined()
  })
  it('emits usage then surfaces INCOMPLETE for another reason', () => {
    const t = tr()
    const events = feed(t, 'response.incomplete', { response: { usage: { input_tokens: 5, output_tokens: 1 }, incomplete_details: { reason: 'content_filter' } } })
    expect(events).toEqual([{ type: 'usage', usage: { inputTokens: 5, cachedInputTokens: 0, outputTokens: 1 } }])
    expect(t.terminalError?.code).toBe('INCOMPLETE')
    expect(t.terminalError?.message).toBe('the response was incomplete (content_filter)')
  })
})

describe('terminal failures', () => {
  it('surfaces MALFORMED_TOOL_CALL for a call without call_id or name', () => {
    const t = tr()
    feed(t, 'response.function_call_arguments.delta', { output_index: 0, delta: '{}' })
    const events = feed(t, 'response.completed', {})
    expect(events).toEqual([])
    expect(t.terminalError?.code).toBe('MALFORMED_TOOL_CALL')
    expect(t.terminalError?.message).toBe('the provider returned a function call without its call_id or name')
  })
  it('emits prior block.end events before a malformed block fails the completion', () => {
    const t = tr()
    feed(t, 'response.output_text.delta', { output_index: 0, delta: 'ok' })
    feed(t, 'response.function_call_arguments.delta', { output_index: 1, delta: '{}' })
    const events = feed(t, 'response.completed', {})
    expect(events).toEqual([{ type: 'block.end', index: 0, block: { kind: 'text', text: 'ok' } }])
    expect(t.terminalError?.code).toBe('MALFORMED_TOOL_CALL')
  })
  it('surfaces EMPTY_RESPONSE for a degenerate empty completion', () => {
    const t = tr()
    const events = feed(t, 'response.completed', { response: { output: [] } })
    expect(events).toEqual([])
    expect(t.terminalError?.code).toBe('EMPTY_RESPONSE')
    expect(t.terminalError?.message).toBe('the provider completed with no content blocks')
  })
  it('carries the raw wire code and message for response.failed', () => {
    const t = tr()
    feed(t, 'response.failed', { response: { error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'limit reached' } } })
    expect(t.terminalError?.code).toBe('subscription_sharing_usage_limit_exceeded')
    expect(t.terminalError?.message).toBe('limit reached')
  })
  it('carries the raw wire code and message for an error event', () => {
    const t = tr()
    feed(t, 'error', { code: 'server_error', message: 'boom' })
    expect(t.terminalError?.code).toBe('server_error')
    expect(t.terminalError?.message).toBe('boom')
  })
  it('uses empty code/message when the wire omits them (host treats empty as undefined)', () => {
    const t = tr()
    feed(t, 'error', {})
    expect(t.terminalError?.code).toBe('')
    expect(t.terminalError?.message).toBe('')
  })
  it('surfaces RESPONSE_CANCELLED for a cancelled response', () => {
    const t = tr()
    feed(t, 'response.cancelled', {})
    expect(t.terminalError?.code).toBe('RESPONSE_CANCELLED')
    expect(t.terminalError?.message).toBe('the provider cancelled the response')
  })
  it('end() surfaces PROVIDER_ERROR when no terminal event arrived', () => {
    const t = tr()
    feed(t, 'response.output_text.delta', { output_index: 0, delta: 'par' })
    expect(t.terminalError).toBeUndefined()
    expect(t.end()).toEqual([])
    expect(t.terminalError?.code).toBe('PROVIDER_ERROR')
    expect(t.terminalError?.message).toBe('the Responses stream ended without a terminal event')
  })
  it('ignores further frames after a terminal', () => {
    const t = tr()
    feed(t, 'response.completed', {})
    expect(feed(t, 'response.output_text.delta', { output_index: 0, delta: 'late' })).toEqual([])
    expect(t.end()).toEqual([])
  })
})

describe('diagnostics and lenient parsing', () => {
  it('counts an unknown event type as a diagnostic without content', () => {
    const t = tr()
    expect(feed(t, 'response.created', { response: { id: 'resp_1' } })).toEqual([
      { type: 'diagnostic', code: 'unknown-event-type', wireType: 'response.created' },
    ])
    expect(t.terminalError).toBeUndefined()
  })
  it('counts an unparseable frame as a diagnostic', () => {
    const t = tr()
    expect(t.feed('response.completed', '{not json')).toEqual([{ type: 'diagnostic', code: 'unparseable-frame' }])
  })
  it('ignores null and non-object payloads silently', () => {
    const t = tr()
    expect(t.feed('message', 'null')).toEqual([])
    expect(t.feed('message', '5')).toEqual([])
    expect(t.feed('message', '"str"')).toEqual([])
    expect(t.feed('message', '[]')).toEqual([])
  })
  it('uses the payload type for default message frames', () => {
    const t = tr()
    expect(t.feed('message', frame({ type: 'response.completed' }))).toEqual([{ type: 'finish', reason: 'stop' }])
  })
  it('counts an unknown output_item type as a diagnostic', () => {
    const t = tr()
    expect(feed(t, 'response.output_item.added', { output_index: 0, item: { type: 'web_search_call' } })).toEqual([
      { type: 'diagnostic', code: 'unknown-item-type', wireType: 'web_search_call' },
    ])
  })
})
