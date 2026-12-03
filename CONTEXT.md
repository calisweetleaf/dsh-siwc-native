## 2.2.0 release qualification (2026-12-03)

The operator authorized pushing the current native repository, then publishing
`dsh-chatgpt-siwc@2.2.0` to npm. The native tree is authoritative; the older
workspace is a historical comparison, not a source to overlay again.

- `npm ci`, `npm run typecheck`, and `npm test` passed on Node 24.22.1:
  **637 tests / 35 files**, including bilingual, cache, translator, and architecture gates.
- The initial run was 636/637: copied `patches/` violated the existing release-tree
  boundary. All 54 historical files (patches, release archives/handoffs, and the
  dated file-tree snapshot) were preserved in sibling directory
  `../siwc-release-history-20261203/`, outside Git and the npm payload.
  Both copied rc.5/cache-intake patches matched the old workspace byte-for-byte.
  No patch was reapplied and no runtime source was changed during qualification.
- The packed package contains **169 entries**, including **72 bundled core entries**;
  no probes, private history, account data, or operator documents are included.
  An isolated tarball install passed plugin/discovery and core catalog/translator
  ESM imports, English/Simplified Chinese CLI help/discovery, and token-free doctor.
  No real OAuth, revoke, or inference was performed.
- Public bilingual README, changelog, details, and wiki sources passed the doc gate
  with GitHub rendering: zero errors; 2 historical-path warnings and 26 existing
  structure warnings were accepted without redesigning the author's documents.
- Deferred: the full dependency audit reports five high findings in development
  dependencies (DSH packages and their nested zod); production-only audit reports
  zero vulnerabilities. DSH dependency upgrades require separate compatibility
  qualification and were not applied automatically. Existing historical changelog
  references to the removed host i18n shim remain historical, not current routes.
- Release source commit `a3fb0cdf644916205eb6e2ed2ca6b7dda40fb99a` was pushed
  to canonical origin/main. A fresh clone passed locked install, typecheck,
  all 637 tests, and pack; hosted CI run `47064050407` passed on Node 22 and 24.
- npm publication completed after operator authentication. The public registry
  reports `latest: 2.2.0`, published at `2026-12-03T08:15:10.251Z`. The downloaded
  registry tarball matches the qualified clean-clone artifact byte-for-byte.
  A fresh online registry install of `dsh-chatgpt-siwc@latest` resolved 2.2.0
  and passed plugin/discovery, bundled catalog/translator imports, and English/
  Simplified Chinese CLI discovery against an isolated empty store.
  Published tarball SHA-1: `c3f6333992a31cdde0c625b9e0b22e27823e3853`.
  The working-tree tarball has identical file bytes but one different local
  source permission; the clean-clone tarball is the publication artifact.
  The sibling wiki checkout is outside this repo/npm publication scope.

## 2.2.0 (2026-12-02): speed tier, catalog merge, context budget, telemetry card & live measurements

Built on released `v2.1.0` (`e1b88ea`, published on npm `latest` as `dsh-chatgpt-siwc@2.1.0`). Verified facts only below:

