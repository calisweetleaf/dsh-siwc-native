/**
 * Portable cache-probe planner + recorder (Sheet WP#1; lane3 §6 12-cell matrix).
 *
 * Building this harness is ungated (design row 18: "operator-gated to *run* (live
 * authorization), not to build"). Running it live is D-05-gated: {@link authorizeProbe}
 * refuses unless the operator supplies the explicit go, and {@link runProbe}
 * enforces that gate before any request and the hard budget caps before each one.
 *
 * Portability: the only import is `node:crypto` (hashing). No host, no fetch, no
 * timers, no fs. The caller owns I/O and the clock through {@link ProbeDeps}, so
 * the whole planner/recorder is fixture-testable without a network. The probe
 * deliberately builds its OWN wire bodies (it measures alternatives to the
 * production serializer, so it must not reuse it).
 *
 * Capture rule (lane3 §6): record every response header and every unknown SSE
 * event, raw and REDACTED, per request. Never persist prompts, tokens, or account
 * identifiers. The byte-prefix proof (longest identical leading span + sha256)
 * shows a variant changed nothing but its intended field.
 *
 * @module dsh-chatgpt-siwc/probe
 */

import { createHash } from 'node:crypto'

/** Hard caps for one authorized probe run (ADDENDUM A1; D-05). */
export const PROBE_CAPS = {
  maxRequests: 60,
  maxInputTokens: 500_000,
  maxRequestsPerConversation: 6,
  maxRpmPerKey: 15,
  /** Prompts stay in this band so a run cannot burn the plan window (lane3 §6). */
  minPromptTokens: 4_000,
  maxPromptTokens: 20_000,
} as const

/** The 12 matrix cells plus the two controls, faithful to lane3 §6. */
export const PROBE_MATRIX = [
  { id: 'P1', variable: 'affinity header', variants: ['none', 'session-id', 'session_id', 'header-ne-body'], hold: 'append-only 6-step tool loop, 20s spacing', hypothesis: 'H1; which key the server echoes' },
  { id: 'P2', variable: 'body key', variants: ['stable', 'absent', 'random'], hold: 'header fixed; append-only 6-step tool loop', hypothesis: 'header overrides the body key on SIWC' },
  { id: 'P3', variable: 'turn-state echo', variants: ['off', 'echo', 'carry'], hold: 'header on', hypothesis: 'zero-hit steps inside tool loops' },
  { id: 'P4', variable: 'spacing', variants: ['0.5s', '3s', '10s', '30s'], hold: 'header + turn-state; identical repeat then continuation', hypothesis: 'H3 write lag' },
  { id: 'P5', variable: 'system-prompt placement', variants: ['instructions', 'developer', 'both'], hold: 'header + turn-state; run on 6.1 and 6.2', hypothesis: 'H2 and the GPT-6.2 penalty' },
  { id: 'P6', variable: 'tools form', variants: ['flat', 'namespaced', 'additional_tools'], hold: 'best of P1-P5', hypothesis: 'SIWC docs prefer namespaces' },
  { id: 'P7', variable: 'effort change mid-loop', variants: ['constant', 'change', 'configuration_update'], hold: 'best', hypothesis: 'effort-change misses' },
  { id: 'P8', variable: 'reasoning replay', variants: ['all', 'drop-one', 'none'], hold: 'best', hypothesis: 'envelope-gap misses' },
  { id: 'P9', variable: 'request rate', variants: ['6rpm', '20rpm', 'split-keys'], hold: 'best', hypothesis: '15-rpm overflow' },
  { id: 'P10', variable: 'transport', variants: ['http', 'ws'], hold: 'best', hypothesis: 'WS gain (devkit #9 found none)' },
  { id: 'P11', variable: 'minimum length', variants: ['800', '1100', '4000'], hold: 'best; varying final user text', hypothesis: 'boundary at end of initial developer block' },
  { id: 'P12', variable: 'soak', variants: ['run-1', 'run-2'], hold: '30-step real DSH session, best config', hypothesis: 'sustained rate vs the ceiling' },
  { id: 'C1', variable: 'exact-repeat control', variants: ['repeat'], hold: 'best', hypothesis: 'identical body repeat hit rate' },
  { id: 'C2', variable: 'append-only control', variants: ['append'], hold: 'best', hypothesis: 'append-only continuation hit rate' },
] as const

