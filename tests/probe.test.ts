/**
 * Fixture tests for the cache-probe core (Sheet WP#1). NO live network: the
 * runner is driven by an injected send/sleep. The D-05 gate, budget caps,
 * redaction, prefix proof, metric, and planner variants are all exercised here.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  PROBE_CAPS, PROBE_MATRIX, PROBE_GO_PHRASE, authorizeProbe, enforceBudget, planCell,
  hashBody, identicalLeadingBytes, redactHeaders, redactCapture, looksSecret,
  aggregateMetric, pickWinners, runProbe, type ProbeRequest, type ProbeAuthorization,
} from '../src/probe.ts'

const auth: ProbeAuthorization = { operatorPresent: true, goPhrase: PROBE_GO_PHRASE }
const opts = { model: 'gpt-test', sessionId: 'probe-session' }

function captured(usage: { input: number; cached: number; write?: number }, extra?: { headers?: Record<string, string>; events?: { event: string; data: string }[] }) {
  return {
    status: 200,
    headers: { 'x-request-id': 'req-1', 'content-type': 'text/event-stream', ...(extra?.headers ?? {}) },
    events: [
      { event: 'response.completed', data: JSON.stringify({ response: { id: 'resp-1', usage: { input_tokens: usage.input, input_tokens_details: { cached_tokens: usage.cached }, cache_write_tokens: usage.write ?? 0 } } }) },
      ...(extra?.events ?? []),
    ],
  }
}

describe('probe matrix fidelity', () => {
  it('encodes the 12 cells plus the two controls with their variants', () => {
    expect(PROBE_MATRIX.map(c => c.id)).toEqual(['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9', 'P10', 'P11', 'P12', 'C1', 'C2'])
    expect(PROBE_MATRIX.find(c => c.id === 'P1')?.variants).toEqual(['none', 'session-id', 'session_id', 'header-ne-body'])
    expect(PROBE_MATRIX.find(c => c.id === 'P5')?.variants).toEqual(['instructions', 'developer', 'both'])
    expect(PROBE_MATRIX.find(c => c.id === 'P8')?.variants).toEqual(['all', 'drop-one', 'none'])
  })
})

describe('D-05 authorization gate', () => {
  it('refuses without authorization, without the operator, and on a wrong phrase', () => {
    expect(authorizeProbe(undefined).authorized).toBe(false)
    expect(authorizeProbe({ operatorPresent: false, goPhrase: PROBE_GO_PHRASE }).authorized).toBe(false)
    expect(authorizeProbe({ operatorPresent: true, goPhrase: 'yes' }).authorized).toBe(false)
    expect(authorizeProbe(auth).authorized).toBe(true)
  })
  it('runProbe refuses to send anything when unauthorized', async () => {
    const send = vi.fn()
    await expect(runProbe({ send, sleep: async () => {}, authorization: { operatorPresent: true, goPhrase: 'no' } }, planCell('P1', 'none', opts))).rejects.toThrow(/D-05/)
    expect(send).not.toHaveBeenCalled()
  })
})

describe('budget caps', () => {
  it('refuses a plan over the request cap', () => {
    const plan = Array.from({ length: 61 }, (_, i) => ({ cell: 'P1', variant: 'none', conversation: `c${i}`, step: 0, spacingMs: 0, headers: {}, body: {} }) as ProbeRequest)
    expect(enforceBudget(plan).ok).toBe(false)
    expect(enforceBudget(plan).reason).toMatch(/cap is 60/)
  })
  it('refuses a conversation over 6 requests and a rate over 15 rpm', () => {
    const long = Array.from({ length: 7 }, (_, i) => ({ cell: 'P1', variant: 'none', conversation: 'c', step: i, spacingMs: i === 0 ? 0 : 20_000, headers: {}, body: {} }) as ProbeRequest)
    expect(enforceBudget(long).reason).toMatch(/exceeds 6 requests/)
    const fast = [
      { cell: 'P1', variant: 'none', conversation: 'c', step: 0, spacingMs: 0, headers: {}, body: {} },
      { cell: 'P1', variant: 'none', conversation: 'c', step: 1, spacingMs: 100, headers: {}, body: {} },
    ] as ProbeRequest[]
    expect(enforceBudget(fast).reason).toMatch(/exceeds 15 rpm/)
  })
  it('accepts a within-cap plan', () => {
    expect(enforceBudget(planCell('P1', 'session-id', opts)).ok).toBe(true)
  })
})

describe('planner variants', () => {
  it('P1 varies only the affinity header spelling', () => {
    const none = planCell('P1', 'none', opts)[0]
    const dash = planCell('P1', 'session-id', opts)[0]
    const under = planCell('P1', 'session_id', opts)[0]
    const divergent = planCell('P1', 'header-ne-body', opts)[0]
    expect(none.headers['session-id']).toBeUndefined()
    expect(dash.headers['session-id']).toBe('probe-session')
    expect(under.headers['session_id']).toBe('probe-session')
    expect(divergent.headers['session-id']).not.toBe(divergent.body.prompt_cache_key)
  })
  it('P5 moves the system prompt to a leading developer item', () => {
    const instructions = planCell('P5', 'instructions', opts)[0]
    const developer = planCell('P5', 'developer', opts)[0]
    expect(instructions.body.instructions).toBeDefined()
    expect(developer.body.instructions).toBeUndefined()
    expect((developer.body.input as { role: string }[])[0].role).toBe('developer')
  })
  it('P2 body-key variants and P8 replay variants change only their dimension', () => {
    expect(planCell('P2', 'absent', opts)[0].body.prompt_cache_key).toBeUndefined()
    expect(planCell('P2', 'stable', opts)[0].body.prompt_cache_key).toBe('probe-session')
    const all = planCell('P8', 'all', { ...opts, steps: 3 })[2]
    const none = planCell('P8', 'none', { ...opts, steps: 3 })[2]
    expect((all.body.input as { type: string }[]).some(i => i.type === 'reasoning')).toBe(true)
    expect((none.body.input as { type: string }[]).some(i => i.type === 'reasoning')).toBe(false)
  })
  it('C1 exact-repeat sends an identical body every step', () => {
    const plan = planCell('C1', 'repeat', { ...opts, steps: 3 })
    expect(JSON.stringify(plan[0].body)).toBe(JSON.stringify(plan[2].body))
  })
  it('rejects an unknown cell or variant', () => {
    expect(() => planCell('P99' as never, 'x', opts)).toThrow(/unknown probe cell/)
    expect(() => planCell('P1', 'bogus', opts)).toThrow(/no variant/)
  })
})

describe('redaction', () => {
  it('strips credential headers and keeps measurement families', () => {
    const out = redactHeaders({ authorization: 'Bearer abcdefghijklmnop', 'set-cookie': 'sid=secret', 'x-request-id': 'req-1', 'x-codex-turn-state': 'tok', 'x-custom': 'value' })
    expect(out.authorization).toBeUndefined()
    expect(out['set-cookie']).toBeUndefined()
    expect(out['x-request-id']).toBe('req-1')
    expect(out['x-custom']).toBe('[REDACTED]')
  })
  it('never persists prompts, tokens, or account ids in a record', () => {
    const request = planCell('P1', 'session-id', opts)[0]
    const fakeJwt = 'eyJ' + 'x'.repeat(14)
    const record = redactCapture(request, captured({ input: 100, cached: 80 }, {
      headers: { authorization: `Bearer ${fakeJwt}.secretsecret`, 'x-codex-turn-state': 'turn-tok' },
      events: [{ event: 'response.mystery', data: `${fakeJwt}.payloadpayload` }],
    }), undefined)
    const wire = JSON.stringify(record)
    expect(wire).not.toContain('eyJ')
    expect(wire).not.toContain('probe step')
    expect(record.turnStatePresent).toBe(true)
    expect(record.unknownEvents[0].event).toBe('response.mystery')
    expect(record.unknownEvents[0].data).toBe('[REDACTED]')
    expect(record.cachedTokens).toBe(80)
    expect(record.inputTokens).toBe(100)
  })
  it('looksSecret flags token-shaped material', () => {
    expect(looksSecret('Bearer abcdefghijkl')).toBe(true)
    expect(looksSecret('eyJ' + 'a'.repeat(12))).toBe(true)
    expect(looksSecret('text/event-stream')).toBe(false)
  })
})

describe('byte-prefix proof', () => {
  it('measures the longest identical leading span and hashes each body', () => {
    const a = '{"model":"m","input":[1,2,3]}'
    const b = '{"model":"m","input":[1,2,3,4]}'
    expect(identicalLeadingBytes(a, b)).toBe(Buffer.from('{"model":"m","input":[1,2,3').length)
    expect(identicalLeadingBytes(a, a)).toBe(Buffer.from(a).length)
    expect(hashBody(a)).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('metric and decision rule', () => {
  it('computes Sigma-cached/Sigma-input and per-conversation cached-over-previously-sent', () => {
    const plan = [...planCell('C2', 'append', { ...opts, steps: 3 }), ...planCell('P5', 'developer', { ...opts, steps: 3 })]
    const records = plan.map((request, i) => redactCapture(request, captured({ input: 1000, cached: request.step === 0 ? 0 : 900 }), undefined))
    const metric = aggregateMetric(records)
    expect(metric.sumInput).toBe(6000)
    expect(metric.sumCached).toBe(3600)
    expect(metric.ratio).toBeCloseTo(0.6)
    const control = metric.perConversation.find(c => c.conversation === 'C2:append')
    expect(control?.cachedOverPreviouslySent).toBeCloseTo(0.6)
  })
  it('pickWinners only credits a variant beating the append-only control', () => {
    const plan = [...planCell('C2', 'append', { ...opts, steps: 3 }), ...planCell('P5', 'developer', { ...opts, steps: 3 }), ...planCell('P5', 'instructions', { ...opts, steps: 3 })]
    const records = plan.map(request => {
      const cached = request.conversation === 'P5:instructions' ? 100
        : request.conversation === 'P5:developer' ? (request.step === 0 ? 0 : 950)
        : request.step === 0 ? 0 : 900
      return redactCapture(request, captured({ input: 1000, cached }), undefined)
    })
    const winners = pickWinners(records)
    expect(winners).toContainEqual({ cell: 'P5', variant: 'developer' })
    expect(winners).not.toContainEqual({ cell: 'P5', variant: 'instructions' })
  })
})

describe('runProbe with injected I/O (no live network)', () => {
  it('runs sequentially, captures redacted records, and computes the metric', async () => {
    const plan = planCell('P1', 'session-id', { ...opts, steps: 3 })
    const order: number[] = []
    const send = vi.fn(async (request: ProbeRequest) => { order.push(request.step); return captured({ input: 1000, cached: request.step === 0 ? 0 : 850 }, { headers: { 'x-codex-turn-state': 't' } }) })
    const sleep = vi.fn(async () => {})
    const report = await runProbe({ send, sleep, authorization: auth }, plan)
    expect(order).toEqual([0, 1, 2])
    expect(report.authorized).toBe(true)
    expect(report.requests).toHaveLength(3)
    expect(report.metric.sumCached).toBe(1700)
    expect(report.requests[1].identicalLeadingBytes).toBeGreaterThan(0)
    expect(sleep).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(report)).not.toContain('probe step')
  })
  it('refuses a plan that exceeds the running input-token budget', async () => {
    const plan = planCell('P1', 'session-id', { ...opts, steps: 3 })
    const send = vi.fn(async () => captured({ input: 300_000, cached: 0 }))
    await expect(runProbe({ send, sleep: async () => {}, authorization: auth, estimateInputTokens: () => 300_000 }, plan)).rejects.toThrow(/running input/)
    expect(send).toHaveBeenCalledTimes(1)
  })
})
