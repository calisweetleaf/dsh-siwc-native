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
import { filterVisibleCatalogModels, mergeCatalogModels } from 'siwc-core/catalog';
import { DEFAULT_AGENT_NAME_HINT, PREFERRED_CALLBACK_PORT } from 'siwc-core/constants';
import { SiwcError } from 'siwc-core/errors';
import { doctorReport, loadedIdentity } from "./doctor.js";
import { ensureAccessToken, fetchModels, modelCatalogEndpoint } from "./oauth.js";
import { AccountsStore, isSignedIn, planGranted } from "./store.js";
import { SERIALIZABLE_INPUT_MODALITIES } from "./modalities.js";
/** Canonical DSH tool name for inspecting this plugin and its models. */
export const SIWC_DISCOVERY_TOOL_NAME = 'siwc_discover';
const SETTINGS_NS = 'dsh-chatgpt-siwc';
const DEFAULT_PROVIDER = 'siwc-dsh-core';
function nullableStringSchema() {
    return { oneOf: [{ type: 'string' }, { type: 'null' }] };
}
function nullableNumberSchema() {
    return { oneOf: [{ type: 'number' }, { type: 'null' }] };
}
/** Enforced DSH JSON Schema subset for `siwc_discover` input arguments. */
export const SIWC_DISCOVERY_PARAMETERS_SCHEMA = {
    type: 'object',
    properties: {
        action: {
            type: 'string',
            enum: ['all', 'status', 'models'],
            description: 'What to inspect: status, models, or all (default: all).',
        },
        refresh: {
            type: 'boolean',
            description: 'When true and signed in with plan grant, refresh the live model catalog from /v1/models; defaults to false (cache only).',
        },
        lang: {
            type: 'string',
            enum: ['en', 'zh'],
            description: 'Summary language: en or zh (default: en).',
        },
    },
    additionalProperties: false,
};
/** Enforced DSH JSON Schema subset for `siwc_discover` structured output. */
export const SIWC_DISCOVERY_OUTPUT_SCHEMA = {
    type: 'object',
    properties: {
        plugin: {
            type: 'object',
            properties: {
                name: { type: 'string' },
                version: { type: 'string' },
                provider: { type: 'string' },
                settingsNs: { type: 'string' },
                agentNameHint: { type: 'string' },
                root: { type: 'string' },
            },
            required: ['name', 'version', 'provider', 'settingsNs', 'agentNameHint', 'root'],
            additionalProperties: false,
        },
        auth: {
            type: 'object',
            properties: {
                signedIn: { type: 'boolean' },
                planGranted: { type: 'boolean' },
                hostIdPresent: { type: 'boolean' },
                storePath: { type: 'string' },
                accountsCount: { type: 'number' },
                activeClientId: nullableStringSchema(),
                scopes: { type: 'array', items: { type: 'string' } },
                savedAt: nullableStringSchema(),
            },
            required: ['signedIn', 'planGranted', 'hostIdPresent', 'storePath', 'accountsCount', 'activeClientId', 'scopes', 'savedAt'],
            additionalProperties: false,
        },
        models: {
            type: 'object',
            properties: {
                source: { type: 'string', enum: ['live', 'cache', 'none'] },
                count: { type: 'number' },
                updatedAt: nullableStringSchema(),
                items: {
                    type: 'array',
                    items: {
                        type: 'object',
                        properties: {
                            slug: { type: 'string' },
                            displayName: { type: 'string' },
                            contextWindow: nullableNumberSchema(),
                            efforts: { type: 'array', items: { type: 'string' } },
                            imageInput: { type: 'boolean' },
                        },
                        required: ['slug', 'displayName', 'contextWindow', 'efforts', 'imageInput'],
                        additionalProperties: false,
                    },
                },
            },
            required: ['source', 'count', 'updatedAt', 'items'],
            additionalProperties: false,
        },
        capabilities: {
            type: 'object',
            properties: {
                storeFalse: { type: 'boolean' },
                stream: { type: 'boolean' },
                sessionAffinityHeader: { type: 'string' },
                systemPromptUpdate: { type: 'string' },
                encryptedReasoningReplay: { type: 'boolean' },
                textOnlyInput: { type: 'boolean' },
                surfaceImageInput: { type: 'boolean' },
                fileInput: { type: 'boolean' },
                toolResultAttachmentInput: { type: 'boolean' },
            },
            required: [
                'storeFalse',
                'stream',
                'sessionAffinityHeader',
                'systemPromptUpdate',
                'encryptedReasoningReplay',
                'textOnlyInput',
                'surfaceImageInput',
                'fileInput',
                'toolResultAttachmentInput',
            ],
            additionalProperties: false,
        },
        diagnostics: {
            type: 'object',
            properties: {
                lockHeld: { type: 'boolean' },
                preferredCallbackPort: { type: 'number' },
                preferredCallbackPortFree: { type: 'boolean' },
                dshHomeEnv: nullableStringSchema(),
            },
            required: ['lockHeld', 'preferredCallbackPort', 'preferredCallbackPortFree', 'dshHomeEnv'],
            additionalProperties: false,
        },
        summary: {
            type: 'object',
            properties: {
                en: { type: 'string' },
                zh: { type: 'string' },
            },
            required: ['en', 'zh'],
            additionalProperties: false,
        },
    },
    required: ['plugin', 'auth', 'models', 'capabilities', 'diagnostics', 'summary'],
    additionalProperties: false,
};
function throwIfAborted(signal) {
    if (!signal?.aborted)
        return;
    if (typeof signal.throwIfAborted === 'function')
        signal.throwIfAborted();
    throw new SiwcError('SIWC discovery aborted', 'ABORTED');
}
function resolveValue(source) {
    return typeof source === 'function' ? source() : source;
}
function sanitizeNote(error) {
    const raw = error instanceof Error ? error.message : String(error);
    return raw.replace(/Bearer\s+\S+/giu, 'Bearer [redacted]').trim();
}
function toModelItem(model) {
    return {
        slug: model.slug,
        displayName: model.displayName,
        contextWindow: typeof model.contextWindow === 'number' && Number.isFinite(model.contextWindow)
            ? model.contextWindow
            : null,
        efforts: Array.isArray(model.reasoningEfforts) ? [...model.reasoningEfforts] : [],
        imageInput: modelCarriesImages(model),
    };
}
/** Same rule as the adapter's derived modalities: disclosed by the catalog AND carried by the serializer. */
function modelCarriesImages(model) {
    return SERIALIZABLE_INPUT_MODALITIES.includes('image')
        && Array.isArray(model.inputModalities)
        && model.inputModalities.includes('image');
}
function isoFromEpochMs(value) {
    return typeof value === 'number' && Number.isFinite(value) ? new Date(value).toISOString() : null;
}
async function refreshDirect(store, apiBaseUrl, signal) {
    throwIfAborted(signal);
    const { account, accessToken } = await ensureAccessToken(store);
    throwIfAborted(signal);
    const fetched = await fetchModels(accessToken, {
        apiBaseUrl,
        signal,
        etag: account.modelsEtag,
    });
    throwIfAborted(signal);
    const endpoint = modelCatalogEndpoint(apiBaseUrl);
    if (fetched.notModified) {
        const lastGood = account.models ?? [];
        await store.saveModels(account, endpoint, lastGood, { etag: fetched.etag });
        return lastGood;
    }
    if (fetched.models.length === 0 && (account.models?.length ?? 0) > 0) {
        return account.models;
    }
    const merged = mergeCatalogModels(account.models, fetched.models);
    await store.saveModels(account, endpoint, merged, { etag: fetched.etag });
    return merged;
}
function buildSummary(input) {
    const authEn = !input.signedIn
        ? 'not signed in'
        : input.planGranted
            ? `signed in with plan usage granted (${input.accountsCount} account${input.accountsCount === 1 ? '' : 's'})`
            : 'signed in (identity only; plan usage not granted)';
    const authZh = !input.signedIn
        ? '未登录'
        : input.planGranted
            ? `已登录且已授予套餐用量（${input.accountsCount} 个账户）`
            : '已登录（仅完成身份登录，未授予套餐用量）';
    const modelsEn = input.action === 'status'
        ? 'model catalog skipped (action=status)'
        : input.modelCount > 0
            ? `${input.modelCount} model${input.modelCount === 1 ? '' : 's'} (${input.modelSource})`
            : 'no cached models';
    const sourceZh = input.modelSource === 'live' ? '实时刷新' : input.modelSource === 'cache' ? '本地缓存' : '无';
    const modelsZh = input.action === 'status'
        ? '已跳过模型目录检查（action=status）'
        : input.modelCount > 0
            ? `${input.modelCount} 个模型（来源：${sourceZh}）`
            : '暂无缓存模型';
    const portEn = input.portFree ? 'callback port free' : 'callback port busy';
    const portZh = input.portFree ? '回调端口空闲' : '回调端口被占用';
    const baseEn = `dsh-chatgpt-siwc ${input.version} on route "${input.provider}": ${authEn}; ${modelsEn}; ${portEn}.`;
    const baseZh = `dsh-chatgpt-siwc ${input.version}（提供方路由“${input.provider}”）：${authZh}；${modelsZh}；${portZh}。`;
    return {
        en: input.notesEn.length === 0 ? baseEn : `${baseEn} ${input.notesEn.join(' ')}`,
        zh: input.notesZh.length === 0 ? baseZh : `${baseZh} ${input.notesZh.join(' ')}`,
    };
}
/**
 * Inspect `dsh-chatgpt-siwc` plugin identity, token-free readiness, models,
 * protocol capabilities, and local diagnostics.
 */
