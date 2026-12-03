/**
 * DSH -> SIWC request mapper (lane8 §5, migration step M4).
 *
 * `serializeRequest` keeps its exported contract: it turns a harness
 * `GenerateOptions` into the portable `SiwcRequest` IR and renders it through
 * the core wire builder (`siwc-core/core/wire/request`). The plan-usage contract —
 * `store:false`, `stream:true`, system prompts as top-level `instructions`
 * (never `role:"system"` input items), function tools only, no refused fields —
 * is enforced by the builder; this layer rethrows the builder's `SiwcError` as
 * the host's `LlmError` with the identical code and message.
 *
 * Attachments: this route carries text only, so every image and file occurrence
 * is projected to the host's OWN model-visible text (`textOnlyImageText`,
 * `fileHandleText`) while the IR is built. The projection lives in the mapper's
 * complete block walk rather than the host's surface helpers because it must
 * also enter tool-result content, which `projectImagesForTextModel` does not
 * walk — an image there used to poison every later request. The text is the
 * host's verbatim vocabulary, so the route cannot diverge from the shared image
 * policy, and a session containing an attachment stays sendable. The portable
 * builder still refuses raw image/file IR: it holds no attachment bytes, and
 * that invariant is unchanged.
 *
 * Prompt caching (0.2.1-rc.5):
 * - `prompt_cache_key` = the harness session id (hashed when longer than
 *   64 chars), stable across every turn of one session.
 * - The adapter mirrors this value in the `session-id` request header as a
 *   cache-affinity hint. Cache-hit effectiveness remains route-dependent.
 * - Only the LEADING system messages become `instructions`. A later system
 *   message (DSH sends one when the prompt changes, because the adapter
 *   declares `systemPromptUpdate: 'in-history'`) becomes a developer item
 *   in place, so the cached prefix above it survives.
 *
 * Reasoning replay: with `store: false` there is no server-side state, so
 * the request asks for `reasoning.encrypted_content` and the adapter keeps
 * each completed reasoning item in the message's ReplayEnvelope. Replay
 * only happens when the envelope's key matches this account + model.
 *
 * @module dsh-chatgpt-siwc/serialize
 */
import type { GenerateOptions, ModelModality } from '@deepseek-ai/dsh-llm';
import type { ResponsesRequest } from 'siwc-core/core/wire/request';
export { EFFORT_MAP, promptCacheKey, replayKey } from 'siwc-core/core/wire/request';
export type { ResponsesInputItem, ResponsesRequest } from 'siwc-core/core/wire/request';
/** Adapter-private replay data for one response (see ReplayEnvelope). */
export interface SiwcReplayResponse {
    v: 1;
    key: string;
}
/** One per emitted block: a reasoning block's native item, or null. */
export type SiwcReplayBlock = {
    encrypted_content: string;
    summary: {
        type: 'summary_text';
        text: string;
    }[];
} | null;
/**
 * The input modalities a serialized request can actually carry today.
 * Attachment bytes are not carried yet: image and file occurrences are
 * projected to the host's stable placeholder/handle text, so the adapter's
 * modality declaration is the catalog's advertised set intersected with this
 * one — never a claim the serializer cannot honor.
 */
export declare const SERIALIZABLE_INPUT_MODALITIES: readonly ModelModality[];
/**
 * Build one Responses request from a harness request.
 * @param options - the harness request.
 * @param defaults - adapter defaults (reasoning effort when the request names none).
 * @returns the wire body; forbidden fields are absent by construction.
 */
export declare function serializeRequest(options: GenerateOptions, defaults?: {
    reasoningEffort?: string;
    reasoningSummary?: boolean;
    replayKey?: string;
    serviceTier?: 'default' | 'priority';
}): ResponsesRequest;
