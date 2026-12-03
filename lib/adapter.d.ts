/**
 * The harness-facing adapter: an `LlmAdapter` that serves model calls
 * from the public Responses API (`POST /v1/responses`) with the signed-in
 * account's SIWC plan token.
 *
 * The adapter never signs anyone in — interactive login belongs to the
 * CLI and the settings surface. It only uses stored credentials:
 * the core engine client's auth gate refreshes a near-expiry token
 * non-interactively, and a missing/revoked credential fails as an `AUTH`
 * LlmError naming the fix. Plan usage is checked from the account's granted
 * scopes before any request is sent; identity alone never enables a call.
 *
 * M6: the auth gate, catalog cache/bootstrap, resolveModel data, admission
 * classification and request-header construction live in the host-free core
 * engine client (`core/engine/client.ts`); this adapter is the host shell that
 * wires the real store/oauth/dsh-llm mechanisms into it by reference, builds the
 * wire body, and maps core data/events/errors onto the harness vocabulary.
 *
 * Stream translation: Responses SSE events are lifted into the portable
 * core translator (`core/stream/translator.ts`), which emits `SiwcEvent`s;
 * this adapter maps them to harness StreamChunks — text and reasoning
 * deltas open text/reasoning blocks, function-call argument deltas open
 * tool-call blocks, `response.completed` yields usage (input tokens
 * reported uncached, per the TokenUsage contract) and the finish chunk.
 * Provider failures — including the `subscription_sharing_*` family,
 * before or mid-stream — surface as LlmErrors carrying the plain-language
 * explanation from errors.ts.
 *
 * @module dsh-chatgpt-siwc/adapter
 */
import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import type { GenerateOptions, LlmModelInfo, LlmProviderInfo, LlmResolvedModelInfo, ModelModality, ResolvedRetryPolicy, RetryPolicyConfig, StreamChunk } from '@deepseek-ai/dsh-llm';
import type { SiwcImageReader, SiwcImageRef } from './images.ts';
import type { PrefixCacheRecord } from './prefix-fingerprint.ts';
import type { AccountsStore, CatalogModel, UsageWindowSnapshot } from './store.ts';
/** One user-declared metadata correction for a model id (design §2.4). */
export interface ModelOverride {
    /** Context window declared when the catalog does not disclose one. */
    contextWindow?: number;
    /** Efforts offered when the catalog does not disclose any. */
    efforts?: string[];
}
export interface SiwcAdapterOptions {
    /** Account store holding SIWC registrations; a provider keeps it live with config. */
    store: AccountsStore | (() => AccountsStore);
    /** Public API base; a provider keeps it live. Defaults to the documented production base. */
    apiBaseUrl?: string | (() => string | undefined);
    /** Reasoning effort materialized when a call names none; a provider keeps it live. */
    reasoningEffort?: string | (() => string | undefined);
    /** Per-model metadata corrections; fills catalog silences, never contradicts a disclosed fact. */
    modelOverrides?: Record<string, ModelOverride> | (() => Record<string, ModelOverride> | undefined);
    /** Service tier preference (`'default'` omits `service_tier`; `'priority'` gates on model support). */
    serviceTier?: 'default' | 'priority' | (() => 'default' | 'priority' | undefined);
    /** Global context budget cap in tokens (clamped to catalog `contextWindow`). */
    contextBudget?: number | (() => number | undefined);
    /** Whether read-time model listing includes `visibility: 'hide'` entries. */
    includeHiddenModels?: boolean | (() => boolean | undefined);
    /** Maximum silence between stream bytes. Defaults to two minutes. */
    streamIdleTimeoutMs?: number | (() => number | undefined);
    /** Test/embedding seam: override fetch. */
    fetchFn?: typeof fetch;
    /** Diagnostic sink: per-request prefix fingerprint + cached_tokens; never alters the wire body or stream. */
    prefixLog?: (record: PrefixCacheRecord) => void;
    /** Provider-owned request-retry policy; the host (dsh-llm-retry) executes it. Omission selects the normal defaults. */
    retryPolicy?: RetryPolicyConfig;
    /**
     * The host attachment service (`ctx.attachments`), resolved per call. Image
     * bytes are read from it only for a model whose catalog discloses image
     * input; absent, such a request fails with a clear UNSUPPORTED_CONTENT.
     */
    attachments?: () => SiwcImageReader | undefined;
}
/** Display name of the one provider route this adapter serves. */
export declare const PROVIDER_DISPLAY_NAME = "ChatGPT (Sign in with ChatGPT)";
/**
 * The modalities one catalog row can actually be sent: the listing's
 * advertised set intersected with what the serializer carries. Only a row that
 * discloses `image` is image-capable; a silent listing yields text-only as a
 * derived floor, not a provider assertion.
 */
export declare function derivedInputModalities(row: CatalogModel | undefined): readonly ModelModality[];
export declare class ChatGptSiwcAdapter extends LlmAdapter {
    private readonly storeSource;
    private readonly baseUrlSource;
    private readonly effortSource;
    private readonly modelOverridesSource;
    private readonly serviceTierSource;
    private readonly contextBudgetSource;
    private readonly includeHiddenModelsSource;
    private readonly streamIdleTimeoutSource;
    private readonly fetchFn;
    private readonly prefixLog?;
    private readonly prefixTracker?;
    private readonly retryPolicyConfig?;
    private readonly attachmentsSource;
    private readonly client;
    lastUsageWindow?: UsageWindowSnapshot;
    constructor(options: SiwcAdapterOptions);
    /** The account store as currently configured (a live source resolves per call). */
    private get store();
    providerInfo(provider: string): LlmProviderInfo;
    /** The resolved request-retry policy the host executes for this route (P3 engine-owned retries). */
    providerRetryPolicy(provider: string): ResolvedRetryPolicy;
    /**
     * The request version this route asks the attachment store for: the
     * normalized image's own dimensions, encoded bytes capped at MAX_IMAGE_BYTES
     * (the store walks its quality ladder to fit). The token meter reads the
     * same target, so estimate and wire agree.
     */
    imageRequestTarget(_provider: string, _model: string, image: SiwcImageRef): {
        width: number;
        height: number;
        maxBytes: number;
    };
    /**
     * Read, validate and budget every surface user image for an image-capable
     * model. Fails before the request is sent: bad media type / bytes / size as
     * UNSUPPORTED_CONTENT, an unreadable attachment as UNSUPPORTED_CONTENT with
     * the store's message withheld, and a request over the image budget as
     * IMAGE_OFFLOAD_REQUIRED naming how many oldest occurrences to offload.
     * Never logs; no message carries image bytes.
     */
    private prepareImages;
    /** An explicit Cordis discovery request rebuilds the current account's index. */
    refreshModelCatalog(signal?: AbortSignal): Promise<CatalogModel[]>;
    /** Read the cached catalog for offline discovery fallback without hitting the network. */
    cachedDiscoveryModels(): Promise<CatalogModel[]>;
    listModels(provider: string): Promise<readonly LlmModelInfo[]>;
    resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo>;
    /** Best-effort local spend meter: a failed write never breaks a settled stream. */
    private recordSpend;
    stream(options: GenerateOptions): AsyncIterable<StreamChunk>;
}