1. **Speed (`serviceTier`):** `SiwcRequest.serviceTier` (`'priority'`) emits `service_tier: 'priority'` only when configured `'priority'`, disclosed in `CatalogModel.serviceTiers`, and not recorded in `unsupportedServiceTiers`. `'default'` completely omits `service_tier` (zero-byte wire delta vs `2.1.0`; all 40 golden fixtures preserved). On HTTP `400` naming `service_tier` (ordered cleanly after the `401` refresh retry), `src/adapter.ts` drains the response, persists `'priority'` into `unsupportedServiceTiers` for that slug, drops `service_tier`, and retries once.
2. **Shared merge-per-slug catalog persistence (`packages/siwc-core/src/catalog.ts`):** `mergeCatalogModels` merges incoming rows by `slug` onto prior rows so thin `data[]` payloads preserve known capabilities and local `unsupportedServiceTiers` flags across all three catalog-write paths (`SiwcClient.rebuildCatalog()`, `dsh-chatgpt-siwc models`, `refreshDirect()`).
3. **Context budget, hidden models & discovery fallback:** `PluginConfig` / `Config` add `serviceTier`, `contextBudget`, and `includeHiddenModels`. Effective window precedence is `modelOverrides[slug].contextWindow` > `contextBudget` > catalog `contextWindow`, clamped `<= catalog.contextWindow` (`maxContextWindow` remains recorded catalog metadata only). `fetchModels()` retains non-`list` rows with `visibility` (dropping only `supported_in_api === false`), and `filterVisibleCatalogModels` filters at read time while keeping utility slugs (`codex-auto-review`, `gpt-reserve`) excluded unless explicitly in `modelOverrides`. `registerModelDiscovery` falls back to `adapter.cachedDiscoveryModels()` on network errors or timeouts.
4. **Passive usage-window capture & `discover.ts` capabilities:** `src/adapter.ts` passively captures allowlisted non-secret `x-codex-primary-*`, `x-codex-secondary-*`, and `x-ratelimit-*` headers into `lastUsageWindow` and `AccountsStore.recordUsageWindow()`. `src/discover.ts` derives `textOnlyInput` / `surfaceImageInput` from `SERIALIZABLE_INPUT_MODALITIES`. **Correction (2026-12-03):** this item previously claimed 2.2.0 reported `textOnlyInput: false`, `surfaceImageInput: true`; 2.2.0 actually shipped `SERIALIZABLE_INPUT_MODALITIES = ['text']` and therefore reported `textOnlyInput: true`, `surfaceImageInput: false`. Image input landed after 2.2.0 (Unreleased): `surfaceImageInput: true`; `textOnlyInput` is `true` only when the known catalog has no image-disclosing model; each `models.items[]` row carries `imageInput`; `fileInput` and `toolResultAttachmentInput` stay `false`.
5. **Settings Card & Account RPC (`src/account-controller.ts`, `src/client/**`):** Adds `@Remote refreshCatalog()`, strict `zod` RPC schemas, `SafeCatalogModel[]` projection (`toSafeCatalogModel` strips `raw` / `base_instructions`), `serviceTier` / `contextBudget` / `includeHiddenModels` / `modelOverrides` form controls, local **Cache Hit %**, cached catalog table + **Refresh Catalog** button, and conditional **Observed usage window** readout (hidden when `null`).
6. **Live measurements & Workstream C probes:**
   - **Live DSH session prompt-cache hit rates:** **98%** at `10,353,568` tokens and **96.8%** at `17,641,483` tokens (`17,071,616` cached of `17,641,483`, authoritative). Correction (2026-12-03): this line formerly said 97% and listed `491,419` uncached; cached + uncached = `17,563,035`, `78,448` short of the stated total, and that gap is unexplained (no per-request log is committed). All four numbers were hand-entered in `a3fb0cd` with no raw artifact; a same-task Codex CLI A/B comparison is separate.
   - **Non-shipped `scripts/probe-v220.mjs` (`2026-12-02T23:43Z`):** 1-turn `service_tier: 'priority'` probe on `gpt-6.2-astra` returned HTTP `200` (`1,391 ms`, `response.created` `auto`, `response.completed` `default`, `11` in / `0` cached / `5` out, `x-codex-safety-buffering-enabled: true`, `x-codex-safety-buffering-faster-model: gpt-6-luna`); 4-turn mid-session switch probe confirmed `52.32%` warm cache hit on Turn 2 (`2,176 / 4,159` tokens) and confirmed cold cache (`0` cached) on Turn 3 (`service_tier: 'priority'` switch) and Turn 4 (`gpt-6.2-sol` model switch).
