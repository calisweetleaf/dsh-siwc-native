/**
 * Portable SIWC engine core barrel (provisional `siwc-core`; D-04 rename pending).
 * Re-exports the host-free modules extracted from the host: the request IR
 * vocabulary, the stable stream event model, the responses translator, the
 * the error/i18n closure, the account/store/oauth type contracts, and the
 * host-agnostic engine client + account session. Zero host imports, zero node:*.
 * M9 moved the engine here; M10 adds the portable wire builder + Hasher.
 *
 * @module siwc-core
 */
export * from "./core/ir.js";
export * from "./core/stream/events.js";
export * from "./thinking.js";
export * from "./errors.js";
export * from "./constants.js";
export * from "./i18n.js";
export * from "./core/stream/translator.js";
export * from "./account-types.js";
export * from "./store-types.js";
export * from "./catalog.js";
export * from "./oauth-types.js";
export * from "./core/engine/client.js";
export * from "./core/account/session.js";
export * from "./hasher.js";
export * from "./core/wire/request.js";
//# sourceMappingURL=index.js.map