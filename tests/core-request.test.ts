/**
 * M4 IR-level request builder tests (lane8 §5, row M4).
 *
 * Exercise buildResponsesRequest directly on the portable SiwcRequest IR —
 * independent of the DSH mapper — and prove serializeRequest rethrows the
 * builder's core SiwcError as the host LlmError with identical code+message.
 * The 40 M2 goldens already pin the mapper's end-to-end wire bytes; these pin
 * the core builder's own contract.
 */
import { describe, expect, it } from 'vitest'
import { LlmError, MessageId, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, Message } from '@deepseek-ai/dsh-llm'
import { buildResponsesRequest, promptCacheKey } from 'siwc-core/core/wire/request'
import { SiwcError } from 'siwc-core/errors'
import { serializeRequest } from '../src/serialize.ts'

const userItem = (id: string, text: string) => ({ role: 'user', id, parts: [{ kind: 'text', text }] }) as const
const caught = (fn: () => unknown): unknown => { try { fn() } catch (e) { return e } return undefined }

describe('buildResponsesRequest (core IR -> wire)', () => {
  it('renders a minimal request with store:false, stream:true and no refused fields', () => {
    const body = buildResponsesRequest({ model: 'gpt-test', items: [userItem('u1', 'hello')] })
    expect(body).toEqual({
      model: 'gpt-test',
      input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello' }] }],
      store: false,
      stream: true,
    })
    for (const refused of ['max_output_tokens', 'temperature', 'top_p', 'prompt_cache_retention', 'truncation', 'metadata', 'user']) {
      expect(Object.keys(body)).not.toContain(refused)
    }
  })

  it('maps system string to instructions and a later system item to a developer wire item', () => {
    const body = buildResponsesRequest({
      model: 'gpt-test',
      system: 'be terse',
      items: [userItem('u1', 'hi'), { role: 'system', id: 's1', parts: [{ kind: 'text', text: 'P2' }] }, userItem('u2', 'b')],
    })
    expect(body.instructions).toBe('be terse')
    expect(body.input).toEqual([
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] },
      { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'P2' }] },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'b' }] },
    ])
    expect(body.input.some(item => item.type === 'message' && (item.role as string) === 'system')).toBe(false)
  })

  it('validates effort against the Responses vocabulary and requests summaries only with reasoning enabled', () => {
    expect(buildResponsesRequest({ model: 'm', items: [], effort: 'none' }).reasoning).toEqual({ effort: 'none' })
    expect(buildResponsesRequest({ model: 'm', items: [], effort: 'high' }).reasoning).toEqual({ effort: 'high', summary: 'auto' })
    expect(buildResponsesRequest({ model: 'm', items: [], effort: 'high' }).include).toEqual(['reasoning.encrypted_content'])
    expect(buildResponsesRequest({ model: 'm', items: [], effort: 'none' })).not.toHaveProperty('include')
    expect(buildResponsesRequest({ model: 'm', items: [] })).not.toHaveProperty('reasoning')
    expect(buildResponsesRequest({ model: 'm', items: [], effort: 'ultra', reasoningSummary: false }).reasoning).toEqual({ effort: 'ultra' })
  })

  it('refuses an out-of-vocabulary effort with a core SiwcError', () => {
    expect(() => buildResponsesRequest({ model: 'm', items: [], effort: 'unsupported-fixture' }))
      .toThrow(expect.objectContaining({ code: 'UNSUPPORTED_REASONING_EFFORT' }))
    const error = caught(() => buildResponsesRequest({ model: 'm', items: [], effort: 'toString' }))
    expect(error).toBeInstanceOf(SiwcError)
    expect((error as SiwcError).message).toBe('unsupported reasoning effort "toString"')
  })

  it('refuses image and file parts locally, naming the source item, including nested tool results', () => {
    for (const kind of ['image', 'file'] as const) {
      const error = caught(() => buildResponsesRequest({ model: 'm', items: [{ role: 'user', id: 'u-img', parts: [{ kind: 'text', text: 'look' }, { kind, ref: 'sha256:x' }] }] }))
      expect(error).toBeInstanceOf(SiwcError)
      expect((error as SiwcError).code).toBe('UNSUPPORTED_CONTENT')
      expect((error as SiwcError).message).toBe(`ChatGPT plan route does not accept ${kind} input (message u-img); the request was not sent.`)
    }
    expect(() => buildResponsesRequest({ model: 'm', items: [{ role: 'user', id: 'u-nested', parts: [{ kind: 'tool-result', callId: 'c1', parts: [{ kind: 'image', ref: 'sha256:x' }] }] }] }))
      .toThrow(expect.objectContaining({ code: 'UNSUPPORTED_CONTENT' }))
  })

  it('expands assistant parts in order, replaying encrypted reasoning by position', () => {
    const body = buildResponsesRequest({
      model: 'm',
      items: [{
        role: 'assistant', id: 'a1',
        parts: [
          { kind: 'text', text: 'before ' },
          { kind: 'reasoning', text: 'think' },
          { kind: 'tool-call', callId: 'tc-1', name: 'ping', arguments: '{}' },
          { kind: 'text', text: 'after' },
        ],
        replay: { v: 1, key: 'k', blocks: [null, { encrypted_content: 'ENC1', summary: [{ type: 'summary_text', text: 'think' }] }, null, null] },
      }],
    })
    expect(body.input).toEqual([
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'before ' }] },
      { type: 'reasoning', summary: [{ type: 'summary_text', text: 'think' }], encrypted_content: 'ENC1' },
      { type: 'function_call', call_id: 'tc-1', name: 'ping', arguments: '{}' },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'after' }] },
    ])
  })

  it('sends tool items and user tool-result parts as function outputs, preserving order and empty output', () => {
    const body = buildResponsesRequest({
      model: 'm',
      items: [
        { role: 'tool', id: 't1', callId: 'tc-1', parts: [{ kind: 'text', text: 'pong' }] },
        { role: 'user', id: 'u1', parts: [{ kind: 'text', text: 'before' }, { kind: 'tool-result', callId: 'tc-2', parts: [] }, { kind: 'text', text: 'after' }] },
      ],
    })
    expect(body.input).toEqual([
      { type: 'function_call_output', call_id: 'tc-1', output: 'pong' },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'before' }] },
      { type: 'function_call_output', call_id: 'tc-2', output: '' },
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'after' }] },
    ])
  })

  it('emits an empty user message when a user item carries no emittable part', () => {
    expect(buildResponsesRequest({ model: 'm', items: [{ role: 'user', id: 'u-empty', parts: [] }] }).input)
      .toEqual([{ type: 'message', role: 'user', content: [{ type: 'input_text', text: '' }] }])
  })

  it('passes function tools through and pins tool_choice to auto', () => {
    const body = buildResponsesRequest({ model: 'm', items: [], tools: [{ name: 'ping', description: 'ping it', parameters: { type: 'object', properties: {} } }] })
    expect(body.tools).toEqual([{ type: 'function', name: 'ping', description: 'ping it', parameters: { type: 'object', properties: {} } }])
    expect(body.tool_choice).toBe('auto')
  })

  it('hashes a long session id for prompt_cache_key and omits it when absent', () => {
    const long = 'y'.repeat(200)
    expect(buildResponsesRequest({ model: 'm', items: [], sessionId: 'session-abc' }).prompt_cache_key).toBe('session-abc')
    expect(buildResponsesRequest({ model: 'm', items: [], sessionId: long }).prompt_cache_key).toBe(promptCacheKey(long))
    expect(buildResponsesRequest({ model: 'm', items: [] })).not.toHaveProperty('prompt_cache_key')
  })
})

