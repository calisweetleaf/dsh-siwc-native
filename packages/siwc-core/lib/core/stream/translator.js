/**
 * The Responses SSE translator (lane8 §2.3, M5): the adapter's former `switch`
 * lifted into a pure, synchronous state machine. Input is one framed event
 * `(eventName, dataString)`; output is `SiwcEvent[]`. No fetch, no auth, no
 * host imports, no `node:*`.
 *
 * Terminal failures are surfaced as `terminalError` (a core `SiwcError`) rather
 * than thrown from `feed`, so the host can first emit the events produced before
 * the failure and then throw — preserving the pre-extraction chunk order exactly
 * (e.g. an incomplete terminal still emits its usage event before failing).
 *
 * @module dsh-chatgpt-siwc/core/stream/translator
 */
import { SiwcError } from "../../errors.js";
/** The wire event names the translator handles (lane8 §2.3). */
export const KNOWN_RESPONSES_EVENTS = [
    'response.output_text.delta', 'response.refusal.delta',
    'response.reasoning_summary_text.delta', 'response.reasoning_text.delta',
    'response.output_item.added', 'response.function_call_arguments.delta', 'response.output_item.done',
    'response.completed', 'response.incomplete', 'response.cancelled', 'response.failed', 'error',
];
/** Ignored-but-known wire events; populated from the first live recording (D-05), not guessed. */
export const IGNORED_RESPONSES_EVENTS = [];
/** Raw wire usage → the core instrument (cached included; the host subtracts). */
function rawUsage(u) {
    const reasoning = u.output_tokens_details?.reasoning_tokens;
    return {
        inputTokens: u.input_tokens ?? 0,
        cachedInputTokens: u.input_tokens_details?.cached_tokens ?? 0,
        outputTokens: u.output_tokens ?? 0,
        ...(reasoning !== undefined ? { reasoningTokens: reasoning } : {}),
        ...(u.total_tokens !== undefined ? { totalTokens: u.total_tokens } : {}),
    };
}
export class ResponsesTranslator {
    blocks = new Map();
    nextIndex = 0;
    sawToolCall = false;
    finished = false;
    terminal;
    replayKey;
    constructor(options) {
        this.replayKey = options.replayKey;
    }
    /** The terminal failure the host must throw, after emitting the pre-error events. */
    get terminalError() {
        return this.terminal;
    }
    /** True once a successful terminal (finish) was emitted. */
    get done() {
        return this.finished;
    }
    stateFor(outputIndex, kind) {
        let st = this.blocks.get(outputIndex);
        if (!st) {
            st = { index: this.nextIndex++, kind, started: false, ended: false, text: '', args: '' };
            this.blocks.set(outputIndex, st);
        }
        return st;
    }
    /** Replay record for the finish event: only when a reasoning item is replayable. */
    replayRecord() {
        const ordered = [...this.blocks.values()].sort((a, b) => a.index - b.index);
        if (!ordered.some(st => st.encrypted !== undefined))
            return undefined;
        const blocks = ordered.map(st => st.kind === 'reasoning' && st.encrypted !== undefined
            ? { encrypted_content: st.encrypted, summary: st.summary ?? [] }
            : null);
        return { v: 1, key: this.replayKey, blocks };
    }
    finalizeBlock(st, item) {
        if (st.ended)
            return [];
        if (item?.type === 'message') {
            const fullText = (item.content ?? [])
                .filter(part => part.type === 'output_text' || part.type === 'refusal')
                .map(part => part.type === 'refusal' ? part.refusal ?? '' : part.text ?? '')
                .join('');
            if (!st.text || (fullText.startsWith(st.text) && fullText.length > st.text.length))
                st.text = fullText;
        }
        if (item?.type === 'reasoning') {
            if (typeof item.encrypted_content === 'string' && item.encrypted_content.length > 0)
                st.encrypted = item.encrypted_content;
            st.summary = (item.summary ?? []).map(part => ({ type: 'summary_text', text: part.text ?? '' }));
            const fullText = (item.summary ?? []).map(part => part.text ?? '').join('');
            if (!st.text || (fullText.startsWith(st.text) && fullText.length > st.text.length))
                st.text = fullText;
        }
        if (item?.type === 'function_call') {
            st.callId = item.call_id ?? st.callId;
            st.name = item.name ?? st.name;
            const fullArgs = item.arguments ?? '';
            if (!st.args || (fullArgs.startsWith(st.args) && fullArgs.length > st.args.length))
                st.args = fullArgs;
            this.sawToolCall = true;
        }
        if (st.kind === 'tool-call' && (!st.callId || !st.name)) {
            this.terminal = new SiwcError('the provider returned a function call without its call_id or name', 'MALFORMED_TOOL_CALL');
            return [];
        }
        const events = [];
        if (!st.started)
            events.push({ type: 'block.start', index: st.index, kind: st.kind });
        st.started = true;
        st.ended = true;
        const block = st.kind === 'text'
            ? { kind: 'text', text: st.text }
            : st.kind === 'reasoning'
                ? { kind: 'reasoning', text: st.text }
                : { kind: 'tool-call', callId: st.callId ?? '', name: st.name ?? '', arguments: st.args };
        events.push({ type: 'block.end', index: st.index, block });
        return events;
    }
    /** Finalize the terminal output array, then every open block, in first-seen order. */
    finalizeAll(output) {
        const events = [];
        for (const [outputIndex, item] of (output ?? []).entries()) {
            const kind = item.type === 'message' ? 'text' : item.type === 'reasoning' ? 'reasoning' : item.type === 'function_call' ? 'tool-call' : undefined;
            if (!kind)
                continue;
            const st = this.blocks.get(outputIndex) ?? this.stateFor(outputIndex, kind);
            events.push(...this.finalizeBlock(st, item));
            if (this.terminal !== undefined)
                return events;
        }
        for (const st of this.blocks.values()) {
            events.push(...this.finalizeBlock(st));
            if (this.terminal !== undefined)
                return events;
        }
        return events;
    }
    /** Feed one framed SSE event; returns the SiwcEvents it produces (possibly none). */
    feed(eventName, data) {
        if (this.finished || this.terminal !== undefined)
            return [];
        let payload;
        try {
            payload = JSON.parse(data);
        }
        catch {
            return [{ type: 'diagnostic', code: 'unparseable-frame' }];
        }
        if (payload === null || typeof payload !== 'object' || Array.isArray(payload))
            return [];
        const event = !eventName || eventName === 'message' ? payload.type || '' : eventName;
        switch (event) {
            case 'response.output_text.delta': {
                const st = this.stateFor(payload.output_index ?? 0, 'text');
                const events = [];
                if (!st.started) {
                    st.started = true;
                    events.push({ type: 'block.start', index: st.index, kind: 'text' });
                }
                const delta = payload.delta ?? '';
                st.text += delta;
                if (delta)
                    events.push({ type: 'text.delta', index: st.index, text: delta });
                return events;
            }
            case 'response.refusal.delta': {
                const st = this.stateFor(payload.output_index ?? 0, 'text');
                const events = [];
                if (!st.started) {
                    st.started = true;
                    events.push({ type: 'block.start', index: st.index, kind: 'text' });
                }
                const delta = payload.delta ?? '';
                st.text += delta;
                if (delta)
                    events.push({ type: 'text.delta', index: st.index, text: delta, refusal: true });
                return events;
            }
            case 'response.reasoning_summary_text.delta':
            case 'response.reasoning_text.delta': {
                const st = this.stateFor(payload.output_index ?? 0, 'reasoning');
                const events = [];
                if (!st.started) {
                    st.started = true;
                    events.push({ type: 'block.start', index: st.index, kind: 'reasoning' });
                }
                const delta = payload.delta ?? '';
                st.text += delta;
                if (delta)
                    events.push({ type: 'reasoning.delta', index: st.index, text: delta, source: event === 'response.reasoning_summary_text.delta' ? 'summary' : 'raw' });
                return events;
            }
            case 'response.output_item.added': {
                const item = payload.item;
                if (item?.type === 'function_call') {
                    const st = this.stateFor(payload.output_index ?? 0, 'tool-call');
                    st.callId = item.call_id;
                    st.name = item.name;
                    this.sawToolCall = true;
                }
                else if (item?.type === 'message') {
                    // Open the block at the item so a done-without-deltas item still backfills.
                    this.stateFor(payload.output_index ?? 0, 'text');
                }
                else if (item?.type === 'reasoning') {
                    this.stateFor(payload.output_index ?? 0, 'reasoning');
                }
                else if (item !== undefined) {
                    return [{ type: 'diagnostic', code: 'unknown-item-type', ...(item.type !== undefined ? { wireType: item.type } : {}) }];
                }
                return [];
            }
            case 'response.function_call_arguments.delta': {
                const st = this.stateFor(payload.output_index ?? 0, 'tool-call');
                this.sawToolCall = true;
                const events = [];
                if (!st.started) {
                    st.started = true;
                    events.push({ type: 'block.start', index: st.index, kind: 'tool-call' });
                }
                const delta = payload.delta ?? '';
                st.args += delta;
                events.push({ type: 'tool-call.delta', index: st.index, callId: st.callId ?? '', ...(st.name !== undefined ? { name: st.name } : {}), argumentsDelta: delta });
                return events;
            }
            case 'response.output_item.done': {
                const item = payload.item;
                let st = this.blocks.get(payload.output_index ?? 0);
                if (st === undefined) {
                    // An item the deltas never opened: backfill from the item's own type.
                    if (item?.type === 'reasoning')
                        st = this.stateFor(payload.output_index ?? 0, 'reasoning');
                    else if (item?.type === 'function_call')
                        st = this.stateFor(payload.output_index ?? 0, 'tool-call');
                    else if (item?.type === 'message')
                        st = this.stateFor(payload.output_index ?? 0, 'text');
                    else
                        return item !== undefined ? [{ type: 'diagnostic', code: 'unknown-item-type', ...(item.type !== undefined ? { wireType: item.type } : {}) }] : [];
                }
                return this.finalizeBlock(st, item);
            }
            case 'response.completed': {
                const events = this.finalizeAll(payload.response?.output);
                if (this.terminal !== undefined)
                    return events;
                const completedOutput = payload.response?.output;
                if (Array.isArray(completedOutput) && completedOutput.length === 0 && this.blocks.size === 0) {
                    // A degenerate completion: explicit empty output and no streamed blocks.
                    this.terminal = new SiwcError('the provider completed with no content blocks', 'EMPTY_RESPONSE');
                    return events;
                }
                if (payload.response?.usage)
                    events.push({ type: 'usage', usage: rawUsage(payload.response.usage) });
                this.finished = true;
                const replay = this.replayRecord();
                events.push({ type: 'finish', reason: this.sawToolCall ? 'tool-calls' : 'stop', ...(replay !== undefined ? { replay } : {}) });
                return events;
            }
            case 'response.incomplete': {
                const events = this.finalizeAll(payload.response?.output);
                if (this.terminal !== undefined)
                    return events;
                if (payload.response?.usage)
                    events.push({ type: 'usage', usage: rawUsage(payload.response.usage) });
                if (payload.response?.incomplete_details?.reason === 'max_output_tokens') {
                    this.finished = true;
                    const replay = this.replayRecord();
                    events.push({ type: 'finish', reason: 'max-tokens', ...(replay !== undefined ? { replay } : {}) });
                    return events;
                }
                this.terminal = new SiwcError(`the response was incomplete (${payload.response?.incomplete_details?.reason ?? 'unknown reason'})`, 'INCOMPLETE');
                return events;
            }
            case 'response.cancelled': {
                this.terminal = new SiwcError('the provider cancelled the response', 'RESPONSE_CANCELLED');
                return [];
            }
            case 'response.failed': {
                const err = payload.response?.error;
                this.terminal = new SiwcError(err?.message ?? '', err?.code ?? '');
                return [];
            }
            case 'error': {
                this.terminal = new SiwcError(payload.message ?? '', payload.code ?? '');
                return [];
            }
            default:
                if (IGNORED_RESPONSES_EVENTS.includes(event))
                    return [];
                return [{ type: 'diagnostic', code: 'unknown-event-type', ...(event ? { wireType: event } : {}) }];
        }
    }
    /** Close the stream: a missing terminal event is a PROVIDER_ERROR the host throws. */
    end() {
        if (this.finished || this.terminal !== undefined)
            return [];
        this.terminal = new SiwcError('the Responses stream ended without a terminal event', 'PROVIDER_ERROR');
        return [];
    }
}
//# sourceMappingURL=translator.js.map