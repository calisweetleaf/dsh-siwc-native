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
const HEADING_LINE = /^\*\*(.+?)\*\*\s*$/u;
export class ThinkingSmoother {
    maxLagMs;
    stallAfterMs;
    segments = [];
    released = '';
    receivedChars = 0;
    releasedChars = 0;
    /** Absolute received-char index everything up to which must flush at once. */
    flushThrough = 0;
    lastViewAt;
    spanActive = false;
    spanStartAt = 0;
    lastByteAt = 0;
    accumulatedMs = 0;
    collapsed = false;
    constructor(options = {}) {
        this.maxLagMs = options.maxLagMs !== undefined && options.maxLagMs > 0 ? options.maxLagMs : 300;
        this.stallAfterMs = options.stallAfterMs !== undefined && options.stallAfterMs > 0 ? options.stallAfterMs : 300_000;
    }
    /** Record one arrival. Never blocks; release happens only in view(). */
    push(event) {
        this.lastViewAt ??= event.at;
        if (event.type === 'reasoning-delta') {
            if (event.text.length === 0)
                return;
            if (!this.spanActive) {
                this.spanActive = true;
                this.spanStartAt = event.at;
                this.collapsed = false;
            }
            this.lastByteAt = event.at;
            this.segments.push({ text: event.text, at: event.at, offset: 0 });
            this.receivedChars += event.text.length;
            return;
        }
        if (event.type === 'answer-delta')
            this.collapsed = true;
        this.endSpan(event.at);
    }
    /** The frame tick: release paced text and return the current display surface. */
    view(now) {
        const dt = this.lastViewAt === undefined ? 0 : Math.max(0, now - this.lastViewAt);
        this.lastViewAt = Math.max(this.lastViewAt ?? now, now);
        const pending = this.receivedChars - this.releasedChars;
        // The lag cap: every byte older than maxLagMs must be on screen now.
        const cutoff = now - this.maxLagMs;
        let forced = 0;
        for (const segment of this.segments) {
            if (segment.at > cutoff)
                break;
            forced += segment.text.length - segment.offset;
        }
        const flushCount = Math.max(0, this.flushThrough - this.releasedChars);
        // Steady cadence: drain the pending buffer over ~maxLagMs, one share per frame.
        const cadence = Math.ceil(pending * Math.min(dt, this.maxLagMs) / this.maxLagMs);
        let count = Math.min(pending, Math.max(forced, flushCount, cadence));
        // Hold a trailing potential-heading line so a title never appears as body
        // text first; the lag cap and an explicit flush override the hold.
        if (count > 0) {
            const received = this.released + this.peek(pending);
            const lineStart = received.lastIndexOf('\n') + 1;
            if (received.slice(lineStart).startsWith('**')) {
                count = Math.min(count, Math.max(forced, flushCount, lineStart - this.releasedChars));
            }
        }
        if (count > 0)
            this.release(count);
        let state;
        let elapsedMs = 0;
        if (this.receivedChars === 0) {
            state = 'waiting';
        }
        else if (this.spanActive) {
            state = now - this.lastByteAt > this.stallAfterMs ? 'stalled' : 'thinking';
            elapsedMs = this.accumulatedMs + Math.max(0, now - this.spanStartAt);
        }
        else {
            state = 'thought';
            elapsedMs = this.accumulatedMs;
        }
        return {
            state,
            elapsedMs,
            collapsed: this.collapsed,
            steps: this.buildSteps(),
            text: this.released,
            pendingChars: this.receivedChars - this.releasedChars,
        };
    }
    endSpan(at) {
        if (this.spanActive) {
            this.accumulatedMs += Math.max(0, at - this.spanStartAt);
            this.spanActive = false;
        }
        this.flushThrough = this.receivedChars;
    }
    peek(count) {
        let out = '';
        let remaining = count;
        for (const segment of this.segments) {
            if (remaining <= 0)
                break;
            const take = Math.min(segment.text.length - segment.offset, remaining);
            out += segment.text.slice(segment.offset, segment.offset + take);
            remaining -= take;
        }
        return out;
    }
    release(count) {
        const taken = this.peek(count);
        let remaining = count;
        while (remaining > 0 && this.segments.length > 0) {
            const segment = this.segments[0];
            const take = Math.min(segment.text.length - segment.offset, remaining);
            segment.offset += take;
            remaining -= take;
            if (segment.offset >= segment.text.length)
                this.segments.shift();
        }
        this.released += taken;
        this.releasedChars += count;
    }
    /** Steps from the released text; only complete lines can name a title. */
    buildSteps() {
        const steps = [];
        let current = { text: '' };
        const lines = this.released.split('\n');
        for (let position = 0; position < lines.length; position++) {
            const line = lines[position] ?? '';
            const complete = position < lines.length - 1;
            const heading = complete ? HEADING_LINE.exec(line) : null;
            if (heading) {
                if (current.title !== undefined || current.text.length > 0)
                    steps.push(current);
                current = { title: heading[1] ?? '', text: '' };
            }
            else {
                current.text += complete ? line + '\n' : line;
            }
        }
        if (current.title !== undefined || current.text.length > 0)
            steps.push(current);
        return steps;
    }
}
//# sourceMappingURL=thinking.js.map