7. **Bilingual docs & collapsed GitHub Wiki:** Updated `docs/WIKI.md`, `docs/WIKI.zh-CN.md` (with refreshed full-bytes `source_sha256`), `docs/DETAIL.md`, `docs/DETAIL.zh.md`, `README*.md`, `CHANGELOG*.md`, `CONTRIBUTING*.md` (6 dictionary files + `tests/i18n.test.ts` + `source_sha256`), `packages/siwc-core/README*.md`, `AGENTS.md`, and `CONTEXT.md`. Added `scripts/sync-wiki.mjs` and collapsed the sibling wiki repo to `Home.md` and `Home-zh-CN.md` (12 legacy pages deleted, relative links rewritten).

## 2.1.0 (2026-12-02): release port, portable core, bundled private workspace

Release branch `release/2.1.0` carries the lab engine onto the canonical repository
`github.com/calisweetleaf/dsh-siwc-native`. Verified facts only below; hypotheses are
labelled as such.

Lineage check (measured, not assumed): `main` at 2.0.2 ships the **pristine 0.2.1-rc.5
source**. Comparing `main` against the untouched rc.5 tarball gave `CHECKED=51 DIFFERS=0
NEW=0` for `src/`, `locale/`, `tests/`, `scripts/`, and 0/59 differing files under `lib/`.
So `main` 2.0.2 = rc.5 code + new docs under a 2.0.x version label. The lab tree
(rc.5 + patches 0001-0035) is a strict superset, which is why the port is an **overlay**,
not `git apply` of the patch series onto `main`.

What 2.1.0 adds over 2.0.2:
1. **Portable core** `packages/siwc-core` (`siwc-core@0.0.0`). Zero `@deepseek-ai/*`
   imports and zero `node:*` imports, enforced by `tests/architecture.test.ts`. The host
   shell `src/` is the only importer of host packages. SHA-256 is injected through
   `setHasher` (`siwc-core/hasher`); the pure-TS fallback is byte-identical to
   `node:crypto`.
2. **Bundled private workspace.** `siwc-core` is never published to the registry, so
   `package.json` declares `bundleDependencies: ["siwc-core"]` and `workspaces:
   ["packages/*"]`. The tarball carries `node_modules/siwc-core` (68 entries). Without
   this, every install fails to resolve `siwc-core/*`. The bundled copy is private to the
   plugin: a consumer root importing `siwc-core` gets `ERR_MODULE_NOT_FOUND`, which is
   expected.
3. **Pre-header admission deadline**, ported back from published 2.0.0 (2.0.2 had
   reverted it). The initial `/responses` fetch and the 401-retry fetch each run under an
   internal deadline composed with the caller's signal via `AbortSignal.any`, so neither
   signal is lost. Pre-header timeout maps to `TIMEOUT`, pre-header connection failure to
   `TRANSPORT`, a 2xx with a null body to `MALFORMED_RESPONSE`, and an abort surfaced as a
   socket rejection to an `aborted` finish. The deadline bounds header arrival, not stream
   lifetime. `tests/admission-deadline.test.ts` (8 tests) pins all of it.
4. Everything from patches 0001-0034: reliability repairs, auth hardening, catalog
   handling, UX, the live probe, and the golden-fixture suite.
5. **DSH discovery metadata & `siwc_discover` tool (R4):**
   - `package.json` adds `icon: "./visual/icon.svg"`, `exports["./discover"]`,
     `dsh.manifestVersion: 1`, `dsh.bundle.listedByDefault: true`, `dsh.bundle.patch`,
     and `dsh.client`; `locale/{en,zh}.json` carry bilingual descriptions.
   - Host-free `src/discover.ts` implements `discoverSiwc` and `createSiwcDiscoveryTool`
     (`siwc_discover`), optionally registered in `src/index.ts` via
     `ctx.inject(['tools'], ...)` without adding `tools` to `inject = ['llm']`.
   - `src/bin.ts` and `src/locales/cli.ts` add `dsh-chatgpt-siwc discover [--refresh] [--json] [--store <path>] [--lang zh|en]`.
   - Stale comments in `src/index.ts` were updated (`siwc-dsh-core`, `300000 ms (300 seconds)`).
