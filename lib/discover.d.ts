/**
 * Host-free discovery surface for `dsh-chatgpt-siwc`: inspects plugin identity,
 * token-free sign-in and plan-usage readiness, configured provider route,
 * cached or live ChatGPT model catalog, protocol capabilities, and local
 * diagnostics without ever reading or returning credentials or PII.
 *
 * Zero `@deepseek-ai/*`, `react`, or `dsh-*` imports so this module stays
 * portable and outside the host allowlist.
 *
 * @module dsh-chatgpt-siwc/discover
 */
import type { Locale } from 'siwc-core/i18n';
import type { CatalogModel, SiwcAccountsStore } from 'siwc-core/store-types';
/** Canonical DSH tool name for inspecting this plugin and its models. */
export declare const SIWC_DISCOVERY_TOOL_NAME = "siwc_discover";
/** Inspection scope accepted by `discoverSiwc` and `siwc_discover`. */
export type SiwcDiscoveryAction = 'all' | 'status' | 'models';
/** Structural catalog-refresh hook implemented by `ChatGptSiwcAdapter`. */
export interface SiwcCatalogRefresher {
    refreshModelCatalog(signal?: AbortSignal): Promise<CatalogModel[]>;
}
/** One model entry returned by discovery (lossless JSON, null for absent facts). */
export interface SiwcDiscoveryModelItem {
    slug: string;
    displayName: string;
    contextWindow: number | null;
    efforts: string[];
    /** True when this model's catalog row discloses image input and requests carry its images as `input_image`. */
    imageInput: boolean;
}
/** Complete, token-free discovery report for `dsh-chatgpt-siwc`. */
export interface SiwcDiscoveryReport {
    plugin: {
        name: string;
        version: string;
        provider: string;
        settingsNs: string;
        agentNameHint: string;
        root: string;
    };
    auth: {
        signedIn: boolean;
        planGranted: boolean;
        hostIdPresent: boolean;
        storePath: string;
        accountsCount: number;
        activeClientId: string | null;
        scopes: string[];
        savedAt: string | null;
    };
    models: {
        source: 'live' | 'cache' | 'none';
        count: number;
        updatedAt: string | null;
        items: SiwcDiscoveryModelItem[];
    };
    capabilities: {
        storeFalse: boolean;
        stream: boolean;
        sessionAffinityHeader: string;
        systemPromptUpdate: string;
        encryptedReasoningReplay: boolean;
        textOnlyInput: boolean;
        surfaceImageInput: boolean;
        fileInput: boolean;
        toolResultAttachmentInput: boolean;
    };
    diagnostics: {
        lockHeld: boolean;
        preferredCallbackPort: number;
        preferredCallbackPortFree: boolean;
        dshHomeEnv: string | null;
    };
    summary: {
        en: string;
        zh: string;
    };
}
/** Options for {@link discoverSiwc}. */
export interface SiwcDiscoveryOptions {
    store?: SiwcAccountsStore | (() => SiwcAccountsStore);
    provider?: string | (() => string);
    agentNameHint?: string | (() => string);
    apiBaseUrl?: string | (() => string | undefined);
    adapter?: SiwcCatalogRefresher;
    action?: SiwcDiscoveryAction;
    refresh?: boolean;
    includeHiddenModels?: boolean;
    modelOverrides?: Readonly<Record<string, unknown>>;
    lang?: Locale;
    signal?: AbortSignal;
}
/** Dependencies for {@link createSiwcDiscoveryTool}. */
export interface SiwcDiscoveryToolDeps {
    store: SiwcAccountsStore | (() => SiwcAccountsStore);
    provider: string | (() => string);
    agentNameHint?: string | (() => string);
    apiBaseUrl?: string | (() => string | undefined);
    adapter?: SiwcCatalogRefresher;
}
/** Minimal structural JSON Schema node matching DSH `assertSupportedJsonSchema`. */
export interface SiwcJsonSchemaNode {
    readonly type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';
    readonly oneOf?: readonly SiwcJsonSchemaNode[];
    readonly properties?: Readonly<Record<string, SiwcJsonSchemaNode>>;
    readonly required?: readonly string[];
    readonly additionalProperties?: boolean;
    readonly items?: SiwcJsonSchemaNode;
    readonly enum?: readonly (string | number | boolean | null)[];
    readonly description?: string;
}
/** Minimal structural content block matching DSH `ContentBlock`. */
export interface SiwcToolContentBlock {
    type: 'text';
    text: string;
}
/** Minimal structural execution context passed by DSH `ToolsService`. */
export interface SiwcToolExecutionContext {
    readonly signal?: AbortSignal;
}
/** Minimal structural completed result passed to `presentResult`. */
export interface SiwcToolResult {
    content: SiwcToolContentBlock[];
    isError: boolean;
}
/** Minimal structural `GenericCallView` matching DSH `presentation.ts`. */
export interface SiwcGenericCallView {
    card: 'generic';
    title: string;
    kind?: 'read';
    rawInput?: unknown;
}
/** Minimal structural `GenericResultView` matching DSH `presentation.ts`. */
export interface SiwcGenericResultView {
    card: 'generic';
    title?: string;
    content?: SiwcToolContentBlock[];
}
/** Structural `ToolDefinition` contract accepted by DSH `ToolsService.register`. */
export interface SiwcDiscoveryToolDefinition {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
    readonly output: {
        readonly schema: SiwcJsonSchemaNode;
        render(args: unknown, value: unknown): SiwcToolContentBlock[];
    };
    execute(args: unknown, exec: SiwcToolExecutionContext): Promise<SiwcDiscoveryReport>;
    isConcurrencySafe(args: unknown): boolean;
    presentCall(args: unknown): SiwcGenericCallView;
    presentResult(args: unknown, result: SiwcToolResult): SiwcGenericResultView;
}
/** Enforced DSH JSON Schema subset for `siwc_discover` input arguments. */
export declare const SIWC_DISCOVERY_PARAMETERS_SCHEMA: SiwcJsonSchemaNode;
/** Enforced DSH JSON Schema subset for `siwc_discover` structured output. */
export declare const SIWC_DISCOVERY_OUTPUT_SCHEMA: SiwcJsonSchemaNode;
/**
 * Inspect `dsh-chatgpt-siwc` plugin identity, token-free readiness, models,
 * protocol capabilities, and local diagnostics.
 */
export declare function discoverSiwc(options?: SiwcDiscoveryOptions): Promise<SiwcDiscoveryReport>;
/**
 * Create the `siwc_discover` DSH tool definition for registration with
 * `ToolsService.register`.
 */
export declare function createSiwcDiscoveryTool(deps: SiwcDiscoveryToolDeps): SiwcDiscoveryToolDefinition;
