#!/usr/bin/env node
/**
 * Non-shipped live probe runner for dsh-chatgpt-siwc v2.2.0 (Workstream C).
 *
 * Measures:
 *   1. Probe 1: 1-turn `service_tier: 'priority'` live request against an
 *      eligible model advertising `service_tiers` containing `'priority'`.
 *   2. Probe 2: Mid-session switch cold-cache measurement using a shared static
 *      prefix (>= 1200 tokens) and fixed `session-id` / `prompt_cache_key`:
 *      - Turn 1: default tier, model A (baseline cold write)
 *      - Turn 2: default tier, model A (confirm warm cache hit)
 *      - Turn 3: switch `service_tier` to `'priority'` mid-session, model A
 *      - Turn 4: switch model mid-session to model B (`default` tier)
 *
 * Safety:
 *   - Never deletes, signs out, or modifies credentials except via `ensureAccessToken`.
 *   - Redacts bearer tokens, ID tokens, `x-codex-turn-state`, cookies, and prompts.
 *   - Writes the structured redacted report to `/tmp/siwc-v220-probe-report.json`.
 */

import { createHash, randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { attributionHeaders } from '@deepseek-ai/dsh-llm'
import { API_BASE_URL } from '../packages/siwc-core/lib/constants.js'
import { setHasher } from '../packages/siwc-core/lib/hasher.js'
import { buildResponsesRequest } from '../packages/siwc-core/lib/core/wire/request.js'
import { tokenApiUrl } from '../lib/api-origin.js'
import { ensureAccessToken, fetchModels } from '../lib/oauth.js'
import { parseSseEvents } from '../lib/sse.js'
import { AccountsStore } from '../lib/store.js'

setHasher({ sha256Hex: input => createHash('sha256').update(input).digest('hex') })

function arg(name, fallback) {
  const i = process.argv.indexOf(name)
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback
}

function has(name) {
  return process.argv.includes(name)
}

function expandHome(inputPath) {
  if (inputPath === '~') return homedir()
  if (inputPath.startsWith('~/')) return join(homedir(), inputPath.slice(2))
  return inputPath
}

function resolveStorePath(explicitPath) {
  if (explicitPath !== undefined && explicitPath.trim().length > 0) {
    return resolve(expandHome(explicitPath.trim()))
  }
  const envHome = process.env.DSH_HOME?.trim()
  const baseHome = envHome && envHome.length > 0 ? expandHome(envHome) : join(homedir(), '.dsh')
  return join(resolve(baseHome), 'chatgpt-siwc', 'accounts.json')
}

const REDACTED = '[REDACTED]'
const SECRET_HEADER_NAMES = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'proxy-authorization',
  'x-api-key',
])

function looksSecret(value) {
  return /(Bearer\s+[A-Za-z0-9._-]{12,}|eyJ[A-Za-z0-9_-]{10,}|sk-[A-Za-z0-9]{16,}|oaiapp_[A-Za-z0-9]{8,})/iu.test(value)
}

function extractMeasuredHeaders(headersObj) {
  const allRedacted = {}
  const codexAndRatelimit = {}
  let turnStatePresent = false

  for (const [rawKey, rawValue] of Object.entries(headersObj)) {
    const key = rawKey.toLowerCase()
    if (SECRET_HEADER_NAMES.has(key)) continue
    if (key === 'x-codex-turn-state') {
      turnStatePresent = true
      allRedacted[key] = REDACTED
      codexAndRatelimit[key] = REDACTED
      continue
    }
    const safeVal = looksSecret(String(rawValue)) ? REDACTED : String(rawValue)
    if (key.startsWith('x-codex-') || key.startsWith('x-ratelimit-')) {
      codexAndRatelimit[key] = safeVal
      allRedacted[key] = safeVal
    } else if (/^(x-request-id|retry-after|cf-ray|x-openai-|content-type)$/u.test(key)) {
      allRedacted[key] = safeVal
    } else {
      allRedacted[key] = REDACTED
    }
  }

  return { turnStatePresent, codexAndRatelimit, headers: allRedacted }
}