export type ProbeCellId = (typeof PROBE_MATRIX)[number]['id']

/** One planned request: the wire shape a cell/variant sends, plus its pacing. */
export interface ProbeRequest {
  cell: ProbeCellId
  variant: string
  /** Conversation grouping key (`cell:variant`); the prefix proof pairs within it. */
  conversation: string
  step: number
  /** Wait before sending this request (sequential pacing). */
  spacingMs: number
  headers: Record<string, string>
  body: Record<string, unknown>
}

/** A redacted per-request capture: measurement fields only, never prompts/tokens. */
export interface ProbeRecord {
  cell: ProbeCellId
  variant: string
  conversation: string
  step: number
  status: number
  requestId?: string
  responseId?: string
  inputTokens: number
  cachedTokens: number
  cacheWriteTokens: number
  /** Longest identical leading byte span vs the previous body in this conversation. */
  identicalLeadingBytes: number
  bodyHash: string
  /** Redacted response headers (auth/cookie/set-cookie stripped). */
  headers: Record<string, string>
  /** Unknown SSE event names with redacted payloads (known measurement events folded into the fields above). */
  unknownEvents: { event: string; data: string }[]
  /** Whether the route returned an x-codex-turn-state token (presence only, never the value). */
  turnStatePresent: boolean
  /** Whether any x-codex-* rate-limit header family appeared. */
  rateHeadersPresent: boolean
}

export interface ProbeMetric {
  sumInput: number
  sumCached: number
  /** Sigma-cached / Sigma-input across the run (the headline aggregate). */
  ratio: number
  perConversation: { conversation: string; cachedOverPreviouslySent: number; sumInput: number; sumCached: number }[]
}

export interface ProbeReport {
  authorized: boolean
  requests: ProbeRecord[]
  metric: ProbeMetric
  /** Cells whose variant beat control on paired blocks (decision rule, lane3 §6). */
  winners: { cell: ProbeCellId; variant: string }[]
}

/** Injected I/O + clock. The runner never imports fetch/timers/fs itself. */
export interface ProbeDeps {
  /** Sends one request; returns status, headers, and parsed SSE events. */
  send: (request: ProbeRequest) => Promise<{ status: number; headers: Record<string, string>; events: { event: string; data: string }[] }>
  sleep: (ms: number) => Promise<void>
  /** The D-05 authorization token (the operator's explicit go). */
  authorization: ProbeAuthorization
  /** Estimated input tokens per request, for the pre-send budget guard. */
  estimateInputTokens?: (request: ProbeRequest) => number
}

export interface ProbeAuthorization {
  /** True only when the operator is present and has given the explicit go (D-05). */
  operatorPresent: boolean
  /** The operator's explicit confirmation string; must equal PROBE_GO_PHRASE. */
  goPhrase: string
  /** Caps the operator acknowledged (defaults to PROBE_CAPS). */
  caps?: Partial<typeof PROBE_CAPS>
}

/** The exact phrase the operator must supply; a stray flag cannot authorize a run. */
export const PROBE_GO_PHRASE = 'I-am-the-operator-and-I-authorize-this-live-SIWC-probe'

/**
 * The D-05 gate. Pure: returns whether a live run is authorized and why not.
 * Building/planning/redacting never call this; only {@link runProbe} does, before
 * any request. A missing or wrong phrase, or the operator not present, refuses.
 */
export function authorizeProbe(auth: ProbeAuthorization | undefined): { authorized: boolean; reason: string } {
  if (auth === undefined) return { authorized: false, reason: 'D-05: no authorization supplied; the live probe needs the operator present and an explicit go' }
  if (!auth.operatorPresent) return { authorized: false, reason: 'D-05: the operator must be present for the first live probe run' }
  if (auth.goPhrase !== PROBE_GO_PHRASE) return { authorized: false, reason: `D-05: go phrase mismatch; expected the exact operator confirmation` }
  return { authorized: true, reason: 'authorized' }
}

/**
 * The hard budget guard. Pure: refuses a plan that exceeds any cap BEFORE any
 * request is sent. Returns the first violation, or ok. The runner also re-checks
 * the running input-token total before each send (a live estimate can drift).
 */