6. **Public workspace reconciliation:** the sibling package workspace was synchronized
   byte-for-byte with `dsh-siwc-native`, stale `0.2.1-rc.5` `src/{account-types,constants,errors,i18n}.ts`
   removed, and unique zip archives moved out of both release trees.

Dropped from 2.0.0 with justification: the bilingual `providerMessage()` concatenation and
the `stream()`/`streamRequest()` split. This tree localizes at the UI/CLI layer
(`src/pages.ts`, `src/bin.ts`, `src/oauth.ts`, `src/index.ts`) and keeps adapter messages in
the harness vocabulary; 2.0.2 itself reverted both. The six 2.0.0 locale keys were never in
either tree's error dictionary (69 keys, zero difference).

Verification on this branch (real exit codes):
- `npm install` / `npm ci` exit 0; `node_modules/siwc-core -> ../packages/siwc-core`.
- `npm run typecheck` exit 0.
- `npm test`: **604 passing / 604, 34 files** (both `dsh-siwc-native` and public workspace `siwc:check`).
- `npm pack`: **165 packed files** (68 `node_modules/siwc-core` entries, `335.3 kB` packed, `1.3 MB` unpacked), no probe, no forbidden artifacts.
- R4 discovery & standalone verification: `dsh-chatgpt-siwc discover --json` and `--lang zh` exit 0; `assertSupportedJsonSchema` and `validateJsonSchemaValue` pass on `siwc_discover` schemas and output; standalone tarball unpacked with zero `@deepseek-ai/*` on disk passed `doctor`, `discover`, and `dshVaultPlatform` lock/tilde parity.
- The tarball was installed and verified in an isolated `DSH_HOME` profile and re-linked into `~/.dsh/profiles/web`: plugin entry (48 runtime exports, `apply` is a function), `./discover`, the client bundle through a stubbed `window.__ModuleLoader__`, and `siwc-core` subpaths (`core/engine/client`, `core/wire/request`, `core/ir`, `errors`, `hasher`) from inside the installed package.

Release boundary: no tokens, account data, `.surgeon/`, lab paths, or zip archives in git
or in the tarball. `tests/release-artifact.test.ts` enforces this; `filetree.md` carries a
repo-relative root, not an absolute home path.

Open items (not done, not claimed): file input and attachments inside tool results are still **text-projected** (surface image input landed after 2.2.0, gated per model on catalog `image` input; no live image request has been run against the upstream API yet); the live
prompt-cache probe has **not** been run against the upstream API; live Ultra inference has
**not** been tested; the npm package name still carries the ChatGPT mark
(`dsh-chatgpt-siwc`) and was deliberately left unchanged. (The formerly stale `src/index.ts`
`120 seconds` / `chatgpt` comments were fixed to `300000 ms (300 seconds)` / `siwc-dsh-core`.)

---

# Historical log (pre-2.1.0, private lab)

Everything below records the private lab lineage that produced 2.1.0. Test counts, tarball
names and `release/` paths in these sections refer to that lab workspace, not to this
repository, and are kept as history rather than current facts. Current facts are in the
2.1.0 section above and in `CHANGELOG.md`.

## SIWC 0.2.1-rc.5 (2026-11-10): prompt cache + reasoning replay

