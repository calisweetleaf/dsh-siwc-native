/**
 * Portable cache-probe planner + recorder (Sheet WP#1; lane3 §6 12-cell matrix).
 *
 * Building this harness is ungated (design row 18: "operator-gated to *run* (live
 * authorization), not to build"). Running it live is D-05-gated: {@link authorizeProbe}
 * refuses unless the operator supplies the explicit go, and {@link runProbe}
 * enforces that gate before any request and the hard budget caps before each one.
 *
 * Portability: the only import is `node:crypto` (hashing). No host, no fetch, no
 * timers, no fs. The caller owns I/O and the clock through {@link ProbeDeps}, so
 * the whole planner/recorder is fixture-testable without a network. The probe
 * deliberately builds its OWN wire bodies (it measures alternatives to the
 * production serializer, so it must not reuse it).
 *
 * Capture rule (lane3 §6): record every response header and every unknown SSE
 * event, raw and REDACTED, per request. Never persist prompts, tokens, or account
 * identifiers. The byte-prefix proof (longest identical leading span + sha256)
 * shows a variant changed nothing but its intended field.
 *
 * @module dsh-chatgpt-siwc/probe
 */
/** Hard caps for one authorized probe run (ADDENDUM A1; D-05). */
export declare const PROBE_CAPS: {
    readonly maxRequests: 60;
    readonly maxInputTokens: 500000;
    readonly maxRequestsPerConversation: 6;
    readonly maxRpmPerKey: 15;
    /** Prompts stay in this band so a run cannot burn the plan window (lane3 §6). */
    readonly minPromptTokens: 4000;
    readonly maxPromptTokens: 20000;
};
/** The 12 matrix cells plus the two controls, faithful to lane3 §6. */
export declare const PROBE_MATRIX: readonly [{
    readonly id: "P1";
    readonly variable: "affinity header";
    readonly variants: readonly ["none", "session-id", "session_id", "header-ne-body"];
    readonly hold: "append-only 6-step tool loop, 20s spacing";
    readonly hypothesis: "H1; which key the server echoes";
}, {
    readonly id: "P2";
    readonly variable: "body key";
    readonly variants: readonly ["stable", "absent", "random"];
    readonly hold: "header fixed; append-only 6-step tool loop";
    readonly hypothesis: "header overrides the body key on SIWC";
}, {
    readonly id: "P3";
    readonly variable: "turn-state echo";
    readonly variants: readonly ["off", "echo", "carry"];
    readonly hold: "header on";
    readonly hypothesis: "zero-hit steps inside tool loops";
}, {
    readonly id: "P4";
    readonly variable: "spacing";
    readonly variants: readonly ["0.5s", "3s", "10s", "30s"];
    readonly hold: "header + turn-state; identical repeat then continuation";
    readonly hypothesis: "H3 write lag";
}, {
    readonly id: "P5";
    readonly variable: "system-prompt placement";
    readonly variants: readonly ["instructions", "developer", "both"];
    readonly hold: "header + turn-state; run on 6.1 and 6.2";
    readonly hypothesis: "H2 and the GPT-6.2 penalty";
}, {
    readonly id: "P6";
    readonly variable: "tools form";
    readonly variants: readonly ["flat", "namespaced", "additional_tools"];
    readonly hold: "best of P1-P5";
    readonly hypothesis: "SIWC docs prefer namespaces";
}, {
    readonly id: "P7";
    readonly variable: "effort change mid-loop";
    readonly variants: readonly ["constant", "change", "configuration_update"];
    readonly hold: "best";
    readonly hypothesis: "effort-change misses";
}, {
    readonly id: "P8";
    readonly variable: "reasoning replay";
    readonly variants: readonly ["all", "drop-one", "none"];
    readonly hold: "best";
    readonly hypothesis: "envelope-gap misses";
}, {
    readonly id: "P9";
    readonly variable: "request rate";
    readonly variants: readonly ["6rpm", "20rpm", "split-keys"];
    readonly hold: "best";
    readonly hypothesis: "15-rpm overflow";
}, {
    readonly id: "P10";
    readonly variable: "transport";
    readonly variants: readonly ["http", "ws"];
    readonly hold: "best";
    readonly hypothesis: "WS gain (devkit #9 found none)";
}, {
    readonly id: "P11";
    readonly variable: "minimum length";
    readonly variants: readonly ["800", "1100", "4000"];
    readonly hold: "best; varying final user text";
    readonly hypothesis: "boundary at end of initial developer block";
}, {
    readonly id: "P12";
    readonly variable: "soak";
    readonly variants: readonly ["run-1", "run-2"];
    readonly hold: "30-step real DSH session, best config";
    readonly hypothesis: "sustained rate vs the ceiling";
}, {
    readonly id: "C1";
    readonly variable: "exact-repeat control";
    readonly variants: readonly ["repeat"];
    readonly hold: "best";
    readonly hypothesis: "identical body repeat hit rate";
}, {
    readonly id: "C2";
    readonly variable: "append-only control";
    readonly variants: readonly ["append"];
    readonly hold: "best";
    readonly hypothesis: "append-only continuation hit rate";
}];
export type ProbeCellId = (typeof PROBE_MATRIX)[number]['id'];
/** One planned request: the wire shape a cell/variant sends, plus its pacing. */
export interface ProbeRequest {
    cell: ProbeCellId;
    variant: string;
    /** Conversation grouping key (`cell:variant`); the prefix proof pairs within it. */
    conversation: string;
    step: number;
    /** Wait before sending this request (sequential pacing). */
    spacingMs: number;
    headers: Record<string, string>;
    body: Record<string, unknown>;
}
/** A redacted per-request capture: measurement fields only, never prompts/tokens. */
export interface ProbeRecord {
    cell: ProbeCellId;
    variant: string;
    conversation: string;
    step: number;
    status: number;
    requestId?: string;
    responseId?: string;
    inputTokens: number;
    cachedTokens: number;
    cacheWriteTokens: number;
    /** Longest identical leading byte span vs the previous body in this conversation. */
    identicalLeadingBytes: number;
    bodyHash: string;
    /** Redacted response headers (auth/cookie/set-cookie stripped). */
    headers: Record<string, string>;
    /** Unknown SSE event names with redacted payloads (known measurement events folded into the fields above). */
    unknownEvents: {
        event: string;
        data: string;
    }[];
    /** Whether the route returned an x-codex-turn-state token (presence only, never the value). */
    turnStatePresent: boolean;
    /** Whether any x-codex-* rate-limit header family appeared. */
    rateHeadersPresent: boolean;
}
export interface ProbeMetric {
    sumInput: number;
    sumCached: number;
    /** Sigma-cached / Sigma-input across the run (the headline aggregate). */
    ratio: number;
    perConversation: {
        conversation: string;
        cachedOverPreviouslySent: number;
        sumInput: number;
        sumCached: number;
    }[];
}
export interface ProbeReport {
    authorized: boolean;
    requests: ProbeRecord[];
    metric: ProbeMetric;
    /** Cells whose variant beat control on paired blocks (decision rule, lane3 §6). */
    winners: {
        cell: ProbeCellId;
        variant: string;
    }[];
}
/** Injected I/O + clock. The runner never imports fetch/timers/fs itself. */
export interface ProbeDeps {
    /** Sends one request; returns status, headers, and parsed SSE events. */
    send: (request: ProbeRequest) => Promise<{
        status: number;
        headers: Record<string, string>;
        events: {
            event: string;
            data: string;
        }[];
    }>;
    sleep: (ms: number) => Promise<void>;
    /** The D-05 authorization token (the operator's explicit go). */
    authorization: ProbeAuthorization;
    /** Estimated input tokens per request, for the pre-send budget guard. */
    estimateInputTokens?: (request: ProbeRequest) => number;
}
export interface ProbeAuthorization {
    /** True only when the operator is present and has given the explicit go (D-05). */
    operatorPresent: boolean;
    /** The operator's explicit confirmation string; must equal PROBE_GO_PHRASE. */
    goPhrase: string;
    /** Caps the operator acknowledged (defaults to PROBE_CAPS). */
    caps?: Partial<typeof PROBE_CAPS>;
}
/** The exact phrase the operator must supply; a stray flag cannot authorize a run. */
export declare const PROBE_GO_PHRASE = "I-am-the-operator-and-I-authorize-this-live-SIWC-probe";
/**
 * The D-05 gate. Pure: returns whether a live run is authorized and why not.
 * Building/planning/redacting never call this; only {@link runProbe} does, before
 * any request. A missing or wrong phrase, or the operator not present, refuses.
 */