function parseServiceTiersFromModel(model) {
  if (Array.isArray(model?.serviceTiers) && model.serviceTiers.length > 0) {
    return model.serviceTiers
  }
  const rawTiers = model?.raw?.service_tiers
  if (!Array.isArray(rawTiers)) return []
  const parsed = []
  for (const item of rawTiers) {
    if (typeof item === 'string' && item.length > 0) {
      parsed.push({ id: item })
    } else if (typeof item === 'object' && item !== null && typeof item.id === 'string' && item.id.length > 0) {
      parsed.push({
        id: item.id,
        ...(typeof item.name === 'string' ? { name: item.name } : {}),
        ...(typeof item.description === 'string' ? { description: item.description } : {}),
      })
    }
  }
  return parsed
}

function hasPriorityTier(model) {
  const tiers = parseServiceTiersFromModel(model)
  const unsupported = Array.isArray(model?.unsupportedServiceTiers) ? model.unsupportedServiceTiers : []
  return tiers.some(t => t.id === 'priority') && !unsupported.includes('priority')
}

function pickEffort(model) {
  const efforts = Array.isArray(model?.reasoningEfforts) ? model.reasoningEfforts : []
  if (efforts.includes('low')) return 'low'
  if (efforts.includes('none')) return 'none'
  if (typeof model?.defaultReasoningEffort === 'string' && model.defaultReasoningEffort.length > 0) {
    return model.defaultReasoningEffort
  }
  return efforts[0]
}

function buildStaticPrefix(targetTokens = 1800) {
  // Construct deterministic, token-rich technical reference clauses (>= 1200 tokens)
  // with zero secrets or private paths so prompt caching activates cleanly.
  const lines = [
    'REFERENCE PROTOCOL SPECIFICATION FOR LIVE PROMPT-CACHE VERIFICATION (NON-SECRET FIXTURE).',
    'Follow user instructions concisely and respond with only the exact requested acknowledgment token.',
    '',
  ]
  const domains = [
    'transport-framing',
    'session-affinity',
    'cache-partitioning',
    'stream-translation',
    'admission-gating',
    'quota-accounting',
    'catalog-normalization',
    'replay-integrity',
  ]
  const actions = ['preserve', 'validate', 'normalize', 'measure', 'route', 'redact', 'serialize', 'isolate']
  let clause = 1
  while (lines.join('\n').length < targetTokens * 5.2) {
    const domain = domains[(clause - 1) % domains.length]
    const action = actions[(clause * 3) % actions.length]
    lines.push(
      `Clause ${String(clause).padStart(3, '0')} [${domain}]: `
      + `Always ${action} deterministic prefix boundaries across consecutive turns by keeping leading `
      + `instructions, tool declarations, and earlier conversation messages byte-identical while tracking `
      + `input_tokens, cached_tokens, output_tokens, and server-reported service_tier values for turn ${clause}.`,
    )
    clause += 1
  }
  return lines.join('\n')
}

