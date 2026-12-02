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
import { SiwcError } from '../../errors.ts';
import type { SiwcEvent } from './events.ts';
/** The wire event names the translator handles (lane8 §2.3). */
export declare const KNOWN_RESPONSES_EVENTS: readonly ["response.output_text.delta", "response.refusal.delta", "response.reasoning_summary_text.delta", "response.reasoning_text.delta", "response.output_item.added", "response.function_call_arguments.delta", "response.output_item.done", "response.completed", "response.incomplete", "response.cancelled", "response.failed", "error"];
/** Ignored-but-known wire events; populated from the first live recording (D-05), not guessed. */
export declare const IGNORED_RESPONSES_EVENTS: readonly string[];
export declare class ResponsesTranslator {
    private readonly blocks;
    private nextIndex;
    private sawToolCall;
    private finished;
    private terminal?;
    private readonly replayKey;
    constructor(options: {
        replayKey: string;
    });
    /** The terminal failure the host must throw, after emitting the pre-error events. */
    get terminalError(): SiwcError | undefined;
    /** True once a successful terminal (finish) was emitted. */
    get done(): boolean;
    private stateFor;
    /** Replay record for the finish event: only when a reasoning item is replayable. */
    private replayRecord;
    private finalizeBlock;
    /** Finalize the terminal output array, then every open block, in first-seen order. */
    private finalizeAll;
    /** Feed one framed SSE event; returns the SiwcEvents it produces (possibly none). */
    feed(eventName: string, data: string): SiwcEvent[];
    /** Close the stream: a missing terminal event is a PROVIDER_ERROR the host throws. */
    end(): SiwcEvent[];
}
