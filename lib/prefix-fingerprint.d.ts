import type { ResponsesRequest } from './serialize.ts';
/** The cache-relevant prefix of one request, as stable per-field digests. */
export interface RequestFingerprint {
    /** Digest of the instructions string, or null when absent. */
    instructions: string | null;
    /** Digest of the canonical tools array, or null when absent. */
    tools: string | null;
    /** Digest of each input item, in wire order. */
    input: string[];
}
/** Fingerprint the prefix fields that determine prompt-cache reuse. */
export declare function fingerprintRequest(body: ResponsesRequest): RequestFingerprint;
/** The first prefix field that differs between two requests. */
export interface PrefixDiff {
    field: 'instructions' | 'tools' | 'input';
    /** Input item position when field === 'input'. */
    index?: number;
    previous: string | null;
    current: string | null;
}
/**
 * Walk instructions, tools, then input items in order and return the first
 * differing field. A purely appended tail (shared leading prefix identical)
 * yields null — the cacheable prefix is intact, which is the append-only case
 * the cache discipline relies on.
 */
export declare function firstPrefixDiff(prev: RequestFingerprint, next: RequestFingerprint): PrefixDiff | null;
/** One instrument record: the request prefix, its first diff, and raw usage. */
export interface PrefixCacheRecord {
    promptCacheKey: string | undefined;
    fingerprint: RequestFingerprint;
    /** First differing field vs the previous request in this session, or null. */
    firstDiff: PrefixDiff | null;
    /** Provider-reported cached input tokens (raw, not the uncached-only mapping). */
    cachedTokens: number;
    /** Provider-reported total input tokens (raw). */
    inputTokens: number;
}
/** Raw Responses usage shape needed by the instrument. */
export interface PrefixUsage {
    input_tokens?: number;
    input_tokens_details?: {
        cached_tokens?: number;
    };
}
/**
 * Tracks the last fingerprint per prompt_cache_key and produces one record per
 * request. State is per-adapter; requests without a session key are not tracked
 * (cache affinity needs a stable key).
 */
export declare class PrefixCacheTracker {
    private readonly last;
    observe(body: ResponsesRequest, usage: PrefixUsage | undefined): PrefixCacheRecord;
}