async function sendResponsesTurn({ requestUrl, accessToken, body, timeoutMs = 90_000 }) {
  const headers = {
    authorization: `Bearer ${accessToken}`,
    'content-type': 'application/json',
    ...attributionHeaders(),
    ...(body.prompt_cache_key !== undefined ? { 'session-id': body.prompt_cache_key } : {}),
  }

  const startedAt = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  let response
  try {
    response = await fetch(requestUrl, {
      method: 'POST',
      redirect: 'error',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    })
  } finally {
    clearTimeout(timer)
  }

  const rawHeaders = {}
  response.headers.forEach((value, key) => {
    rawHeaders[key] = value
  })
  const headerInfo = extractMeasuredHeaders(rawHeaders)

  if (!response.ok) {
    const errText = await response.text().catch(() => '')
    let parsedError
    try {
      const obj = JSON.parse(errText)
      parsedError = {
        code: obj?.error?.code,
        param: obj?.error?.param,
        type: obj?.error?.type,
        message: typeof obj?.error?.message === 'string' && !looksSecret(obj.error.message)
          ? obj.error.message.slice(0, 300)
          : typeof obj?.detail === 'string' && !looksSecret(obj.detail)
            ? obj.detail.slice(0, 300)
            : undefined,
      }
    } catch {
      parsedError = { rawExcerpt: looksSecret(errText) ? REDACTED : errText.slice(0, 200) }
    }
    return {
      ok: false,
      status: response.status,
      latencyMs: Date.now() - startedAt,
      ...headerInfo,
      error: parsedError,
    }
  }

  let responseId
  let responseModel
  let createdServiceTier
  let completedServiceTier
  let completedStatus
  let inputTokens = 0
  let cachedTokens = 0
  let outputTokens = 0
  let reasoningTokens = 0
  let totalTokens = 0
  let assistantText = ''
  const observedEventTypes = new Set()

  if (response.body !== null) {
    for await (const { event, data } of parseSseEvents(response.body, undefined, undefined, timeoutMs)) {
      observedEventTypes.add(event)
      let payload
      try {
        payload = JSON.parse(data)
      } catch {
        payload = undefined
      }
      if (!payload || typeof payload !== 'object') continue

      const payloadType = typeof payload.type === 'string' ? payload.type : event
      if (payloadType === 'response.created') {
        if (typeof payload.response?.id === 'string') responseId = payload.response.id
        if (typeof payload.response?.model === 'string') responseModel = payload.response.model
        if (payload.response?.service_tier !== undefined) createdServiceTier = payload.response.service_tier
      } else if (payloadType === 'response.output_text.delta' && typeof payload.delta === 'string') {
        assistantText += payload.delta
      } else if (
        payloadType === 'response.completed'
        || payloadType === 'response.incomplete'
        || payloadType === 'response.failed'
      ) {
        completedStatus = payload.response?.status ?? payloadType
        if (typeof payload.response?.id === 'string') responseId = payload.response.id
        if (typeof payload.response?.model === 'string') responseModel = payload.response.model
        if (payload.response?.service_tier !== undefined) completedServiceTier = payload.response.service_tier
        const usage = payload.response?.usage
        if (usage && typeof usage === 'object') {
          inputTokens = Number(usage.input_tokens ?? 0)
          cachedTokens = Number(usage.input_tokens_details?.cached_tokens ?? 0)
          outputTokens = Number(usage.output_tokens ?? 0)
          reasoningTokens = Number(usage.output_tokens_details?.reasoning_tokens ?? 0)
          totalTokens = Number(usage.total_tokens ?? 0)
        }
      }
    }
  }

  return {
    ok: true,
    status: response.status,
    latencyMs: Date.now() - startedAt,
    responseId,
    responseModel,
    completedStatus,
    requestedServiceTier: body.service_tier ?? 'omitted (default)',
    createdServiceTier: createdServiceTier ?? null,
    completedServiceTier: completedServiceTier ?? null,
    input_tokens: inputTokens,
    cached_tokens: cachedTokens,
    uncached_input_tokens: Math.max(0, inputTokens - cachedTokens),
    output_tokens: outputTokens,
    reasoning_tokens: reasoningTokens,
    total_tokens: totalTokens,
    cacheHitRatio: inputTokens > 0 ? Number((cachedTokens / inputTokens).toFixed(4)) : 0,
    ...headerInfo,
    observedEventCount: observedEventTypes.size,
    // Keep short assistant text in memory for append-only history, never persisted.
    _inMemoryReplyText: assistantText.trim(),
  }
}

function summarizeTurnForReport(turnResult, extra = {}) {
  const { _inMemoryReplyText: _drop, ...safe } = turnResult
  return { ...extra, ...safe }
}

const storePath = resolveStorePath(arg('--store'))
const baseUrl = arg('--base', API_BASE_URL)
const requestUrl = tokenApiUrl(baseUrl, '/responses')
const outPath = arg('--out', '/tmp/siwc-v220-probe-report.json')
const spacingMs = Number(arg('--spacing-ms', '10000'))
const prefixTokens = Number(arg('--prefix-tokens', '4500'))
const dryRun = has('--plan')

