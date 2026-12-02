/**
 * Permanent prefix-cache instrument. Fingerprints the cache-relevant prefix
 * of every Responses request — instructions, tool bytes, and each input item
 * in wire order — and pairs it with the provider's reported cached_tokens. On
 * a miss the first differing field versus the previous request in the same
 * session is one diff away. This is a diagnostic side-channel: it never alters
 * the wire body or the emitted StreamChunks.
 *
 * Provider-layer pure: no harness imports (M1 boundary). Digests are short
 * sha256 hashes of canonical JSON, stable across turns of one session.
 *
 * @module dsh-chatgpt-siwc/prefix-fingerprint
 */
import { createHash } from 'node:crypto'
import type { ResponsesRequest } from './serialize.ts'

/** Short stable digest of a canonical JSON value (16 hex chars). */
function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16)
}

/** The cache-relevant prefix of one request, as stable per-field digests. */
export interface RequestFingerprint {
  /** Digest of the instructions string, or null when absent. */
  instructions: string | null
  /** Digest of the canonical tools array, or null when absent. */
  tools: string | null
  /** Digest of each input item, in wire order. */
  input: string[]
}

/** Fingerprint the prefix fields that determine prompt-cache reuse. */
export function fingerprintRequest(body: ResponsesRequest): RequestFingerprint {
  return {
    instructions: body.instructions !== undefined ? digest(body.instructions) : null,
    tools: body.tools !== undefined ? digest(body.tools) : null,
    input: body.input.map(item => digest(item)),
  }
}

/** The first prefix field that differs between two requests. */
export interface PrefixDiff {
  field: 'instructions' | 'tools' | 'input'
  /** Input item position when field === 'input'. */
  index?: number
  previous: string | null
  current: string | null
}

/**
 * Walk instructions, tools, then input items in order and return the first
 * differing field. A purely appended tail (shared leading prefix identical)
 * yields null — the cacheable prefix is intact, which is the append-only case
 * the cache discipline relies on.
 */
export function firstPrefixDiff(prev: RequestFingerprint, next: RequestFingerprint): PrefixDiff | null {
  if (prev.instructions !== next.instructions) {
    return { field: 'instructions', previous: prev.instructions, current: next.instructions }
  }
  if (prev.tools !== next.tools) {
    return { field: 'tools', previous: prev.tools, current: next.tools }
  }
  const shared = Math.min(prev.input.length, next.input.length)
  for (let i = 0; i < shared; i++) {
    if (prev.input[i] !== next.input[i]) {
      return { field: 'input', index: i, previous: prev.input[i] ?? null, current: next.input[i] ?? null }
    }
  }
  return null
}

/** One instrument record: the request prefix, its first diff, and raw usage. */
export interface PrefixCacheRecord {
  promptCacheKey: string | undefined
  fingerprint: RequestFingerprint
  /** First differing field vs the previous request in this session, or null. */
  firstDiff: PrefixDiff | null
  /** Provider-reported cached input tokens (raw, not the uncached-only mapping). */
  cachedTokens: number
  /** Provider-reported total input tokens (raw). */
  inputTokens: number
}

/** Raw Responses usage shape needed by the instrument. */
export interface PrefixUsage {
  input_tokens?: number
  input_tokens_details?: { cached_tokens?: number }
}

/**
 * Tracks the last fingerprint per prompt_cache_key and produces one record per
 * request. State is per-adapter; requests without a session key are not tracked
 * (cache affinity needs a stable key).
 */
export class PrefixCacheTracker {
  private readonly last = new Map<string, RequestFingerprint>()

  observe(body: ResponsesRequest, usage: PrefixUsage | undefined): PrefixCacheRecord {
    const fingerprint = fingerprintRequest(body)
    const key = body.prompt_cache_key
    const previous = key !== undefined ? this.last.get(key) : undefined
    const firstDiff = previous !== undefined ? firstPrefixDiff(previous, fingerprint) : null
    if (key !== undefined) this.last.set(key, fingerprint)
    return {
      promptCacheKey: key,
      fingerprint,
      firstDiff,
      cachedTokens: usage?.input_tokens_details?.cached_tokens ?? 0,
      inputTokens: usage?.input_tokens ?? 0,
    }
  }
}
