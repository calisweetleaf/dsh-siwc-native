/**
 * Portable hashing contract (lane8 §5, migration step M10; §3 line 66).
 *
 * `Hasher.sha256Hex` MUST be byte-identical to
 * `node:crypto createHash('sha256').update(s).digest('hex')`: the
 * `prompt_cache_key` and the persisted replay `key` are both on the wire and in
 * session logs, so a digest drift would break cache affinity and replay matching.
 *
 * The core ships a dependency-free pure-TS SHA-256 default (`portableHasher`) so
 * the wire builder works in ANY runtime with zero `node:*` imports. The Node host
 * injects `node:crypto` via `setHasher`; other runtimes may inject WebCrypto.
 * `tests/core-hasher.test.ts` pins known NIST vectors and the node equivalence.
 *
 * No host imports and no `node:*`. `TextEncoder` is a portable global.
 *
 * @module siwc-core/hasher
 */
/** A synchronous SHA-256 hex digest provider. */
export interface Hasher {
    /** Lower-case hex SHA-256 of the UTF-8 encoding of `input` (64 chars). */
    sha256Hex(input: string): string;
}
/** Dependency-free SHA-256 over the UTF-8 bytes of `input`; byte-identical to node:crypto. */
export declare function sha256HexPure(input: string): string;
/** The portable default: pure-TS SHA-256, no host and no node:* dependency. */
export declare const portableHasher: Hasher;
/** Inject the runtime's platform hasher (the Node build injects node:crypto). */
export declare function setHasher(hasher: Hasher): void;
/** The currently active hasher (defaults to the portable pure-TS implementation). */
export declare function getHasher(): Hasher;
/** SHA-256 hex through the active hasher; byte-identical across implementations. */
export declare function sha256Hex(input: string): string;