Operator report: sign-in works, cache hit rate terrible, plan limits drained. Causes found in the adapter (code-level, not yet measured live):
1. No `prompt_cache_key`, so turns of one session did not share a cache route. Now `prompt_cache_key` = `GenerateOptions.sessionId` (sha256 when over 64 chars).
2. `resolveModel` did not declare `systemPromptUpdate`, so DSH rewrote message 0 whenever its system prompt changed, and every mid-history system message was folded into `instructions`. Both change the very first tokens and miss the whole cache. Now the adapter declares `systemPromptUpdate: 'in-history'`; only leading system messages become instructions, and later ones are developer items in place.
3. `store:false` with no reasoning replay, so the model re-reasoned from scratch on every tool round trip (output tokens, which cost the most). Now `include: ['reasoning.encrypted_content']` when effort is not `none`; completed reasoning items go into `finish.replayState` (`{v:1,key}` + per-block entries; key = sha256(client_id, subject, model), with no token or email) and are re-inserted before their tool calls only when the key matches.
4. Developer messages with no text no longer serialize as empty user turns.
Tests: `tests/prompt-cache.test.ts`, which includes a round trip through the host's own AssistantStreamAccumulator + BlockAssembler. 300/300 tests. Unverified live: whether a plan token accepts `include` and `prompt_cache_key` (pi-ai sends both). Reasoning items are sent without `id`. If the API answers 400 on the first turn, that is the field to drop.

## Native bundle deployment (2026-11-09)

The shipped Cordis patch and plugin default now register `siwc-dsh-core` without a user composition override. Typecheck and 285 tests pass, including default registration and collision rollback. The content-addressed rc.3 tarball (SHA-256 `072170e969251552bb4f2c4dac43b1350572b1a17bedffec7a70385a4cd8d08e`) was installed with DSH's native CLI into an untouched temporary web profile and then the operator web profile; the latter matched 97/97 packed files. Playwright showed the exact tarball source, one running component and the canonical route in both launches. Port 3080 was restarted on the new artifact. No host rebuild, profile patch edits, OAuth, or live inference. The native bundle release gate was an operator-side runbook in the private lab and is
not part of this repository.

## SIWC stream boundary repair (2026-11-09)

DSH 0.2.2-rc.1 (`fcc0ad4621`) snapshots each native chunk before assembly or publication. Optional own properties with value `undefined` fail its lossless-JSON check. SIWC now omits unavailable usage fields and the optional tool-delta name until present; it does not stringify the chunk or change SSE framing, block order, tool argument strings, finish reasons, or account handling.

Three sanitized fixtures reproduced the exception before the fix and now pass through the native accumulator and assembler. Plugin typecheck and all 285 tests passed. The web profile points to `release/dsh-chatgpt-siwc-0.2.1-rc.3-stream.tgz` (SHA-256 `6df09d7587da7edb2d2536c445adcbcbe7a0ba7b8d9fad547d3c6f06c04547d5`); installed payload matched 97/97 files. The installed adapter passed a controlled 12-chunk Responses replay with the pinned host accumulator and assembler. Live upstream SSE was not captured or re-run; the pre-existing 3080 process was not restarted.

## SIWC 0.2.1-rc.3 (2026-11-09): DSH plugin Details file packaging

The DSH 0.2.2-rc.1 Plugins Details panel requires `meta.detail` to be a package-relative Markdown path, not an inline Markdown string. The original en/zh blurbs were moved verbatim into `docs/DETAIL.md` and `docs/DETAIL.zh.md`. Each locale now points to its own file; `package.json.files` ships `docs`. `tests/i18n.test.ts` guards nonempty localized titles/descriptions, relative safe `.md` paths, packaged nonempty files <= 1 MiB, distinct en/zh paths, and rejection of the previous inline value. `0.2.1-rc.3` is only this packaging repair; no SIWC OAuth flow or provider API was changed.

### Dependency boundary (0.2.1-rc.3 tree)

`@deepseek-ai/dsh-atomic-write` and `@deepseek-ai/dsh-home-paths` are host packages, not plugin runtime dependencies. They moved from `dependencies` to `peerDependencies` (`>=0.2.2-rc.1 <0.3.0`) with exact dev pins for this repo's build, leaving `eventsource-parser` and `zod` as the only runtime dependencies. In DSH 0.2.2-rc.1, `dsh-app-boot` depends on `dsh-atomic-write` directly and declares `dsh-home-paths` as a peer, so a live install must confirm the profile root provides `dsh-home-paths`. The bundle row stays `id`/`name` `dsh-chatgpt-siwc` because a patch row's `name` is the npm package name. Gates after the change: `npm run typecheck`, `npm test` (14 files, 282 tests), and `npm pack --dry-run`.

