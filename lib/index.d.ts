/**
 * DeepSeek Harness plugin entry (Cordis): registers one LLM provider
 * route — `siwc-dsh-core` by default — backed by the official Sign in with
 * ChatGPT flow and the public Responses API.
 *
 * Boundaries this plugin keeps:
 * - No Codex backend, no `~/.codex` access, no contact with any Codex
 *   harness state. Accounts live in the Harness home (see store.ts);
 *   the one token this plugin ever touches is the user's own SIWC
 *   OAuth token, issued to this app by dynamic registration.
 * - No sub2api or any other pooling/sharing layer: requests go straight
 *   to `https://api.openai.com/v1` with the signed-in account's token.
 *   The token is never sent to any other origin except a loopback host
 *   (local testing); see api-origin.ts.
 * - Effectively only an API surface: one adapter route, one
 *   configurable-provider directory entry, one model-discovery hook,
 *   plus the programmatic exports below (the same functions the CLI
 *   and settings surfaces drive).
 *
 * @module dsh-chatgpt-siwc
 */
import type { Context } from '@deepseek-ai/cordis';
import Schema from '@deepseek-ai/schemastery';
import type { ModelOverride } from './adapter.ts';
export declare const name = "dsh-chatgpt-siwc";
/** Services the plugin requires; it loads only while `llm` is present. */
export declare const inject: string[];
/** User-settings namespace whose section configures this provider. */
export declare const SETTINGS_NS = "dsh-chatgpt-siwc";
/** Provider route registered when the config names none. */
export declare const DEFAULT_PROVIDER = "siwc-dsh-core";
export interface PluginConfig {
    /** Provider route to register. Default: `siwc-dsh-core`. */
    provider?: string;
    /** App name shown at first registration. Use one name consistently. */
    agentNameHint?: string;
    /** Public API base override (tests/embeds); default is production. */
    apiBaseUrl?: string;
    /** Reasoning effort materialized when a call names none. */
    reasoningEffort?: string;
    /** Per-model metadata corrections (contextWindow / efforts per model id). */
    modelOverrides?: Record<string, ModelOverride>;
    /** Service tier preference (`'default'` omits `service_tier`; `'priority'` requests Fast tier when supported). */
    serviceTier?: 'default' | 'priority';
    /** Global context budget cap in tokens (clamped to catalog `contextWindow`). */
    contextBudget?: number;
    /** Include `visibility: 'hide'` models in discovery/picker output (utility slugs stay excluded unless overridden). */
    includeHiddenModels?: boolean;
    /** Accounts file override; default is the Harness home location. */
    storePath?: string;
    /** Maximum time between incoming provider bytes (default 300000 ms (300 seconds)). */
    streamIdleTimeoutMs?: number;
}
/** The same keys after schema resolution: defaults are always present. */
export interface ResolvedConfig {
    provider: string;
    agentNameHint: string;
    apiBaseUrl?: string;
    reasoningEffort?: string;
    /** Per-model metadata corrections (contextWindow / efforts per model id). */
    modelOverrides?: Record<string, ModelOverride>;
    serviceTier: 'default' | 'priority';
    contextBudget?: number;
    includeHiddenModels: boolean;
    storePath?: string;
    /** Maximum time between incoming provider bytes (default 300000 ms (300 seconds)). */
    streamIdleTimeoutMs?: number;
}
export declare const Config: Schema<Schemastery.ObjectS<NoInfer<{
    provider: Schema<string, string, "volatile-defined">;
    agentNameHint: Schema<string, string, "volatile-defined">;
    apiBaseUrl: Schema<string, string, "volatile">;
    reasoningEffort: Schema<string, string, "volatile">;
    modelOverrides: Schema<NoInfer<import("@deepseek-ai/cosmokit").Dict<{
        contextWindow?: number | null | undefined;
        efforts?: string[] | null | undefined;
    } & import("@deepseek-ai/cosmokit").Dict, string>>, NoInfer<import("@deepseek-ai/cosmokit").Dict<Schemastery.ObjectT<NoInfer<{
        contextWindow: Schema<number, number, "plain">;
        efforts: Schema<string[], string[], "plain">;
    }>>, string>>, "volatile">;
    serviceTier: Schema<"default" | "priority", "default" | "priority", "volatile-defined">;
    contextBudget: Schema<number, number, "volatile">;
    includeHiddenModels: Schema<boolean, boolean, "volatile-defined">;
    storePath: Schema<string, string, "volatile">;
    streamIdleTimeoutMs: Schema<number, number, "volatile">;
}>>, Schemastery.ObjectT<NoInfer<{
    provider: Schema<string, string, "volatile-defined">;
    agentNameHint: Schema<string, string, "volatile-defined">;
    apiBaseUrl: Schema<string, string, "volatile">;
    reasoningEffort: Schema<string, string, "volatile">;
    modelOverrides: Schema<NoInfer<import("@deepseek-ai/cosmokit").Dict<{
        contextWindow?: number | null | undefined;
        efforts?: string[] | null | undefined;
    } & import("@deepseek-ai/cosmokit").Dict, string>>, NoInfer<import("@deepseek-ai/cosmokit").Dict<Schemastery.ObjectT<NoInfer<{
        contextWindow: Schema<number, number, "plain">;
        efforts: Schema<string[], string[], "plain">;
    }>>, string>>, "volatile">;
    serviceTier: Schema<"default" | "priority", "default" | "priority", "volatile-defined">;
    contextBudget: Schema<number, number, "volatile">;
    includeHiddenModels: Schema<boolean, boolean, "volatile-defined">;
    storePath: Schema<string, string, "volatile">;
    streamIdleTimeoutMs: Schema<number, number, "volatile">;
}>>, "plain">;
export declare function apply(ctx: Context, config?: PluginConfig): void;
export { ChatGptSiwcAdapter, derivedInputModalities, PROVIDER_DISPLAY_NAME } from './adapter.ts';
export type { ModelOverride, SiwcAdapterOptions } from './adapter.ts';
export { discoverEndpoints, ensureAccessToken, fetchModels, login, logout, openUrlInBrowser, refreshAccount, } from './oauth.ts';
export type { CatalogFetch, CatalogModel, LoginOptions, LoginReporter, LoginResult, RefreshOptions, SiwcEndpoints, SiwcOverrides, } from './oauth.ts';
export { AccountsStore, applyTokens, defaultStorePath, isSignedIn, parseScopes, planGranted, publicView, } from './store.ts';
export type { AccountRecord, AccountsDocument, TokenSet, UsageTotals } from './store.ts';
export { EFFORT_MAP, serializeRequest } from './serialize.ts';
export type { ResponsesInputItem, ResponsesRequest } from './serialize.ts';
export { ThinkingSmoother } from 'siwc-core/thinking';
export type { ThinkingEvent, ThinkingSmootherOptions, ThinkingState, ThinkingStep, ThinkingView } from 'siwc-core/thinking';
export type { CallbackOutcome } from './oauth.ts';
export { parseSseEvents } from './sse.ts';
export type { SseEvent } from './sse.ts';
export { describeSubscriptionError, isSubscriptionError, isUsageLimitError, SiwcError, } from 'siwc-core/errors';
export { API_ORIGIN, assertTokenApiBase } from './api-origin.ts';
export { API_BASE_URL, DEFAULT_AGENT_NAME_HINT, ISSUER, MANAGE_USAGE_URL, PLAN_SCOPE, } from 'siwc-core/constants';
export { SiwcAccountController } from './account-controller.ts';
export { doctorReport, loadedIdentity } from './doctor.ts';
export { createSiwcDiscoveryTool, discoverSiwc, SIWC_DISCOVERY_OUTPUT_SCHEMA, SIWC_DISCOVERY_PARAMETERS_SCHEMA, SIWC_DISCOVERY_TOOL_NAME, } from './discover.ts';
export type { SiwcCatalogRefresher, SiwcDiscoveryAction, SiwcDiscoveryModelItem, SiwcDiscoveryOptions, SiwcDiscoveryReport, SiwcDiscoveryToolDefinition, SiwcDiscoveryToolDeps, } from './discover.ts';
export { localizeError, localizeMessage } from 'siwc-core/errors';
export { pageLocale } from './pages.ts';
export type { Locale } from 'siwc-core/i18n';
export type { SiwcAccountControllerOptions } from './account-controller.ts';
export type { SiwcLoginStage, SiwcAccountIdentity, SiwcAccountAttempt, SiwcAccountStatus, SiwcSignInStart, SiwcSignOutResult } from 'siwc-core/account-types';
