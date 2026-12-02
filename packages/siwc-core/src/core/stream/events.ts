/**
 * Stable internal stream event model (lane8 §2.1). The portable translator
 * emits these; a host maps them to its own chunk vocabulary and MUST ignore
 * unknown event types (§2.2.6), which lets core add events in a minor version.
 * No host imports and no `node:*` — this module is portable.
 *
 * @module dsh-chatgpt-siwc/core/stream/events
 */
import type { SiwcReplayRecord } from '../ir.ts'

export type SiwcBlockKind = 'text' | 'reasoning' | 'tool-call'

export type SiwcEvent =
  | { type: 'block.start'; index: number; kind: SiwcBlockKind }
  | { type: 'text.delta'; index: number; text: string; refusal?: true }
  | { type: 'reasoning.delta'; index: number; text: string; source: 'summary' | 'raw' }
  | { type: 'tool-call.delta'; index: number; callId: string; name?: string; argumentsDelta: string }
  | { type: 'block.end'; index: number; block: SiwcFinalBlock }
  | { type: 'usage'; usage: SiwcUsage }
  | { type: 'finish'; reason: 'stop' | 'tool-calls' | 'max-tokens' | 'aborted'; replay?: SiwcReplayRecord }
  | { type: 'diagnostic'; code: SiwcDiagnosticCode; wireType?: string; detail?: string }
// The RESERVED `limits` event (§2.1) is added once D-10's usage-limits source is
// wired; SiwcLimits is not defined yet, so it is intentionally absent here. The
// host mapper's default arm already drops unknown types, so adding it is minor.

export type SiwcFinalBlock =
  | { kind: 'text'; text: string }
  | { kind: 'reasoning'; text: string }
  | { kind: 'tool-call'; callId: string; name: string; arguments: string }

/** Raw wire usage kept intact by core; the host subtracts cache reads (sheet §6.9). */
export interface SiwcUsage {
  /** RAW input tokens from the wire, cached included. */
  inputTokens: number
  /** input_tokens_details.cached_tokens ?? 0. */
  cachedInputTokens: number
  outputTokens: number
  reasoningTokens?: number
  totalTokens?: number
}

export type SiwcDiagnosticCode =
  | 'unknown-event-type'
  | 'unknown-payload-keys'
  | 'unparseable-frame'
  | 'unknown-item-type'