export declare function authorizeProbe(auth: ProbeAuthorization | undefined): {
    authorized: boolean;
    reason: string;
};
/**
 * The hard budget guard. Pure: refuses a plan that exceeds any cap BEFORE any
 * request is sent. Returns the first violation, or ok. The runner also re-checks
 * the running input-token total before each send (a live estimate can drift).
 */
export declare function enforceBudget(plan: readonly ProbeRequest[], caps?: typeof PROBE_CAPS): {
    ok: boolean;
    reason?: string;
};
/** sha256 of a raw body, hex (the prefix-proof identity). */
export declare function hashBody(body: string): string;
/** Longest identical leading byte span between two raw bodies (the prefix proof). */
export declare function identicalLeadingBytes(previous: string, next: string): number;
/**
 * Redact response headers for persistence: strip credential/cookie headers
 * entirely; keep measurement families; redact any value that looks like a token.
 * Unknown headers are kept by name with a redacted value (presence is data).
 */
export declare function redactHeaders(headers: Record<string, string>): Record<string, string>;
/** Whether a string carries credential-shaped material (never persist it raw). */
export declare function looksSecret(value: string): boolean;
/**
 * Fold a captured SSE stream into a redacted record. Known measurement events
 * (response.completed / response.incomplete usage) become numeric fields; every
 * OTHER event is kept by name with a redacted payload (unknown events are data).
 * Prompts, tokens, and account identifiers are never persisted.
 */