export function enforceBudget(plan: readonly ProbeRequest[], caps: typeof PROBE_CAPS = PROBE_CAPS): { ok: boolean; reason?: string } {
  if (plan.length > caps.maxRequests) return { ok: false, reason: `plan has ${plan.length} requests; cap is ${caps.maxRequests}` }
  const perConversation = new Map<string, number>()
  for (const request of plan) {
    const count = (perConversation.get(request.conversation) ?? 0) + 1
    perConversation.set(request.conversation, count)
    if (count > caps.maxRequestsPerConversation) return { ok: false, reason: `conversation ${request.conversation} exceeds ${caps.maxRequestsPerConversation} requests` }
  }
  // Sequential pacing: every non-first request in a conversation must wait, and
  // the spacing must keep the per-key rate under the cap.
  for (const request of plan) {
    if (request.step > 0 && request.spacingMs < 60_000 / caps.maxRpmPerKey) {
      return { ok: false, reason: `conversation ${request.conversation} step ${request.step} spacing ${request.spacingMs}ms exceeds ${caps.maxRpmPerKey} rpm` }
    }
  }
  return { ok: true }
}

/** sha256 of a raw body, hex (the prefix-proof identity). */
export function hashBody(body: string): string {
  return createHash('sha256').update(body).digest('hex')
}

/** Longest identical leading byte span between two raw bodies (the prefix proof). */
export function identicalLeadingBytes(previous: string, next: string): number {
  const a = Buffer.from(previous, 'utf8')
  const b = Buffer.from(next, 'utf8')
  const limit = Math.min(a.length, b.length)
  let i = 0
  while (i < limit && a[i] === b[i]) i += 1
  return i
}

const REDACTED = '[REDACTED]'
/** Headers that must never be persisted (credential / cookie material). */
const SECRET_HEADERS = new Set(['authorization', 'cookie', 'set-cookie', 'proxy-authorization', 'x-api-key'])
/** Header families the probe measures (kept, values redacted only if secret-shaped). */
const MEASURED_HEADER = /^(x-codex-|x-request-id|x-ratelimit-|retry-after|cf-ray|x-openai-)/u

/**
 * Redact response headers for persistence: strip credential/cookie headers
 * entirely; keep measurement families; redact any value that looks like a token.
 * Unknown headers are kept by name with a redacted value (presence is data).
 */
export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase()
    if (SECRET_HEADERS.has(lower)) continue
    // The turn-state token is a routing credential: keep presence, never the value.
    if (lower === 'x-codex-turn-state') { out[lower] = REDACTED; continue }
    if (MEASURED_HEADER.test(lower)) {
      out[lower] = looksSecret(value) ? REDACTED : value
    } else {
      out[lower] = REDACTED
    }
  }
  return out
}

/** Whether a string carries credential-shaped material (never persist it raw). */
export function looksSecret(value: string): boolean {
  return /(Bearer\s+[A-Za-z0-9._-]{12,}|eyJ[A-Za-z0-9_-]{10,}|sk-[A-Za-z0-9]{16,}|oaiapp_[A-Za-z0-9]{8,})/u.test(value)
}

/**
 * Fold a captured SSE stream into a redacted record. Known measurement events
 * (response.completed / response.incomplete usage) become numeric fields; every
 * OTHER event is kept by name with a redacted payload (unknown events are data).
 * Prompts, tokens, and account identifiers are never persisted.
 */
