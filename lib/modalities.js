/**
 * Host-free declaration of the input modalities the DSH request serializer
 * (`src/serialize.ts`) can carry. Kept in its own zero-import leaf so
 * standalone CLI and discovery entrypoints (`lib/bin.js`, `lib/discover.js`)
 * derive capability flags from the exact same source of truth without pulling
 * `@deepseek-ai/dsh-llm` into pnpm-installed DSH profiles where host peers are
 * provided at runtime rather than materialized on disk.
 *
 * @module dsh-chatgpt-siwc/modalities
 */
export const SERIALIZABLE_INPUT_MODALITIES = Object.freeze(['text', 'image']);
//# sourceMappingURL=modalities.js.map