describe('serializeRequest rethrows core SiwcError as host LlmError', () => {
  const base: GenerateOptions = { provider: 'siwc-dsh-core', model: 'gpt-test', messages: [{ id: MessageId('u1'), role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } as Message] }

  it('projects image input to the host placeholder instead of failing the request', () => {
    const image = { type: 'image', attachment: { attachmentId: 'sha256:synthetic-image-fixture', mediaType: 'image/png', bytes: 12, width: 2, height: 2, name: 'fixture.png' } } as never
    const body = serializeRequest({ ...base, messages: [{ id: MessageId('u-img'), role: 'user', content: [{ type: 'text', text: 'look' }, image], source: { kind: 'user' } } as Message] })
    const text = body.input.map(item => item.type === 'message' ? item.content.map(part => part.text).join('') : '').join('')
    expect(text).toContain('look')
    expect(text).toContain('image omitted')
    expect(text).toContain('sha256:syntheti')
  })

  it('keeps the core UNSUPPORTED_CONTENT refusal for raw image IR, which carries no bytes', () => {
    const error = caught(() => buildResponsesRequest({
      model: 'gpt-test',
      items: [{ role: 'user', id: 'u-img', parts: [{ kind: 'image', ref: 'sha256:synthetic-image-fixture' }] }],
    }))
    expect(error).toBeInstanceOf(SiwcError)
    expect((error as SiwcError).code).toBe('UNSUPPORTED_CONTENT')
    expect((error as SiwcError).message).toBe('ChatGPT plan route does not accept image input (message u-img); the request was not sent.')
  })

  it('preserves the UNSUPPORTED_REASONING_EFFORT code and message', () => {
    const error = caught(() => serializeRequest({ ...base, reasoningEffort: ReasoningEffortId('unsupported-fixture') }))
    expect(error).toBeInstanceOf(LlmError)
    expect((error as LlmError).code).toBe('UNSUPPORTED_REASONING_EFFORT')
    expect((error as LlmError).message).toBe('unsupported reasoning effort "unsupported-fixture"')
  })

  it('still produces the same wire body as the core builder for a plain request', () => {
    expect(serializeRequest(base)).toEqual(buildResponsesRequest({ model: 'gpt-test', items: [{ role: 'user', id: 'u1', parts: [{ kind: 'text', text: 'hi' }] }] }))
  })
})


describe('buildResponsesRequest serviceTier', () => {
  it('omits service_tier own property by default and emits service_tier:priority only when requested', () => {
    const withoutTier = buildResponsesRequest({ model: 'm', items: [userItem('u1', 'hi')] })
    expect(Object.hasOwn(withoutTier, 'service_tier')).toBe(false)

    const withPriority = buildResponsesRequest({ model: 'm', items: [userItem('u1', 'hi')], serviceTier: 'priority' })
    expect(withPriority.service_tier).toBe('priority')
    const { service_tier: _drop, ...stripped } = withPriority
    expect(stripped).toEqual(withoutTier)
  })
})