export function redactCapture(
  request: ProbeRequest,
  captured: { status: number; headers: Record<string, string>; events: { event: string; data: string }[] },
  previousBody: string | undefined,
): ProbeRecord {
  const headers = redactHeaders(captured.headers)
  let inputTokens = 0, cachedTokens = 0, cacheWriteTokens = 0
  let requestId: string | undefined, responseId: string | undefined
  const unknownEvents: { event: string; data: string }[] = []
  for (const event of captured.events) {
    const payload = safeJson(event.data)
    if (event.event === 'response.completed' || event.event === 'response.incomplete' || event.event === 'response.failed') {
      const usage = (payload?.response as Record<string, unknown> | undefined)?.usage as Record<string, unknown> | undefined
      if (usage !== undefined) {
        inputTokens = num(usage.input_tokens)
        const details = usage.input_tokens_details as Record<string, unknown> | undefined
        cachedTokens = num(details?.cached_tokens)
        cacheWriteTokens = num(usage.cache_write_tokens)
      }
      const response = payload?.response as Record<string, unknown> | undefined
      if (typeof response?.id === 'string') responseId = response.id
    } else if (event.event === 'response.created') {
      const response = payload?.response as Record<string, unknown> | undefined
      if (typeof response?.id === 'string') responseId = response.id
    } else {
      // Unknown event: keep the name, redact the payload (it may carry text).
      unknownEvents.push({ event: event.event, data: looksSecret(event.data) ? REDACTED : redactText(event.data) })
    }
  }
  if (typeof headers['x-request-id'] === 'string') requestId = headers['x-request-id']
  const rawBody = JSON.stringify(request.body)
  return {
    cell: request.cell, variant: request.variant, conversation: request.conversation, step: request.step,
    status: captured.status, ...(requestId !== undefined ? { requestId } : {}), ...(responseId !== undefined ? { responseId } : {}),
    inputTokens, cachedTokens, cacheWriteTokens,
    identicalLeadingBytes: previousBody === undefined ? 0 : identicalLeadingBytes(previousBody, rawBody),
    bodyHash: hashBody(rawBody),
    headers, unknownEvents,
    turnStatePresent: Object.keys(captured.headers).some(name => name.toLowerCase() === 'x-codex-turn-state'),
    rateHeadersPresent: Object.keys(captured.headers).some(name => /^x-codex-(primary|secondary|rate)/u.test(name.toLowerCase())),
  }
}

/** Strip prompt-like long text and secret-shaped substrings from an unknown payload. */
function redactText(data: string): string {
  if (looksSecret(data)) return REDACTED
  // Unknown payloads are kept short: a long free-text blob is prompt material.
  return data.length > 200 ? `${data.slice(0, 200)}…[truncated]` : data
}

function safeJson(data: string): Record<string, unknown> | undefined {
  try { const parsed: unknown = JSON.parse(data); return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : undefined } catch { return undefined }
}
function num(value: unknown): number { return typeof value === 'number' && Number.isFinite(value) ? value : 0 }

/**
 * The cache metric (lane3 §6): Sigma-cached / Sigma-input across the run, plus
 * per-conversation cached / (tokens previously sent in that conversation). The
 * cold first request of each conversation is separated from continuations.
 */
export function aggregateMetric(records: readonly ProbeRecord[]): ProbeMetric {
  let sumInput = 0, sumCached = 0
  const byConversation = new Map<string, { input: number; cached: number; previouslySent: number; cachedOverPrev: number }>()
  // Cumulative input sent in each conversation BEFORE the current request.
  const priorCumulative = new Map<string, number>()
  for (const record of records) {
    sumInput += record.inputTokens
    sumCached += record.cachedTokens
    const entry = byConversation.get(record.conversation) ?? { input: 0, cached: 0, previouslySent: 0, cachedOverPrev: 0 }
    const before = priorCumulative.get(record.conversation) ?? 0
    if (record.step > 0) {
      // Continuation: the denominator is what this conversation already sent.
      entry.previouslySent += before
      entry.cachedOverPrev += record.cachedTokens
    }
    priorCumulative.set(record.conversation, before + record.inputTokens)
    entry.input += record.inputTokens
    entry.cached += record.cachedTokens
    byConversation.set(record.conversation, entry)
  }
  return {
    sumInput, sumCached,
    ratio: sumInput > 0 ? sumCached / sumInput : 0,
    perConversation: [...byConversation.entries()].map(([conversation, e]) => ({
      conversation, sumInput: e.input, sumCached: e.cached,
      cachedOverPreviouslySent: e.previouslySent > 0 ? e.cachedOverPrev / e.previouslySent : 0,
    })),
  }
}

/**
 * The decision rule (lane3 §6): a variant "wins" only when its continuations'
 * cached-over-previously-sent beats the control on paired blocks. This is a
 * mechanical comparison, never a claimed percentage outside P12.
 */
export function pickWinners(records: readonly ProbeRecord[]): { cell: ProbeCellId; variant: string }[] {
  const metric = aggregateMetric(records)
  const control = metric.perConversation.find(c => c.conversation.startsWith('C2:'))
  const baseline = control?.cachedOverPreviouslySent ?? 0
  const winners: { cell: ProbeCellId; variant: string }[] = []
  for (const entry of metric.perConversation) {
    if (entry.conversation.startsWith('C1:') || entry.conversation.startsWith('C2:')) continue
    if (entry.cachedOverPreviouslySent > baseline) {
      const [cell, variant] = entry.conversation.split(':')
      winners.push({ cell: cell as ProbeCellId, variant })
    }
  }
  return winners
}