export async function discoverSiwc(options = {}) {
    const signal = options.signal;
    throwIfAborted(signal);
    const store = resolveValue(options.store ?? (() => new AccountsStore()));
    const providerRaw = options.provider !== undefined ? resolveValue(options.provider) : DEFAULT_PROVIDER;
    const provider = providerRaw.trim().length > 0 ? providerRaw : DEFAULT_PROVIDER;
    const hintRaw = options.agentNameHint !== undefined ? resolveValue(options.agentNameHint) : DEFAULT_AGENT_NAME_HINT;
    const agentNameHint = hintRaw.trim().length > 0 ? hintRaw : DEFAULT_AGENT_NAME_HINT;
    const apiBaseUrl = options.apiBaseUrl !== undefined ? resolveValue(options.apiBaseUrl) : undefined;
    const action = options.action === 'status' || options.action === 'models' ? options.action : 'all';
    const refresh = options.refresh === true;
    const identity = loadedIdentity();
    const doctor = await doctorReport(store);
    throwIfAborted(signal);
    const notesEn = [];
    const notesZh = [];
    let accountsError;
    const accounts = await store.accounts().catch((error) => {
        accountsError = sanitizeNote(error);
        return [];
    });
    const active = accountsError === undefined
        ? await store.active().catch(() => undefined)
        : undefined;
    throwIfAborted(signal);
    if (accountsError !== undefined) {
        notesEn.push(`Store diagnostic: ${accountsError}.`);
        notesZh.push(`账户存储诊断：${accountsError}。`);
    }
    const signedIn = isSignedIn(active);
    const hasPlan = planGranted(active);
    const expectedEndpoint = modelCatalogEndpoint(apiBaseUrl);
    const cachedModels = (signedIn
        && hasPlan
        && Array.isArray(active.models)
        && (active.modelsEndpoint === undefined || active.modelsEndpoint === expectedEndpoint))
        ? active.models
        : [];
    let modelSource = 'none';
    let modelUpdatedAt = null;
    let modelItems = [];
    if (action !== 'status') {
        if (refresh && signedIn && hasPlan) {
            try {
                const liveModels = options.adapter !== undefined
                    ? await options.adapter.refreshModelCatalog(signal)
                    : await refreshDirect(store, apiBaseUrl, signal);
                throwIfAborted(signal);
                const updatedActive = await store.active().catch(() => active);
                modelSource = 'live';
                modelUpdatedAt = isoFromEpochMs(updatedActive?.modelsFetchedAt) ?? new Date().toISOString();
                modelItems = filterVisibleCatalogModels(liveModels, {
                    includeHiddenModels: options.includeHiddenModels,
                    modelOverrides: options.modelOverrides,
                }).map(toModelItem);
            }
            catch (error) {
                if (signal?.aborted)
                    throwIfAborted(signal);
                const note = sanitizeNote(error);
                notesEn.push(`Live model refresh failed (${note}); using cached catalog.`);
                notesZh.push(`实时刷新模型目录失败（${note}），已回退到本地缓存。`);
                if (cachedModels.length > 0) {
                    modelSource = 'cache';
                    modelUpdatedAt = isoFromEpochMs(active?.modelsFetchedAt);
                    modelItems = filterVisibleCatalogModels(cachedModels, {
                        includeHiddenModels: options.includeHiddenModels,
                        modelOverrides: options.modelOverrides,
                    }).map(toModelItem);
                }
            }
        }
        else {
            if (refresh && (!signedIn || !hasPlan)) {
                const reasonEn = !signedIn
                    ? 'Live model refresh skipped because no account is signed in.'
                    : 'Live model refresh skipped because plan usage is not granted.';
                const reasonZh = !signedIn
                    ? '由于尚未登录，已跳过实时刷新模型目录。'
                    : '由于尚未授予套餐用量，已跳过实时刷新模型目录。';
                notesEn.push(reasonEn);
                notesZh.push(reasonZh);
            }
            if (cachedModels.length > 0) {
                modelSource = 'cache';
                modelUpdatedAt = isoFromEpochMs(active?.modelsFetchedAt);
                modelItems = filterVisibleCatalogModels(cachedModels, {
                    includeHiddenModels: options.includeHiddenModels,
                    modelOverrides: options.modelOverrides,
                }).map(toModelItem);
            }
        }
    }
    const lockFact = doctor['lock'];
    const callbackFact = doctor['callback'];
    const lockHeld = lockFact?.exists === true;
    const preferredCallbackPort = typeof callbackFact?.preferredPort === 'number'
        ? callbackFact.preferredPort
        : PREFERRED_CALLBACK_PORT;
    const preferredCallbackPortFree = callbackFact?.preferredPortFree === true;
    const dshHomeEnv = typeof doctor['dshHomeEnv'] === 'string' ? doctor['dshHomeEnv'] : null;
    return {
        plugin: {
            name: identity.name,
            version: identity.version,
            provider,
            settingsNs: SETTINGS_NS,
            agentNameHint,
            root: identity.root,
        },
        auth: {
            signedIn,
            planGranted: hasPlan,
            hostIdPresent: doctor['hostId'] === 'present',
            storePath: store.path,
            accountsCount: accounts.length,
            activeClientId: active?.client_id ?? null,
            scopes: active !== undefined ? [...active.scopes] : [],
            savedAt: active?.saved_at ?? null,
        },
        models: {
            source: modelSource,
            count: modelItems.length,
            updatedAt: modelUpdatedAt,
            items: modelItems,
        },
        capabilities: {
            storeFalse: true,
            stream: true,
            sessionAffinityHeader: 'session-id',
            systemPromptUpdate: 'in-history',
            encryptedReasoningReplay: true,
            // Derived from what the serializer carries and what the catalog discloses,
            // never a static claim. surfaceImageInput: user-message images are sent
            // as input_image for models whose row discloses image input (see
            // models.items[].imageInput). textOnlyInput: true only when nothing can
            // carry an image — the serializer cannot, or the known catalog has no
            // image-disclosing model. An unknown catalog is not claimed text-only.
            textOnlyInput: !SERIALIZABLE_INPUT_MODALITIES.includes('image')
                || (modelItems.length > 0 && !modelItems.some(item => item.imageInput)),
            surfaceImageInput: SERIALIZABLE_INPUT_MODALITIES.includes('image'),
            fileInput: false,
            toolResultAttachmentInput: false,
        },
        diagnostics: {
            lockHeld,
            preferredCallbackPort,
            preferredCallbackPortFree,
            dshHomeEnv,
        },
        summary: buildSummary({
            version: identity.version,
            provider,
            action,
            signedIn,
            planGranted: hasPlan,
            accountsCount: accounts.length,
            modelSource,
            modelCount: modelItems.length,
            portFree: preferredCallbackPortFree,
            notesEn,
            notesZh,
        }),
    };
}
function parseToolArgs(args) {
    const record = (args !== null && typeof args === 'object' && !Array.isArray(args))
        ? args
        : {};
    const action = record['action'] === 'status' || record['action'] === 'models'
        ? record['action']
        : 'all';
    const refresh = record['refresh'] === true;
    const lang = record['lang'] === 'zh' ? 'zh' : 'en';
    return { action, refresh, lang };
}
/**
 * Create the `siwc_discover` DSH tool definition for registration with
 * `ToolsService.register`.
 */
