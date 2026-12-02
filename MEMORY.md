# Project Neuter Memory: This contains the memory of the project, not agent memories, this is the Project/codebases memory

## Memory Explained

> Within this file contains raw detailed memories no polish, not meant for easy reading. This file contains all deep details,explanations, and expansions not explained in the *CONTEXT.md* file. The *CONTEXT.md* serves as an index to make this file traversable and must be queried first. Each session will be broken down into days within this file. The *CONTEXT.md* holds the key to traverse and will be cross referenced. *AGENTS.md* will host the map to make this traversable.

---

# 2026-12-02: The 2.1.0 release port - two lineages, one overlay

## Durable lessons

**A version label is not a code lineage.** `main` published 2.0.0, 2.0.1 and 2.0.2, but
its `src/` was byte-identical to the pristine 0.2.1-rc.5 tarball across all 51 checked
files, and `lib/` across all 59. The 2.0.x series changed docs and the manifest, not the
engine. Comparing file bytes against a pinned pristine archive - not reading version
numbers or commit titles - is what established this, and it is what made an **overlay**
the correct port instead of `git apply` of 22 patches onto a tree that never had their
predecessors.

**A published release can revert an earlier published release.** 2.0.0 (`6eef6a8`) added
a pre-header admission deadline, a `stream()`/`streamRequest()` split, a bilingual
`providerMessage()` and six EN+zh locale keys. 2.0.2 (`cf9c5d7`) removed all of them plus
`catalogAccountChanged`, and deleted 45 adapter-test lines and 24 serialize-test lines.
So "port everything main has that the lab lacks" requires reading the *diff between main's
own releases*, not just main's tip. The deadline was genuinely useful and was re-ported
(patch 0035) in the harness's own error vocabulary (`TIMEOUT` / `TRANSPORT` /
`MALFORMED_RESPONSE`) rather than 2.0.0's `SIWC_*` codes. The localization concatenation
was not re-ported: this tree localizes at the UI/CLI boundary and keeps the adapter in
harness vocabulary, which is also what 2.0.2 chose.

**`bundleDependencies` follows the workspace symlink and packs real content.** A private
workspace package (`siwc-core@0.0.0`, never on npm) makes every consumer install fail at
import time unless it is bundled. Declaring `bundleDependencies: ["siwc-core"]` with
`workspaces: ["packages/*"]` made npm pack the real directory into
`node_modules/siwc-core` inside the tarball (68 entries) even though the development tree
only has a symlink there. Verified by installing the `.tgz` into an empty directory and
importing the subpaths **from inside the installed package**. From the consumer root the
same import fails with `ERR_MODULE_NOT_FOUND` - that is correct, the bundled copy is
private to the plugin, not a public dependency.

**A browser bundle cannot be imported in bare Node.** `lib/client.js` is
`window.__ModuleLoader__.load({ id: <package name>, factory: (require) => { ... } })`.
Importing `dsh-chatgpt-siwc/client` in plain Node throws `ReferenceError: window is not
defined`. The honest probe installs the loader seam first
(`globalThis.window = { __ModuleLoader__: { load: row => registered.push(row) } }`) and
then asserts the registered row's `id` and `factory` - which is exactly how DSH loads it.
An import that "works" by stubbing away the module's real contract proves nothing; stubbing
the *host* contract and asserting the row proves the shape.

**A types-only module has zero runtime exports, and that is a pass.** `siwc-core/core/ir`
is declaration-only, so `Object.keys(await import(...))` is `[]`. An export-count probe
must know which subpaths are type surfaces before treating 0 as a failure.