/** Options for planning one cell's conversation. */
export interface ProbePlanOptions {
  model: string
  /** The stable cache key mirrored into the affinity header. */
  sessionId: string
  /** Conversation length (default 3; the tool-loop cells use 6, soak uses 30). */
  steps?: number
  /** Base spacing between requests (default 20s, the lane3 control). */
  spacingMs?: number
}

/**
 * Plan one cell/variant into an ordered, append-only conversation of wire
 * variants. Pure: builds the bodies and headers, never sends. The transforms
 * encode exactly the dimension the cell tests; everything else is held constant.
 */
export function planCell(cell: ProbeCellId, variant: string, options: ProbePlanOptions): ProbeRequest[] {
  const meta = PROBE_MATRIX.find(c => c.id === cell)
  if (meta === undefined) throw new Error(`unknown probe cell ${cell}`)
  if (!(meta.variants as readonly string[]).includes(variant)) throw new Error(`cell ${cell} has no variant ${variant}`)
  const steps = options.steps ?? (cell === 'P12' ? 30 : cell === 'P1' || cell === 'P2' ? 6 : 3)
  const spacing = options.spacingMs ?? spacingFor(cell, variant)
  const requests: ProbeRequest[] = []
  const conversation = `${cell}:${variant}`
  for (let step = 0; step < steps; step += 1) {
    const body = baseBody(options, step)
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    applyVariant(cell, variant, step, body, headers, options)
    requests.push({ cell, variant, conversation, step, spacingMs: step === 0 ? 0 : spacing, headers, body })
  }
  return requests
}

/** Per-cell spacing (lane3 §6 holds); P4 varies it explicitly. */
function spacingFor(cell: ProbeCellId, variant: string): number {
  if (cell === 'P4') return ({ '0.5s': 500, '3s': 3_000, '10s': 10_000, '30s': 30_000 } as Record<string, number>)[variant] ?? 20_000
  if (cell === 'P9') return variant === '6rpm' ? 10_000 : 3_000
  return 20_000
}

/** The held-constant base: an append-only Responses conversation, store:false/stream:true. */
function baseBody(options: ProbePlanOptions, step: number): Record<string, unknown> {
  const input: Record<string, unknown>[] = []
  for (let i = 0; i <= step; i += 1) {
    input.push({ type: 'message', role: 'user', content: [{ type: 'input_text', text: `probe step ${i}: summarize the cached prefix` }] })
    if (i < step) {
      input.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `ack ${i}` }] })
    }
  }
  return {
    model: options.model,
    instructions: 'You are a cache-probe assistant. Reply briefly.',
    input,
    tools: [{ type: 'function', name: 'probe_echo', description: 'echo a value', parameters: { type: 'object', properties: { value: { type: 'string' } } } }],
    tool_choice: 'auto',
    reasoning: { effort: 'medium', summary: 'auto' },
    include: ['reasoning.encrypted_content'],
    prompt_cache_key: options.sessionId,
    store: false,
    stream: true,
  }
}

