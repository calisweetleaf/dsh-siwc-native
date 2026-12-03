/**
 * Host-free catalog merge, visibility/utility filtering, and effective context
 * window resolution helpers. Zero host imports, zero node:*.
 *
 * @module siwc-core/catalog
 */
import type { CatalogModel } from './store-types.ts';
/** Non-chat utility slugs excluded even when `includeHiddenModels` is true unless explicitly overridden. */
export declare const UTILITY_MODEL_SLUGS: ReadonlySet<string>;
/**
 * Merge incoming catalog rows by `slug` onto previously cached rows so thin
 * `data[]` responses never erase previously known capabilities and local-only
 * `unsupportedServiceTiers` always survive catalog refreshes.
 */
export declare function mergeCatalogModels(previous: readonly CatalogModel[] | undefined, incoming: readonly CatalogModel[]): CatalogModel[];
/**
 * Filter catalog rows for picker/discovery visibility at read time.
 */
export declare function filterVisibleCatalogModels(models: readonly CatalogModel[], options?: {
    includeHiddenModels?: boolean;
    modelOverrides?: Readonly<Record<string, unknown>>;
}): CatalogModel[];
/**
 * Resolve effective context window with precedence:
 * per-model `modelOverride.contextWindow` > global `contextBudget` > catalog `contextWindow`,
 * clamped to never exceed the model's disclosed catalog `contextWindow`.
 * `maxContextWindow` is never exposed here.
 */
export declare function resolveEffectiveContextWindow(model: CatalogModel | undefined, contextBudget?: number, modelOverride?: {
    contextWindow?: number;
}): number | undefined;
