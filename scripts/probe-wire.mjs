#!/usr/bin/env node
/**
 * Gated CLI for the SIWC cache probe (Sheet WP#1). BUILD is ungated; this live
 * runner is D-05-gated. It refuses to send anything unless the operator supplies
 * the explicit go phrase AND --operator-confirm. The pure planner/recorder lives
 * in lib/probe.js; this script only wires real fetch + the account store AFTER
 * authorization passes. No prompts/tokens/account ids are ever written.
 *
 * Usage (authorized live run, operator present):
 *   SIWC_PROBE_GO='I-am-the-operator-and-I-authorize-this-live-SIWC-probe' \
 *   node scripts/probe-wire.mjs --operator-confirm --cells P1,P5 --model gpt-6.1 --out probe.json
 *
 * Dry plan (no network, no authorization needed):
 *   node scripts/probe-wire.mjs --plan --cells P1,P5 --model gpt-6.1
 */
import { writeFile } from 'node:fs/promises'
import { authorizeProbe, planCell, enforceBudget, runProbe, PROBE_GO_PHRASE, PROBE_MATRIX } from '../lib/probe.js'
import { AccountsStore } from '../lib/store.js'
import { ensureAccessToken } from '../lib/oauth.js'
import { parseSseEvents } from '../lib/sse.js'

function arg(name, fallback) {
  const i = process.argv.indexOf(name)
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback
}
const has = name => process.argv.includes(name)

const cells = (arg('--cells', 'P1,P5')).split(',').map(s => s.trim()).filter(Boolean)
const model = arg('--model', 'gpt-6.1')
const sessionId = arg('--session', `probe-${Date.now()}`)
const planOnly = has('--plan')

const plan = []
for (const cell of cells) {
  const meta = PROBE_MATRIX.find(c => c.id === cell)
  if (meta === undefined) { console.error(`unknown cell ${cell}`); process.exit(2) }
  for (const variant of meta.variants) plan.push(...planCell(cell, variant, { model, sessionId }))
}

if (planOnly) {
  const budget = enforceBudget(plan)
  console.log(JSON.stringify({ planOnly: true, requests: plan.length, budget, plan }, null, 2))
  process.exit(budget.ok ? 0 : 1)
}

const authorization = { operatorPresent: has('--operator-confirm'), goPhrase: process.env.SIWC_PROBE_GO ?? '' }
const gate = authorizeProbe(authorization)
if (!gate.authorized) { console.error(gate.reason); process.exit(3) }

const store = new AccountsStore()
const { accessToken } = await ensureAccessToken(store)
const baseUrl = arg('--base', 'https://api.openai.com/v1')

const deps = {
  authorization,
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  send: async request => {
    const response = await fetch(`${baseUrl}/responses`, {
      method: 'POST', redirect: 'error',
      headers: { ...request.headers, authorization: `Bearer ${accessToken}` },
      body: JSON.stringify(request.body),
    })
    const headers = {}
    response.headers.forEach((value, name) => { headers[name] = value })
    const events = []
    if (response.body !== null) for await (const event of parseSseEvents(response.body)) events.push(event)
    return { status: response.status, headers, events }
  },
}

const report = await runProbe(deps, plan)
const out = arg('--out', 'probe-report.json')
await writeFile(out, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
console.log(`wrote ${report.requests.length} redacted records to ${out}; ratio=${report.metric.ratio.toFixed(4)}`)