const store = new AccountsStore(storePath)
const activeAccount = await store.active()
if (!activeAccount) {
  console.error('No active SIWC account found in store.')
  process.exit(1)
}

const { account, accessToken } = await ensureAccessToken(store)

let catalogSource = 'cached'
let catalogModels = Array.isArray(account.models) ? account.models : []
if (!dryRun) {
  try {
    const live = await fetchModels(accessToken, { apiBaseUrl: baseUrl })
    if (!live.notModified && live.models.length > 0) {
      catalogModels = live.models
      catalogSource = 'live-refresh-in-memory'
    } else if (live.notModified) {
      catalogSource = 'cached-304-not-modified'
    }
  } catch (err) {
    catalogSource = `cached-fallback (${err instanceof Error ? err.message : String(err)})`
  }
}

const eligibleModels = catalogModels.filter(m =>
  (m.visibility === 'list' || m.visibility === undefined) && hasPriorityTier(m),
)

if (eligibleModels.length === 0) {
  console.error('No eligible listed model advertising service_tiers=["priority"] was found.')
  process.exit(2)
}

const requestedModelA = arg('--model')
const modelAObj = requestedModelA
  ? eligibleModels.find(m => m.slug === requestedModelA) ?? eligibleModels[0]
  : eligibleModels.find(m => m.slug === 'gpt-6.2-astra') ?? eligibleModels[0]

const requestedModelB = arg('--model-b')
const modelBObj = requestedModelB
  ? eligibleModels.find(m => m.slug === requestedModelB)
  : eligibleModels.find(m => m.slug !== modelAObj.slug && m.slug === 'gpt-6.2-sol')
    ?? eligibleModels.find(m => m.slug !== modelAObj.slug)

const modelA = modelAObj.slug
const modelB = modelBObj?.slug
const modelADisclosedTiers = parseServiceTiersFromModel(modelAObj)
const modelBDisclosedTiers = modelBObj ? parseServiceTiersFromModel(modelBObj) : []

const probe1SessionId = `probe-v220-p1-${randomUUID()}`
const probe1Body = buildResponsesRequest({
  model: modelA,
  items: [{ role: 'user', id: 'p1-u1', parts: [{ kind: 'text', text: 'Reply with only OK.' }] }],
  effort: pickEffort(modelAObj),
  reasoningSummary: false,
  sessionId: probe1SessionId,
  serviceTier: 'priority',
})

const staticSystemPrefix = buildStaticPrefix(Math.max(1200, Math.floor(prefixTokens * 0.45)))
const staticUserPrefix = buildStaticPrefix(Math.max(1200, Math.floor(prefixTokens * 0.55)))
const probe2SessionId = `probe-v220-p2-${randomUUID()}`

if (dryRun) {
  console.log(JSON.stringify({
    planOnly: true,
    catalogSource,
    eligibleModels: eligibleModels.map(m => ({ slug: m.slug, serviceTiers: parseServiceTiersFromModel(m) })),
    modelA,
    modelB: modelB ?? null,
    probe1BodyKeys: Object.keys(probe1Body),
    staticPrefixChars: staticSystemPrefix.length + staticUserPrefix.length,
    spacingMs,
    prefixTokens,
  }, null, 2))
  process.exit(0)
}

console.log(`[Probe 1] Sending 1-turn priority request: model=${modelA} disclosedTiers=${JSON.stringify(modelADisclosedTiers)}`)
const probe1Raw = await sendResponsesTurn({ requestUrl, accessToken, body: probe1Body })
const probe1Report = summarizeTurnForReport(probe1Raw, {
  model: modelA,
  disclosedServiceTiers: modelADisclosedTiers,
  prompt_cache_key_len: probe1Body.prompt_cache_key?.length ?? 0,
})
console.log(`[Probe 1] status=${probe1Report.status} createdServiceTier=${probe1Report.createdServiceTier} completedServiceTier=${probe1Report.completedServiceTier} input=${probe1Report.input_tokens} cached=${probe1Report.cached_tokens} output=${probe1Report.output_tokens}`)