**Release boundaries need a test, not a scan.** A one-off `grep` for lab paths found the
leak (`filetree.md`'s absolute `**Root Path:**`), but only
`tests/release-artifact.test.ts` keeps it from coming back. It asserts the absence of
`.surgeon/`, `zip-archives/`, `patches/` and root `*.tgz`; that no shipped file contains an
absolute home path or lab directory name; and that no `packages/siwc-core/src` file
imports `@deepseek-ai/*` or `node:*`. Prose that *forbids* reading `~/.codex/auth.json` is
allowed - the test targets absolute lab paths, not the mention of a credential file.

**Translation parity is checkable by hash.** The zh wiki pages carry `source_sha256`,
which was reverse-engineered by candidate testing: it is the sha256 of the **full English
file bytes**, not the body after the frontmatter comment and not a stripped variant. Only
the `full` candidate matched. Establishing the convention by measurement beat guessing it,
and it makes the dual-language pass mechanical.

**An exec lane can drop its transport without the command failing.** Two `board_exec`
calls returned exit 125 `ConnectionResetError('Connection lost')` on long multi-command
strings while the underlying `npm install` had actually completed. The fix was not to
retry the same shape: write the probe to a file and run one short command. Distinguish a
transport failure from a command failure before believing either.

**A `.git` directory poisons a byte-equality check.** `diff -r` between a reconstructed
patch tree and the working copy reported `Only in .../a: .git` because the verification
step had created a git repo there to run `git apply`. `--exclude=.git` was required before
`BYTE_EQUAL_OK` could be printed honestly.

## 2026-12-02: R4 discovery surface & workspace reconciliation

**Optional `ctx.inject(['tools'], ...)` keeps `inject = ['llm']` minimal and `HOST_ALLOWLIST` untouched.**
Putting `discoverSiwc` and `createSiwcDiscoveryTool` in a host-free `src/discover.ts` (zero
`@deepseek-ai/*`, `react`, or `dsh-*` imports) lets `src/index.ts` register `siwc_discover`
structurally when DSH's `tools` service is mounted without blocking startup when `tools` is absent
and without growing the host-import allowlist in `tests/architecture.test.ts`.

**DSH's JSON Schema subset forbids open objects and type arrays.** `assertSupportedJsonSchema`
rejects missing `additionalProperties: false` on object nodes and rejects `["string", "null"]`
type arrays. Nullable fields in `SIWC_DISCOVERY_OUTPUT_SCHEMA` must use
`{ oneOf: [{ type: 'string' | 'number' }, { type: 'null' }] }`, and `execute` must emit `null`
rather than `undefined` so `validateJsonSchemaValue` passes cleanly.

**`package.json` `dsh` manifest fields mirror the host `DshManifest` contract.**
`icon: "./visual/icon.svg"`, `dsh.manifestVersion: 1`, `dsh.bundle.listedByDefault: true`,
`dsh.bundle.patch`, `dsh.client`, and `exports["./discover"]` pair with `locale/{en,zh}.json`
for plugin listing and detail panels (`docs/DETAIL.md`, `docs/DETAIL.zh.md`).

---

# 2026-10-22: Client-half contract rebuilt against the real harness

## Durable lessons

**A self-authored `declare module` can make fiction typecheck.** The first
settings card compiled against `src/client/host.d.ts`, a hand-written
declaration of a `registerSettingsPlugin` API that does not exist anywhere
in the harness. A green `tsc` proved nothing. Client-half contracts must be
verified against the real harness (checkout source and/or the published
`@deepseek-ai/dsh-client-*` tarballs) and compiled against the published
packages as devDependencies — type-only imports, never a local re-declaration.

**The client artifact is a shape, not a file.** The harness client module
system serves `lib/client.js` as one CJS bundle wrapped in
`window.__ModuleLoader__.load({ id: <package name>, factory: (require) => { …
return module.exports; } });`, with side effects (including CSS injection)
inside the factory. `require` answers only the platform seed words
(react, react/jsx-runtime, react-dom, cordis, dsh-client-store,
dsh-client-ui-slots, dsh-client-ui-primitives, dsh-client-ui-dockkit) plus
registered package rows; everything else must inline. An outside package
reproduces this with a bundler (esbuild here); the browser plugin exports
`apply`/`inject`, and the loader discovers it from `dsh.client.platform:
"web"` plus the `./client` export.

**A wrong call shape in a test can silently hit the real network.**
`refreshAccount(store, clientId, overrides)` takes `SiwcOverrides` directly;
wrapping it as `{ overrides: … }` (the `ensureAccessToken` shape) left the
override empty, so production `fetch` ran and the real OpenAI discovery
document — cached for an hour at module scope — poisoned later discovery
assertions. Tests must always pass endpoint overrides, and a real-endpoint
response inside a test is a shape bug, never a network condition to tolerate.

**Follow-up surfaces (deliberately not built):** the harness `authorization`
seam (`ctx.authorization.registerFlow`, published as `dsh-authorization`) is
the sanctioned sign-in-flow surface, but no shipped web surface currently
runs flows (the Models page writes API keys via `credentials.set`), and its
commit protocol requires a credentials-store record — a hybrid the SIWC
token vault should not adopt blindly. The Models page also declares
`settings.models.provider-card`, a keyed slot for third-party provider
plugins. Both are recorded as future surfaces, not current behavior.

---

# August, 8 2026: Investigation Begins

## <DATE> — <DECISION_TITLE>

**Decision:** <WHAT WAS DECIDED>

**Rationale:** <WHY>

**Alternatives considered:**

- <ALTERNATIVE> — rejected because <REASON>
- <ALTERNATIVE> — rejected because <REASON>

**Consequences:**

- <WHAT THIS ENABLES>
- <WHAT THIS PREVENTS>

**Related:**

- <LINK_TO_TASK, ISSUE, OR OTHER DECISION>
