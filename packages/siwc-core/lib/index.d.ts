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
export * from './core/ir.ts';
export * from './core/stream/events.ts';
export * from './thinking.ts';
export * from './errors.ts';
export * from './constants.ts';
export * from './i18n.ts';
export * from './core/stream/translator.ts';
export * from './account-types.ts';
export * from './store-types.ts';
export * from './catalog.ts';
export * from './oauth-types.ts';
export * from './core/engine/client.ts';
export * from './core/account/session.ts';
export * from './hasher.ts';
export * from './core/wire/request.ts';