// Probe 2: Mid-session switch cold-cache measurement
const sleep = ms => new Promise(resolveFn => setTimeout(resolveFn, ms))
const history = []
const probe2Turns = []

// Turn 1: default tier, model A
history.push({
  role: 'user',
  id: 'p2-u1',
  parts: [{ kind: 'text', text: `${staticUserPrefix}\n\nTurn 1: Reply with only ACK-1.` }],
})
const turn1Body = buildResponsesRequest({
  model: modelA,
  system: staticSystemPrefix,
  items: history,
  effort: pickEffort(modelAObj),
  reasoningSummary: false,
  sessionId: probe2SessionId,
})
console.log(`[Probe 2 / Turn 1] model=${modelA} service_tier=omitted (default)`)
const turn1Raw = await sendResponsesTurn({ requestUrl, accessToken, body: turn1Body })
probe2Turns.push(summarizeTurnForReport(turn1Raw, {
  turn: 1,
  label: 'default_baseline',
  model: modelA,
  wireHasServiceTier: Object.hasOwn(turn1Body, 'service_tier'),
}))
console.log(`[Probe 2 / Turn 1] status=${turn1Raw.status} input=${turn1Raw.input_tokens} cached=${turn1Raw.cached_tokens} service_tier=${turn1Raw.completedServiceTier}`)
history.push({ role: 'assistant', id: 'p2-a1', parts: [{ kind: 'text', text: turn1Raw._inMemoryReplyText || 'ACK-1' }] })

await sleep(spacingMs)

// Turn 2: default tier, same model A (confirm warm cache hit)
history.push({ role: 'user', id: 'p2-u2', parts: [{ kind: 'text', text: 'Turn 2: Reply with only ACK-2.' }] })
const turn2Body = buildResponsesRequest({
  model: modelA,
  system: staticSystemPrefix,
  items: history,
  effort: pickEffort(modelAObj),
  reasoningSummary: false,
  sessionId: probe2SessionId,
})
console.log(`[Probe 2 / Turn 2] model=${modelA} service_tier=omitted (warm cache check)`)
const turn2Raw = await sendResponsesTurn({ requestUrl, accessToken, body: turn2Body })
probe2Turns.push(summarizeTurnForReport(turn2Raw, {
  turn: 2,
  label: 'default_warm_confirm',
  model: modelA,
  wireHasServiceTier: Object.hasOwn(turn2Body, 'service_tier'),
}))
console.log(`[Probe 2 / Turn 2] status=${turn2Raw.status} input=${turn2Raw.input_tokens} cached=${turn2Raw.cached_tokens} service_tier=${turn2Raw.completedServiceTier}`)
history.push({ role: 'assistant', id: 'p2-a2', parts: [{ kind: 'text', text: turn2Raw._inMemoryReplyText || 'ACK-2' }] })

await sleep(spacingMs)

// Turn 3: switch service_tier to 'priority' mid-session on SAME session-id / prompt_cache_key & same model A
history.push({ role: 'user', id: 'p2-u3', parts: [{ kind: 'text', text: 'Turn 3: Reply with only ACK-3.' }] })
const turn3Body = buildResponsesRequest({
  model: modelA,
  system: staticSystemPrefix,
  items: history,
  effort: pickEffort(modelAObj),
  reasoningSummary: false,
  sessionId: probe2SessionId,
  serviceTier: 'priority',
})
console.log(`[Probe 2 / Turn 3] model=${modelA} service_tier=priority (mid-session tier switch)`)
const turn3Raw = await sendResponsesTurn({ requestUrl, accessToken, body: turn3Body })
probe2Turns.push(summarizeTurnForReport(turn3Raw, {
  turn: 3,
  label: 'switch_service_tier_to_priority',
  model: modelA,
  wireHasServiceTier: Object.hasOwn(turn3Body, 'service_tier'),
}))
console.log(`[Probe 2 / Turn 3] status=${turn3Raw.status} input=${turn3Raw.input_tokens} cached=${turn3Raw.cached_tokens} service_tier=${turn3Raw.completedServiceTier}`)
history.push({ role: 'assistant', id: 'p2-a3', parts: [{ kind: 'text', text: turn3Raw._inMemoryReplyText || 'ACK-3' }] })

