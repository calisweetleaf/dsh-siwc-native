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
import { RESPONSES_EFFORTS } from "../../constants.js";
import { SiwcError } from "../../errors.js";
import { sha256Hex } from "../../hasher.js";
/** Preserve the selected Responses effort exactly; unsupported model/effort pairs fail upstream. */
export const EFFORT_MAP = Object.freeze(Object.fromEntries(RESPONSES_EFFORTS.map(effort => [effort, effort])));
/** Stable identity for replay and caching; never contains a token or email. */
export function replayKey(clientId, subject, model) {
    return sha256Hex(JSON.stringify([clientId, subject, model])).slice(0, 32);
}
/** The API caps prompt_cache_key; a longer session id is hashed, not cut. */
export function promptCacheKey(sessionId) {
    return sessionId.length <= 64 ? sessionId : sha256Hex(sessionId);
}
function flattenText(parts) {
    return parts.filter(part => part.kind === 'text').map(part => part.text).join('');
}
/**
 * Refuse content this route cannot carry. A function output is a string on the
 * public Responses route, so an attachment inside a tool result — or on a
 * `tool` item — is refused even when its bytes were resolved; the DSH mapper
 * projects those occurrences to the host's own handle text before the IR is
 * built. A surface image is sendable only with its request-version payload.
 */
function assertNoUnsupportedContent(parts, where, textOnly = false) {
    for (const part of parts) {
        if (part.kind === 'image' && !textOnly && part.inline !== undefined) {
            if (part.inline.base64.length === 0 || part.inline.mediaType.length === 0) {
                throw new SiwcError(`ChatGPT plan route cannot send an empty image payload (${where}); the request was not sent.`, 'UNSUPPORTED_CONTENT');
            }
            continue;
        }
        if (part.kind === 'image' || part.kind === 'file') {
            throw new SiwcError(`ChatGPT plan route does not accept ${part.kind} input (${where}); the request was not sent.`, 'UNSUPPORTED_CONTENT');
        }
        if (part.kind === 'tool-result')
            assertNoUnsupportedContent(part.parts, where, true);
    }
}
/**
 * Build one Responses wire body from the semantic IR. Forbidden fields are
 * absent by construction; unsupported content/effort throw a core SiwcError.
 * @param req - the portable semantic request.
 * @returns the wire body the plan-usage route accepts.
 */
export function buildResponsesRequest(req) {
    const input = [];
    for (const item of req.items) {
        assertNoUnsupportedContent(item.parts, `message ${item.id}`, item.role === 'tool');
        if (item.role === 'tool') {
            input.push({ type: 'function_call_output', call_id: item.callId, output: flattenText(item.parts) });
            continue;
        }
        if (item.role === 'system' || item.role === 'developer') {
            // A system input item is refused on this route; both render as developer.
            const text = flattenText(item.parts);
            if (text.length > 0)
                input.push({ type: 'message', role: 'developer', content: [{ type: 'input_text', text }] });
            continue;
        }
        if (item.role === 'assistant') {
            let text = '';
            const flushText = () => {
                if (!text)
                    return;
                input.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
                text = '';
            };
            for (const [position, part] of item.parts.entries()) {
                const native = item.replay?.blocks[position];
                if (part.kind === 'reasoning' && native && typeof native.encrypted_content === 'string') {
                    flushText();
                    input.push({ type: 'reasoning', summary: native.summary ?? [], encrypted_content: native.encrypted_content });
                }
                else if (part.kind === 'tool-call') {
                    flushText();
                    input.push({ type: 'function_call', call_id: part.callId, name: part.name, arguments: part.arguments });
                }
                else if (part.kind === 'text') {
                    text += part.text;
                }
            }
            flushText();
            continue;
        }
        // User text and function outputs retain their original order. A tool
        // result's output can legitimately be an empty string.
        let text = '';
        let emitted = false;
        const flushText = () => {
            if (!text)
                return;
            input.push({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
            text = '';
            emitted = true;
        };
        for (const part of item.parts) {
            if (part.kind === 'tool-result') {
                flushText();
                input.push({ type: 'function_call_output', call_id: part.callId, output: flattenText(part.parts) });
                emitted = true;
            }
            else if (part.kind === 'image' && part.inline !== undefined) {
                // The guard above proved `inline` is present and non-empty. An image is
                // its own wire item so it keeps its exact position among the text.
                const inline = part.inline;
                flushText();
                input.push({
                    type: 'message',
                    role: 'user',
                    content: [{ type: 'input_image', image_url: `data:${inline.mediaType};base64,${inline.base64}` }],
                });
                emitted = true;
            }
            else if (part.kind === 'text') {
                text += part.text;
            }
        }
        flushText();
        if (!emitted)
            input.push({ type: 'message', role: 'user', content: [{ type: 'input_text', text: '' }] });
    }
    const effortRaw = req.effort;
    const effort = effortRaw === undefined || !Object.hasOwn(EFFORT_MAP, effortRaw)
        ? undefined
        : EFFORT_MAP[effortRaw];
    if (effortRaw !== undefined && effort === undefined) {
        throw new SiwcError(`unsupported reasoning effort "${effortRaw}"`, 'UNSUPPORTED_REASONING_EFFORT');
    }
    return {
        model: req.model,
        ...(req.system !== undefined && req.system.length > 0 ? { instructions: req.system } : {}),
        input,
        ...(req.tools !== undefined && req.tools.length > 0
            ? {
                tools: req.tools.map(tool => ({
                    type: 'function',
                    name: tool.name,
                    description: tool.description,
                    parameters: tool.parameters,
                })),
                tool_choice: 'auto',
            }
            : {}),
        ...(effort !== undefined ? { reasoning: effort === 'none' || req.reasoningSummary === false ? { effort } : { effort, summary: 'auto' } } : {}),
        ...(effort !== undefined && effort !== 'none' ? { include: ['reasoning.encrypted_content'] } : {}),
        ...(req.sessionId !== undefined && req.sessionId.length > 0 ? { prompt_cache_key: promptCacheKey(req.sessionId) } : {}),
        ...(req.serviceTier === 'priority' ? { service_tier: 'priority' } : {}),
        store: false,
        stream: true,
    };
}
//# sourceMappingURL=request.js.map