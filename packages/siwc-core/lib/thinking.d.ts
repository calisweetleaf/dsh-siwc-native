/**
 * Thinking smoother (D-02, decided: ChatGPT-shape display) — a portable
 * presentation-layer engine over a reasoning stream. It changes what a
 * display shows while reasoning streams, never the stream itself: no
 * request field, no adapter yield, no reasoning character is touched
 * (design N-10). The consumer owns the clock: push() timestamped events as
 * they arrive, then call view(now) once per animation frame (~60fps). Each
 * view releases buffered text at a steady cadence and never lags more than
 * maxLagMs behind the arrivals; reasoning-end / answer / stream-end flush
 * immediately.
 *
 * States are honest: `waiting` before the first reasoning byte, `thinking`
 * while bytes flow, `stalled` when silence exceeds stallAfterMs (the
 * adapter's stream idle bound by default), `thought` once reasoning ends
 * ("Thought for Ns" — elapsedMs is then the measured thinking time). The
 * first answer byte collapses the surface; the full released text stays
 * retrievable. Complete `**Heading**` lines become step titles; a trailing
 * potential-heading line is held back briefly (inside the lag budget) so a
 * title never flickers into existence as body text first.
 *
 * No host imports, no node:*, no timers: the same engine serves a web rAF
 * loop, a TUI tick, or a deterministic test. Arrival timestamps must be
 * non-decreasing (the order bytes arrived is the order they are shown).
 *
 * @module dsh-chatgpt-siwc/thinking
 */
/** A timestamped display event; `at` is the arrival time in milliseconds. */
export type ThinkingEvent = {
    type: 'reasoning-delta';
    text: string;
    at: number;
} | {
    type: 'reasoning-end';
    at: number;
} | {
    type: 'answer-delta';
    at: number;
} | {
    type: 'stream-end';
    at: number;
};
/** One reasoning step: a `**Heading**` title when the stream named one. */
export interface ThinkingStep {
    title?: string;
    text: string;
}
/** waiting → thinking ⇄ stalled → thought; a later span reopens thinking. */
export type ThinkingState = 'waiting' | 'thinking' | 'stalled' | 'thought';
/** The display surface at one frame. `text` is every released character. */
export interface ThinkingView {
    state: ThinkingState;
    /** Live thinking elapsed (thinking/stalled) or total measured thinking time (thought). */
    elapsedMs: number;
    /** True once the answer began; the full text remains retrievable. */
    collapsed: boolean;
    steps: readonly ThinkingStep[];
    text: string;
    /** Characters received but not yet released; bounded by maxLagMs. */
    pendingChars: number;
}
export interface ThinkingSmootherOptions {
    /** Hard cap on how far the display may lag behind arrivals. Default 300 ms. */
    maxLagMs?: number;
    /** Silence after which the state says stalled. Default 300000 (the adapter's stream idle bound). */
    stallAfterMs?: number;
}
export declare class ThinkingSmoother {
    private readonly maxLagMs;
    private readonly stallAfterMs;
    private readonly segments;
    private released;
    private receivedChars;
    private releasedChars;
    /** Absolute received-char index everything up to which must flush at once. */
    private flushThrough;
    private lastViewAt;
    private spanActive;
    private spanStartAt;
    private lastByteAt;
    private accumulatedMs;
    private collapsed;
    constructor(options?: ThinkingSmootherOptions);
    /** Record one arrival. Never blocks; release happens only in view(). */
    push(event: ThinkingEvent): void;
    /** The frame tick: release paced text and return the current display surface. */
    view(now: number): ThinkingView;
    private endSpan;
    private peek;
    private release;
    /** Steps from the released text; only complete lines can name a title. */
    private buildSteps;
}
