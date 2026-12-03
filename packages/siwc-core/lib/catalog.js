/** Non-chat utility slugs excluded even when `includeHiddenModels` is true unless explicitly overridden. */
export const UTILITY_MODEL_SLUGS = new Set([
    'codex-auto-review',
    'gpt-reserve',
]);
const MERGE_CAPABILITY_FIELDS = [
    'reasoningEfforts',
    'defaultReasoningEffort',
    'supportsReasoningSummary',
    'contextWindow',
    'maxContextWindow',
    'inputModalities',
    'supportsVerbosity',
    'defaultVerbosity',
    'description',
    'effortDescriptions',
    'serviceTiers',
    'visibility',
    'priority',
];
function mergeTwoCatalogRows(prev, row) {
    const displayName = row.displayName !== row.slug
        ? row.displayName
        : (prev?.displayName ?? row.displayName);
    const merged = {
        slug: row.slug,
        displayName,
    };
    for (const field of MERGE_CAPABILITY_FIELDS) {
        const incomingVal = row[field];
        const prevVal = prev?.[field];
        const chosen = incomingVal !== undefined ? incomingVal : prevVal;
        if (chosen !== undefined) {
            ;
            merged[field] = chosen;
        }
    }
    const unsupported = Array.from(new Set([
        ...(prev?.unsupportedServiceTiers ?? []),
        ...(row.unsupportedServiceTiers ?? []),
    ]));
    if (unsupported.length > 0) {
        merged.unsupportedServiceTiers = unsupported;
    }
    if (prev?.raw !== undefined && row.raw !== undefined) {
        merged.raw = { ...prev.raw, ...row.raw };
    }
    else if (row.raw !== undefined || prev?.raw !== undefined) {
        merged.raw = row.raw ?? prev?.raw;
    }
    return merged;
}
/**
 * Merge incoming catalog rows by `slug` onto previously cached rows so thin
 * `data[]` responses never erase previously known capabilities and local-only
 * `unsupportedServiceTiers` always survive catalog refreshes.
 */
export function mergeCatalogModels(previous, incoming) {
    if (incoming.length === 0)
        return previous ? [...previous] : [];
    const previousBySlug = new Map();
    if (previous !== undefined) {
        for (const row of previous)
            previousBySlug.set(row.slug, row);
    }
    const result = [];
    const seenIndex = new Map();
    for (const row of incoming) {
        const existingIdx = seenIndex.get(row.slug);
        if (existingIdx !== undefined) {
            result[existingIdx] = mergeTwoCatalogRows(result[existingIdx], row);
            continue;
        }
        seenIndex.set(row.slug, result.length);
        result.push(mergeTwoCatalogRows(previousBySlug.get(row.slug), row));
    }
    return result;
}
/**
 * Filter catalog rows for picker/discovery visibility at read time.
 */
export function filterVisibleCatalogModels(models, options) {
    const includeHidden = options?.includeHiddenModels === true;
    const overrides = options?.modelOverrides ?? {};
    return models.filter((m) => {
        if (!includeHidden) {
            return m.visibility === 'list' || m.visibility === undefined;
        }
        const visible = m.visibility === 'list' || m.visibility === 'hide' || m.visibility === undefined;
        if (!visible)
            return false;
        return !UTILITY_MODEL_SLUGS.has(m.slug) || Object.hasOwn(overrides, m.slug);
    });
}
function positiveSafeInt(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}
/**
 * Resolve effective context window with precedence:
 * per-model `modelOverride.contextWindow` > global `contextBudget` > catalog `contextWindow`,
 * clamped to never exceed the model's disclosed catalog `contextWindow`.
 * `maxContextWindow` is never exposed here.
 */
export function resolveEffectiveContextWindow(model, contextBudget, modelOverride) {
    const catalogWindow = positiveSafeInt(model?.contextWindow);
    const globalBudget = positiveSafeInt(contextBudget);
    const overrideWindow = positiveSafeInt(modelOverride?.contextWindow);
    const candidate = overrideWindow ?? globalBudget ?? catalogWindow;
    if (candidate === undefined)
        return undefined;
    return catalogWindow !== undefined ? Math.min(candidate, catalogWindow) : candidate;
}
//# sourceMappingURL=catalog.js.map