// Turn 4 (if another eligible model exists): switch model mid-session on SAME session-id / prompt_cache_key
if (modelBObj && modelB) {
  await sleep(spacingMs)
  history.push({ role: 'user', id: 'p2-u4', parts: [{ kind: 'text', text: 'Turn 4: Reply with only ACK-4.' }] })
  const turn4Body = buildResponsesRequest({
    model: modelB,
    system: staticSystemPrefix,
    items: history,
    effort: pickEffort(modelBObj),
    reasoningSummary: false,
    sessionId: probe2SessionId,
  })
  console.log(`[Probe 2 / Turn 4] model=${modelB} service_tier=omitted (mid-session model switch)`)
  const turn4Raw = await sendResponsesTurn({ requestUrl, accessToken, body: turn4Body })
  probe2Turns.push(summarizeTurnForReport(turn4Raw, {
    turn: 4,
    label: 'switch_model_mid_session',
    model: modelB,
    wireHasServiceTier: Object.hasOwn(turn4Body, 'service_tier'),
  }))
  console.log(`[Probe 2 / Turn 4] status=${turn4Raw.status} input=${turn4Raw.input_tokens} cached=${turn4Raw.cached_tokens} service_tier=${turn4Raw.completedServiceTier}`)
}

const turn2WarmConfirmed = (turn2Raw.cached_tokens ?? 0) > 0
const turn3ColdOnTierSwitch = turn3Raw.ok ? (turn3Raw.cached_tokens ?? 0) === 0 : null
const turn4 = probe2Turns.find(t => t.turn === 4)
const turn4ColdOnModelSwitch = turn4 && turn4.ok ? (turn4.cached_tokens ?? 0) === 0 : null

const report = {
  generatedAt: new Date().toISOString(),
  endpoint: requestUrl,
  catalogSource,
  eligibleModels: eligibleModels.map(m => ({
    slug: m.slug,
    visibility: m.visibility ?? null,
    contextWindow: m.contextWindow ?? null,
    serviceTiers: parseServiceTiersFromModel(m),
  })),
  probe1_priority_single_turn: probe1Report,
  probe2_mid_session_switch: {
    sessionAffinity: {
      prompt_cache_key_matches_session_id_header: true,
      staticPrefixChars: staticSystemPrefix.length + staticUserPrefix.length,
      staticSystemPrefixChars: staticSystemPrefix.length,
      staticUserPrefixChars: staticUserPrefix.length,
      spacingMs,
      modelA,
      modelADisclosedTiers,
      modelB: modelB ?? null,
      modelBDisclosedTiers,
    },
    turns: probe2Turns,
    observations: {
      turn2WarmCacheConfirmed: turn2WarmConfirmed,
      turn3PrioritySwitchColdCache: turn3ColdOnTierSwitch,
      turn3CacheDeltaVsTurn2: turn3Raw.ok && turn2Raw.ok ? {
        turn2CachedTokens: turn2Raw.cached_tokens,
        turn3CachedTokens: turn3Raw.cached_tokens,
        turn3InputTokens: turn3Raw.input_tokens,
      } : null,
      turn4ModelSwitchColdCache: turn4ColdOnModelSwitch,
      turn4CacheDeltaVsTurn2: turn4 && turn4.ok && turn2Raw.ok ? {
        turn2CachedTokens: turn2Raw.cached_tokens,
        turn4CachedTokens: turn4.cached_tokens,
        turn4InputTokens: turn4.input_tokens,
      } : null,
    },
  },
}

await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
console.log(`Wrote redacted probe report to ${outPath}`)