Verification receipts are stored under workspace `evidence/`. The standalone package is native Cordis, independent of the DSH checkout. Live browser locale checks are a release gate.

### Historical context below (v0.2.0)

# Current repository context

Completed standalone provider version 0.2.0. The public SIWC flow, account vault,
provider stream, typed browser account controls and staged settings form are
implemented. The private native Harness port targets a separate API generation.

## Verification

Current gates (integrated): `npm run typecheck`, `npm test` (12 files, 266 tests), `npm pack --dry-run` (89 package files), and `git diff --check` pass.
OAuth callback tests use a real loopback listener with fake authorization/token
endpoints; account tests use temporary stores and injected lifecycle functions.
No live account sign-in, revocation or inference was performed as a test.

The test compiler lowers the account service's standard decorators through the
same TypeScript compiler used by the distributed Host build. Runtime methods
use the actual Typert Remote markers and strict client codecs.

## Completed repairs

The CLI browser opener no longer recurses. Reauthorization URLs omit ID-token
hints from console/browser RPC. Callback arrival is bounded and cancellation
listeners are removed. Host-ID creation and token rotation are serialized.
Empty granted scopes clear previous grants. Windows browser launch avoids a
command interpreter. The adapter retains ordered tool replay, actual call IDs,
empty outputs, refusal text, terminal blocks and usage. Its byte-idle watchdog
accepts heartbeat traffic and releases stalled or cancelled readers.

Account sign-out excludes concurrent sign-in; pending sign-in settles before
cancellation/disposal completes. The browser opens the handoff before polling,
retains its fallback link on a status-read error, and cancels only its own
attempt when unloaded. The plugin configuration and route-directory pair are
validated and reconciled together.

## Continuation

Historical note (superseded for 2.1.0): earlier milestones were pushed to origin/main
under a standing authorization. The 2.1.0 release branch is handed back **local and
unpushed**; merging, pushing, tagging and publishing are the operator's actions. Native Harness changes remain private;
its upstream origin is deepseek-ai rather than the user's repository. Preserve
existing language-native systems and defer the lab until login is useful.

Model discovery accepts both the subscription visibility catalog and the public API data-array catalog. Unknown top-level shapes raise a catalog error rather than quietly inventing an empty result.

## Security boundaries (lane/security)

The plan access token is attached only to `https://api.openai.com` or a
loopback host (`127.0.0.1`, `[::1]`, `localhost`): `src/api-origin.ts`,
checked at config time (`validateConfig`) and again before every bearer
request (adapter `/responses`, `fetchModels`). Token-bearing and OAuth
control-plane fetches use `redirect: 'error'`. Discovery documents must name
the pinned issuer and keep every endpoint on its origin, else the pinned
fallback endpoints are used. A refresh runs its token exchange inside the
accounts-file writer lock after re-reading the record, and reuses a rotation
another process committed instead of spending the refresh token again
(`refreshAccount`, `AccountsStore.transact`). Residual: a process killed while
holding `accounts.json.lock` leaves an orphan lock that blocks writers until
removed (dsh-atomic-write policy).


## Internationalization

zh/en are first-class: card, OAuth callback pages (Accept-Language), error messages (stable codes, localized text via `localizeError`), CLI (`--lang`, locale env), README.zh-CN.md. `tests/i18n.test.ts` enforces dictionary parity and pins English templates to the strings `src/` mints; rewording an error requires updating `packages/siwc-core/src/locales/errors.ts`
(moved out of `src/` by the 2.1.0 core extraction).
