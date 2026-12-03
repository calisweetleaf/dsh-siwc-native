/** Strictly allowlisted projection from `CatalogModel` to `SafeCatalogModel` (never leaks `raw`). */
export function toSafeCatalogModel(model) {
    const fastAvailable = Boolean(model.serviceTiers?.some(t => t.id === 'priority')
        && !(model.unsupportedServiceTiers?.includes('priority')));
    return {
        slug: model.slug,
        displayName: model.displayName,
        ...(model.contextWindow !== undefined ? { contextWindow: model.contextWindow } : {}),
        ...(model.maxContextWindow !== undefined ? { maxContextWindow: model.maxContextWindow } : {}),
        efforts: Array.isArray(model.reasoningEfforts) ? [...model.reasoningEfforts] : [],
        fastAvailable,
        ...(model.visibility !== undefined ? { visibility: model.visibility } : {}),
    };
}
//# sourceMappingURL=account-types.js.map