export function createSiwcDiscoveryTool(deps) {
    return {
        name: SIWC_DISCOVERY_TOOL_NAME,
        description: 'Inspect dsh-chatgpt-siwc plugin identity, token-free sign-in and ChatGPT plan-usage readiness, configured provider route, cached or live ChatGPT models with reasoning efforts, protocol capabilities, and local callback diagnostics without exposing tokens or PII.',
        parameters: SIWC_DISCOVERY_PARAMETERS_SCHEMA,
        output: {
            schema: SIWC_DISCOVERY_OUTPUT_SCHEMA,
            render(_args, value) {
                return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
            },
        },
        isConcurrencySafe(args) {
            return args?.refresh !== true;
        },
        async execute(args, exec) {
            const parsed = parseToolArgs(args);
            return discoverSiwc({
                store: deps.store,
                provider: deps.provider,
                agentNameHint: deps.agentNameHint,
                apiBaseUrl: deps.apiBaseUrl,
                adapter: deps.adapter,
                action: parsed.action,
                refresh: parsed.refresh,
                lang: parsed.lang,
                signal: exec?.signal,
            });
        },
        presentCall(args) {
            return {
                card: 'generic',
                title: 'Discover SIWC provider & models',
                kind: 'read',
                rawInput: args,
            };
        },
        presentResult(args, result) {
            const parsed = parseToolArgs(args);
            const title = result.isError
                ? (parsed.lang === 'zh' ? 'SIWC 发现失败' : 'SIWC discovery failed')
                : (parsed.lang === 'zh' ? 'SIWC 提供方与模型发现结果' : 'SIWC provider & model discovery');
            return {
                card: 'generic',
                title,
                content: result.content,
            };
        },
    };
}
//# sourceMappingURL=discover.js.map