/** Apply exactly the dimension a cell tests; hold everything else constant. */
function applyVariant(cell: ProbeCellId, variant: string, step: number, body: Record<string, unknown>, headers: Record<string, string>, options: ProbePlanOptions): void {
  const key = options.sessionId
  switch (cell) {
    case 'P1':
      if (variant === 'session-id') headers['session-id'] = key
      else if (variant === 'session_id') headers['session_id'] = key
      else if (variant === 'header-ne-body') { headers['session-id'] = `${key}-divergent` }
      // 'none': no affinity header at all.
      return
    case 'P2':
      headers['session-id'] = key
      if (variant === 'absent') delete body.prompt_cache_key
      else if (variant === 'random') body.prompt_cache_key = `${key}-${step}-${Math.floor(step * 7919)}`
      return
    case 'P3':
      headers['session-id'] = key
      if (variant === 'echo' && step > 0) headers['x-codex-turn-state'] = `turn-${conversationToken(options, step)}`
      else if (variant === 'carry') headers['x-codex-turn-state'] = `turn-${conversationToken(options, 0)}`
      return
    case 'P5':
      headers['session-id'] = key
      if (variant === 'developer' || variant === 'both') {
        const instructions = body.instructions as string
        const input = body.input as Record<string, unknown>[]
        input.unshift({ type: 'message', role: 'developer', content: [{ type: 'input_text', text: instructions }] })
        if (variant === 'developer') delete body.instructions
      }
      return
    case 'P6':
      headers['session-id'] = key
      if (variant === 'namespaced') body.tools = [{ type: 'function', name: 'probe__echo', description: 'echo a value', parameters: { type: 'object', properties: { value: { type: 'string' } } } }]
      else if (variant === 'additional_tools' && step > 0) { body.additional_tools = body.tools; delete body.tools }
      return
    case 'P7':
      headers['session-id'] = key
      if (variant === 'change' && step > 0) body.reasoning = { effort: 'high', summary: 'auto' }
      else if (variant === 'configuration_update' && step > 0) {
        const input = body.input as Record<string, unknown>[]
        input.push({ type: 'configuration_update', reasoning: { effort: 'high' } })
      }
      return
    case 'P8': {
      headers['session-id'] = key
      const input = body.input as Record<string, unknown>[]
      // Insert encrypted reasoning items, then drop per the variant.
      for (let i = 0; i < step; i += 1) {
        input.splice(i * 2 + 1, 0, { type: 'reasoning', summary: [], encrypted_content: `enc-${i}` })
      }
      if (variant === 'none') body.input = input.filter(item => item.type !== 'reasoning')
      else if (variant === 'drop-one' && step > 1) {
        const idx = input.findIndex(item => item.type === 'reasoning')
        if (idx >= 0) input.splice(idx, 1)
      }
      return
    }
    case 'P11': {
      headers['session-id'] = key
      const target = Number(variant)
      const instructions = 'x'.repeat(Math.max(0, target * 4))
      body.instructions = instructions
      const input = body.input as Record<string, unknown>[]
      input.unshift({ type: 'message', role: 'developer', content: [{ type: 'input_text', text: instructions }] })
      delete body.instructions
      return
    }
    default:
      // P4 (spacing only), P9 (rate only), P10 (transport), P12 (soak), C1/C2
      // (controls) keep the base wire; the dimension lives in pacing/transport.
      headers['session-id'] = key
      if (cell === 'C1' && step > 0) {
        // Exact repeat: every step sends the identical step-0 body.
        const repeat = baseBody(options, 0)
        for (const k of Object.keys(body)) delete body[k]
        Object.assign(body, repeat)
      }
      return
  }
}

function conversationToken(options: ProbePlanOptions, step: number): string {
  return hashBody(`${options.sessionId}:${step}`).slice(0, 12)
}

/**
 * Run an authorized probe plan with injected I/O. Enforces the D-05 gate before
 * any request and the budget caps before each send. Sequential; captures and
 * redacts every response; computes the prefix proof and metric. NEVER sends
 * without authorization. The live wiring (real fetch + store) lives in the CLI
 * script, which only reaches this function after {@link authorizeProbe} passes.
 */
export async function runProbe(deps: ProbeDeps, plan: readonly ProbeRequest[]): Promise<ProbeReport> {
  const gate = authorizeProbe(deps.authorization)
  if (!gate.authorized) throw new Error(gate.reason)
  const caps = { ...PROBE_CAPS, ...deps.authorization.caps }
  const budget = enforceBudget(plan, caps)
  if (!budget.ok) throw new Error(`probe budget refused: ${budget.reason}`)
  const records: ProbeRecord[] = []
  const lastBody = new Map<string, string>()
  let runningInput = 0
  for (const request of plan) {
    const estimate = deps.estimateInputTokens?.(request) ?? PROBE_CAPS.minPromptTokens
    if (runningInput + estimate > caps.maxInputTokens) throw new Error(`probe budget refused: running input ${runningInput} + ${estimate} exceeds ${caps.maxInputTokens}`)
    if (request.spacingMs > 0) await deps.sleep(request.spacingMs)
    const captured = await deps.send(request)
    const previousBody = lastBody.get(request.conversation)
    const record = redactCapture(request, captured, previousBody)
    records.push(record)
    lastBody.set(request.conversation, JSON.stringify(request.body))
    runningInput += record.inputTokens > 0 ? record.inputTokens : estimate
  }
  return { authorized: true, requests: records, metric: aggregateMetric(records), winners: pickWinners(records) }
}
