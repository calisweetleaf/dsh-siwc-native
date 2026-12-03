/**
 * Portable SIWC request IR (lane8 §1.3, migration step M4).
 *
 * The semantic request the engine builds before any wire rendering: roles,
 * ordered parts, function-tool specs, and the encrypted-reasoning replay record.
 * Zero host or Node imports — this module is the portable core's vocabulary,
 * shared by the wire builder (core/wire/request.ts) and the DSH mapper
 * (serialize.ts). The wire body it renders into is the public Responses shape.
 *
 * @module dsh-chatgpt-siwc/core/ir
 */
/** Conversation roles the IR carries (a system prompt may also ride as `system`). */
export type SiwcRole = 'system' | 'developer' | 'user' | 'assistant' | 'tool';
/**
 * One image's request-version payload, already resolved by the host from the
 * durable attachment store. `base64` is the canonical encoding of the exact
 * bytes the route sends. The core performs no I/O and holds no store.
 */
export interface SiwcInlineImage {
    /** Verified image media type, e.g. `image/png`. */
    mediaType: string;
    /** Canonical base64 of the request-version bytes. */
    base64: string;
}
/**
 * One input-side part: text, an attachment reference, or a tool result.
 *
 * An image carrying `inline` is sendable and renders as `input_image`. Without
 * it the part is a bare reference the builder refuses: a portable caller that
 * never resolved bytes must not silently lose the occurrence. Files never reach
 * a provider natively (request assembly projects them to handle text), so a
 * file part is always refused here.
 */
export type SiwcInputPart = {
    kind: 'text';
    text: string;
} | {
    kind: 'image';
    ref: string;
    inline?: SiwcInlineImage;
} | {
    kind: 'file';
    ref: string;
} | {
    kind: 'tool-result';
    callId: string;
    parts: readonly SiwcInputPart[];
    isError?: boolean;
};
/** One assistant-side part: visible text, plaintext reasoning, or a tool call. */
export type SiwcAssistantPart = {
    kind: 'text';
    text: string;
} | {
    kind: 'reasoning';
    text: string;
} | {
    kind: 'tool-call';
    callId: string;
    name: string;
    arguments: string;
};
/** One ordered conversation item. `id` names the source message in refusals. */
export type SiwcItem = {
    role: 'system' | 'developer' | 'user';
    id: string;
    parts: readonly SiwcInputPart[];
} | {
    role: 'assistant';
    id: string;
    parts: readonly SiwcAssistantPart[];
    replay?: SiwcReplayRecord;
} | {
    role: 'tool';
    id: string;
    callId: string;
    parts: readonly SiwcInputPart[];
    isError?: boolean;
};
/** A function tool the request advertises (hosted tools are never sent). */
export interface SiwcToolSpec {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
}
/**
 * The semantic request. `system` is the joined top-level instructions; `effort`
 * is the resolved raw effort string the wire builder validates against the
 * Responses vocabulary. `reasoningSummary` preserves the adapter's summary
 * toggle (false omits `reasoning.summary` even when reasoning is enabled).
 */
export interface SiwcRequest {
    model: string;
    system?: string;
    items: readonly SiwcItem[];
    tools?: readonly SiwcToolSpec[];
    effort?: string;
    reasoningSummary?: boolean;
    sessionId?: string;
    serviceTier?: 'priority';
    signal?: AbortSignal;
}
/** Encrypted-reasoning replay for one assistant item, keyed to account + model. */
export interface SiwcReplayRecord {
    v: 1;
    key: string;
    blocks: readonly ({
        encrypted_content: string;
        summary: {
            type: 'summary_text';
            text: string;
        }[];
    } | null)[];
}