export declare function redactCapture(request: ProbeRequest, captured: {
    status: number;
    headers: Record<string, string>;
    events: {
        event: string;
        data: string;
    }[];
}, previousBody: string | undefined): ProbeRecord;
/**
 * The cache metric (lane3 §6): Sigma-cached / Sigma-input across the run, plus
 * per-conversation cached / (tokens previously sent in that conversation). The
 * cold first request of each conversation is separated from continuations.
 */
export declare function aggregateMetric(records: readonly ProbeRecord[]): ProbeMetric;
/**
 * The decision rule (lane3 §6): a variant "wins" only when its continuations'
 * cached-over-previously-sent beats the control on paired blocks. This is a
 * mechanical comparison, never a claimed percentage outside P12.
 */
export declare function pickWinners(records: readonly ProbeRecord[]): {
    cell: ProbeCellId;
    variant: string;
}[];
/** Options for planning one cell's conversation. */
export interface ProbePlanOptions {
    model: string;
    /** The stable cache key mirrored into the affinity header. */
    sessionId: string;
    /** Conversation length (default 3; the tool-loop cells use 6, soak uses 30). */
    steps?: number;
    /** Base spacing between requests (default 20s, the lane3 control). */
    spacingMs?: number;
}
/**
 * Plan one cell/variant into an ordered, append-only conversation of wire
 * variants. Pure: builds the bodies and headers, never sends. The transforms
 * encode exactly the dimension the cell tests; everything else is held constant.
 */
export declare function planCell(cell: ProbeCellId, variant: string, options: ProbePlanOptions): ProbeRequest[];
/**
 * Run an authorized probe plan with injected I/O. Enforces the D-05 gate before
 * any request and the budget caps before each send. Sequential; captures and
 * redacts every response; computes the prefix proof and metric. NEVER sends
 * without authorization. The live wiring (real fetch + store) lives in the CLI
 * script, which only reaches this function after {@link authorizeProbe} passes.
 */
export declare function runProbe(deps: ProbeDeps, plan: readonly ProbeRequest[]): Promise<ProbeReport>;
