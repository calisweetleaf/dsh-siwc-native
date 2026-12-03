/**
 * Responses wire builder (lane8 §5, M4; moved to portable core in M10).
 *
 * Renders the portable SiwcRequest IR into the public `POST /v1/responses` body
 * under a plan token, enforcing the plan-usage contract by omission:
 * `store:false`, `stream:true`, system prompts as top-level `instructions`
 * (never `role:"system"` input items), function tools only, and none of the
 * refused fields (`max_output_tokens`, `temperature`, `top_p`,
 * `prompt_cache_retention`, `truncation`, `metadata`, `user`).
 *
 * Images: a surface image whose request-version bytes the host resolved
 * (`inline`) renders as `input_image` with a `data:` URL. A bare reference, a
 * file, and any attachment inside a function output are refused with a core
 * SiwcError; the DSH mapper (serialize.ts) rethrows them as the host's LlmError.
 * Out-of-vocabulary efforts are refused the same way. The core still performs
 * no I/O: it renders bytes it was handed and never resolves an attachment.
 *
 * No host imports and no `node:*`: hashing goes through the portable Hasher
 * (`sha256Hex`), whose dependency-free pure-TS SHA-256 default is byte-identical
 * to `node:crypto`. The Node host injects `node:crypto` via `setHasher`.
 *
 * @module siwc-core/core/wire/request
 */
import type { SiwcRequest } from '../ir.ts';
/** One Responses input item (message, function call, or function output). */
export type ResponsesInputItem = {
    type: 'message';
    role: 'user' | 'developer';
    content: ({
        type: 'input_text';
        text: string;
    } | {
        type: 'input_image';
        image_url: string;
    })[];
} | {
    type: 'message';
    role: 'assistant';
    content: {
        type: 'output_text';
        text: string;
    }[];
} | {
    type: 'function_call';
    call_id: string;
    name: string;
    arguments: string;
} | {
    type: 'function_call_output';
    call_id: string;
    output: string;
} | {
    type: 'reasoning';
    summary: {
        type: 'summary_text';
        text: string;
    }[];
    encrypted_content: string;
};
/** The wire body for `POST /v1/responses` under a plan token. */
export interface ResponsesRequest {
    model: string;
    instructions?: string;
    input: ResponsesInputItem[];
    tools?: {
        type: 'function';
        name: string;
        description: string;
        parameters: Record<string, unknown>;
    }[];
    tool_choice?: 'auto';
    reasoning?: {
        effort: string;
        summary?: 'auto';
    };
    include?: ['reasoning.encrypted_content'];
    prompt_cache_key?: string;
    service_tier?: 'priority';
    store: false;
    stream: true;
}
/** Preserve the selected Responses effort exactly; unsupported model/effort pairs fail upstream. */
export declare const EFFORT_MAP: Readonly<Record<string, string>>;
/** Stable identity for replay and caching; never contains a token or email. */
export declare function replayKey(clientId: string, subject: string, model: string): string;
/** The API caps prompt_cache_key; a longer session id is hashed, not cut. */
export declare function promptCacheKey(sessionId: string): string;
/**
 * Build one Responses wire body from the semantic IR. Forbidden fields are
 * absent by construction; unsupported content/effort throw a core SiwcError.
 * @param req - the portable semantic request.
 * @returns the wire body the plan-usage route accepts.
 */
export declare function buildResponsesRequest(req: SiwcRequest): ResponsesRequest;
