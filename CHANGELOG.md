# Changelog

**English** | [简体中文](CHANGELOG.zh-CN.md)

All notable changes to `dsh-chatgpt-siwc`. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 2.3.0 — 2026-12-03

### Added

- **Image input, gated per model.** A surface image in a user message is now
  sent as an `input_image` `data:` URL, preceded by the host's
  `requestImageHandleText`, to any model whose catalog row discloses `image`
  input (`SERIALIZABLE_INPUT_MODALITIES` is now `['text', 'image']`). Bytes are
  read from the DSH attachment service (`readImageRequest`, falling back to
  `readImage`) at the route's `imageRequestTarget` (source dimensions, at most
  20 MiB encoded). Images ride only in user input items, after the top-level
  `instructions`, so the cached system prefix is untouched
  (`src/images.ts`, `src/serialize.ts`, `src/adapter.ts`, `src/index.ts`).
- **Validation before send:** PNG/JPEG/WEBP/GIF only, checked on the reference
  and by magic number on the returned bytes; at most 20 MiB per image; at most
  64 MiB of base64 image data per request, beyond which the request fails with
  `IMAGE_OFFLOAD_REQUIRED` so DSH offloads the oldest images and retries.
  Other failures are `UNSUPPORTED_CONTENT`; the attachment store's own error
  text (which may name a host path) is withheld, and image bytes are never
  logged or placed in an error message.

### Changed

- Models whose catalog does not disclose image input, offloaded images, files,
  and attachments inside tool results keep the host's text projection; a
  request with no image is byte-identical to 2.2.0 (all golden fixtures
  unchanged).
- `siwc_discover`: `surfaceImageInput: true`; `textOnlyInput` is `true` only
  when the known catalog has no image-disclosing model; each
  `models.items[]` row gains `imageInput`.

### Fixed

- Standalone CLI module boundary (`src/modalities.ts`): moved `SERIALIZABLE_INPUT_MODALITIES` into a zero-import leaf re-exported by `src/serialize.ts` so `lib/bin.js` and `lib/discover.js` execute cleanly inside `pnpm`-installed DSH profiles where `@deepseek-ai/*` peers are provided at runtime rather than materialized on disk.
- Restored the localized `catalogAccountChanged` refusal lost in 2.0.2
  (`cf9c5d7`): `AccountsStore.saveModels` throws
  `SiwcError.fromKey('catalogAccountChanged', 'CATALOG_ACCOUNT_CHANGED')` with
  the rc.3 EN/zh-CN text. The two usage-recording refusals get the same
  treatment (`USAGE_ACCOUNT_CHANGED`, `USAGE_WINDOW_ACCOUNT_CHANGED`); their
  callers still swallow them, so behavior is unchanged apart from the text.
- Cache evidence arithmetic: session B is 17,071,616 cached of 17,641,483 total
  = **96.8%** (was rounded up to 97%). The recorded 491,419 uncached does not
  reconcile (cached + uncached = 17,563,035, 78,448 short); the gap is
  unexplained and is now stated as such in README, Wiki, DETAIL and CONTEXT.
- `CONTEXT.md` claimed 2.2.0 reported `textOnlyInput: false` /
  `surfaceImageInput: true`; 2.2.0 actually reported the opposite. Corrected.

## 2.2.0 — 2026-12-02

2.2.0 adds Fast service tier (`serviceTier`) with catalog gating and one-shot
`400` fallback, shared merge-per-slug catalog persistence across all three
write paths, global `contextBudget` and per-model `modelOverrides` clamping,
`includeHiddenModels` with utility-slug exclusion, passive usage-window header
capture, the Settings Card catalog & telemetry panel, live DSH session
prompt-cache measurements (**96.8–98%**), Workstream C live `priority`/switch
probes, and a collapsed bilingual GitHub Wiki.

### Wire & Core (`siwc-core`)

- **Speed (`serviceTier`):** `SiwcRequest.serviceTier` (`'priority'`) emits
  `service_tier: 'priority'` in `buildResponsesRequest` only when explicitly
  requested and eligible; `'default'` omits `service_tier` completely for a
  zero-byte wire delta vs `2.1.0` (`packages/siwc-core/src/core/ir.ts`,
  `packages/siwc-core/src/core/wire/request.ts`, `src/serialize.ts`).
- **Shared catalog merge & budget helpers (`siwc-core/catalog`):**
  `mergeCatalogModels`, `filterVisibleCatalogModels`,
  `resolveEffectiveContextWindow`, and `UTILITY_MODEL_SLUGS`
  (`packages/siwc-core/src/catalog.ts`, `packages/siwc-core/package.json`).
  Thin `data[]` responses merge by `slug` onto prior rows without erasing
  capabilities, and local `unsupportedServiceTiers` survive refreshes. Wired into
  all three catalog-write paths: `SiwcClient.rebuildCatalog()`,
  `dsh-chatgpt-siwc models`, and `refreshDirect()`.
- **Safe RPC projection (`SafeCatalogModel` / `toSafeCatalogModel`):** strips
  `CatalogModel.raw` and `base_instructions` at the account-session boundary
  (`packages/siwc-core/src/account-types.ts`,
  `packages/siwc-core/src/core/account/session.ts`).

### Adapter, Config & Discovery

- **Catalog gating & one-shot `400 service_tier` fallback:** `src/adapter.ts`
  sends `service_tier: 'priority'` only when configured `'priority'`, disclosed
  in `CatalogModel.serviceTiers`, and not in `unsupportedServiceTiers`. On
  HTTP `400` naming `service_tier` (ordered cleanly after the `401` refresh
  retry), it drains the body, persists `'priority'` into
  `unsupportedServiceTiers` for that slug, drops `service_tier`, and retries
  once (`src/adapter.ts`).
- **Context budget & clamping:** adds `serviceTier`, `contextBudget`, and
  `includeHiddenModels` to `PluginConfig`, `Config`, `resolveConfig()`, and
  `validateConfig()`. Precedence is `modelOverrides[slug].contextWindow` >
  `contextBudget` > catalog `contextWindow`, always clamped
  `<= catalog.contextWindow`. `maxContextWindow` is recorded catalog metadata
  only and never exposed to the picker (`src/index.ts`, `src/adapter.ts`,
  `packages/siwc-core/src/core/engine/client.ts`).
- **Hidden models & offline discovery fallback:** `fetchModels()` (`src/oauth.ts`)
  retains non-`list` rows with `visibility` persisted (dropping only
  `supported_in_api === false`), plus `description`, per-effort
  `effortDescriptions`, `maxContextWindow`, and `serviceTiers`. Read-time
  `filterVisibleCatalogModels` hides `visibility: 'hide'` models by default and
  keeps `codex-auto-review` / `gpt-reserve` excluded unless in
  `modelOverrides`. `registerModelDiscovery` falls back to
  `adapter.cachedDiscoveryModels()` on network errors or timeouts
  (`src/index.ts`).
- **Passive usage-window header capture:** captures allowlisted non-secret
  `x-codex-primary-*`, `x-codex-secondary-*`, and `x-ratelimit-*` headers from
  `/v1/responses` responses into `lastUsageWindow` and
  `AccountsStore.recordUsageWindow()` (`src/adapter.ts`, `src/store.ts`).
- **`discover.ts` capabilities fix:** derives `textOnlyInput` and
  `surfaceImageInput` from `SERIALIZABLE_INPUT_MODALITIES` in `src/serialize.ts`
  (currently `textOnlyInput: true`, `surfaceImageInput: false`,
  `fileInput: false`, `toolResultAttachmentInput: false`) and applies read-time
  visibility filtering (`src/discover.ts`).

### Settings Card & Account RPC

- **Account RPC (`@Remote refreshCatalog()` & safe status):**
  `SiwcAccountController` (`src/account-controller.ts`) and strict `zod`
  client codecs (`src/client/account-remote.ts`) project `SafeCatalogModel[]`,
  `catalogUpdatedAt`, and `usageWindow`, and expose `refreshCatalog()` with HTTP
  `304` and empty-catalog guards.
- **Settings Card (`src/client/`):** adds `serviceTier` (with 2x Fast usage-burn
  note), `contextBudget`, `includeHiddenModels`, and validated `modelOverrides`
  JSON editor to `SiwcConfigForm`; adds **Cache Hit %**, account-scoped **Cached
  model catalog** table + **Refresh Catalog** button, and conditional **Observed
  usage window** panel (hidden when `null`) to `SiwcAccountPanel`.

### Live Measurements & Docs

- **Live DSH session prompt-cache measurements:** **98%** at `10,353,568`
  tokens and **96.8%** at `17,641,483` tokens (`17,071,616` cached; corrected
  from 97% — the recorded `491,419` uncached leaves `78,448` tokens of the
  total unexplained); same-task Codex CLI A/B is separate (`docs/WIKI.md`, `README.md`,
  `docs/DETAIL.md`).
- **Workstream C live probes (`scripts/probe-v220.mjs`, non-shipped):** 1-turn
  `service_tier: 'priority'` probe on `gpt-6.2-astra` returned HTTP `200`
  (`1,391 ms`, `response.created` `auto`, `response.completed` `default`,
  `x-codex-safety-buffering-enabled: true`,
  `x-codex-safety-buffering-faster-model: gpt-6-luna`); 4-turn mid-session
  switch probe confirmed `52.32%` warm hit on Turn 2 (`2,176 / 4,159` tokens)
  and cold cache (`0` cached) when switching `serviceTier` (Turn 3) or `model`
  (Turn 4).
- **Wiki collapse & bilingual sync:** collapsed `dsh-siwc-native.wiki` to
  `Home.md` + `Home-zh-CN.md` via `scripts/sync-wiki.mjs` (12 legacy pages
  removed, relative links rewritten), refreshed `source_sha256` in
  `docs/WIKI.zh-CN.md`, and added `CHANGELOG.zh-CN.md` to
  `tests/release-artifact.test.ts`.

## 2.1.0 — 2026-12-02 (Released: `v2.1.0`, npm `latest`)

2.1.0 is the released baseline (`v2.1.0` tag, npm `latest`) built from the `0.2.1-rc.5` engine line.
The `2.0.x` releases on npm shipped the rc.5 *source* under a 2.0 label; the
engine work below (35 patches) had never been published. This release ports that
finished tree onto `main`, extracts the host-free engine into a bundled
`siwc-core` package, and adds the one reliability behaviour from 2.0.0 that
2.0.2 had reverted.

Grouped by the phase the work landed in. Every claim carries a pointer.

### Reliability

- **Prompt-cache affinity is sent on the header, not just the body.** The
  `session-id` request header carries the same value as `prompt_cache_key`,
  because the backend pins cache affinity on the header
  (`packages/siwc-core/src/core/engine/client.ts`, `buildRequestInit`;
  `tests/prompt-cache.test.ts`).
- **The system prompt stops rewriting itself mid-conversation.**
  `systemPromptUpdate: 'in-history'`; only leading system messages become
  `instructions`, later ones stay in place as developer items
  (`src/adapter.ts`, `src/serialize.ts`; `tests/prompt-cache.test.ts`).
- **Encrypted reasoning is replayed instead of re-reasoned.**
  `include: ['reasoning.encrypted_content']` when effort is not `none`;
  completed reasoning items are re-inserted before their tool calls only when
  the replay key (account + model) matches (`src/serialize.ts`;
  `tests/prompt-cache.test.ts`).
- **Provider context-overflow failures map to the canonical host code**
  `CONTEXT_WINDOW_EXCEEDED` at admission, mid-stream, and from in-band wording
  (`tests/reliability.test.ts`).
- **A configured default effort the model does not support is omitted** rather
  than silently downgraded; an explicit per-request effort stays strict
  (`tests/reliability.test.ts`).
- **Stream idle watchdog** with a `300_000` ms fallback, honoring an explicit
  `streamIdleTimeoutMs` override and accepting heartbeat traffic
  (`src/adapter.ts`, `src/sse.ts`; `tests/reliability.test.ts`, `tests/sse.test.ts`).
- **Retry policy and retryable-code classification.** 5xx/408 map to retryable
  `SERVER`; a gated refresh surfaces `SERVER` with a `providerRetryAfterMs`
  hint; other statuses keep the canonical `HTTP_<status>` form
  (`src/adapter.ts`; `tests/reliability.test.ts`).
- **Prefix-cache fingerprint logger.** A stable fingerprint of the cached
  prefix plus the provider's reported `cached_tokens`, so a cache miss is
  observable instead of inferred (`src/prefix-fingerprint.ts`;
  `tests/prefix-fingerprint.test.ts`, 20 tests).
- **Pre-header admission deadline** (ported from published 2.0.0, which 2.0.2
  reverted). The wait for HTTP headers is bounded by the same budget as the
  idle watchdog. A pre-header failure is `TIMEOUT` (named, with the budget in
  ms) or `TRANSPORT`, and is **never retried** — a POST that never returned
  headers may already have spent plan usage. The one forced-refresh retry after
  a definite 401 stays. A 2xx with no body is now `MALFORMED_RESPONSE` instead
  of being routed through the non-2xx admission classifier, and an abort that
  reaches the stream read as a socket rejection finishes `ABORTED` instead of
  `TRANSPORT` (`src/adapter.ts`; `tests/admission-deadline.test.ts`, 8 tests).

### Auth hardening

- **Callback state and argv hardening** on the loopback sign-in path
  (`src/oauth.ts`; `tests/oauth.test.ts`, `tests/security.test.ts`).
- **The ID token is re-verified on refresh**, not only at first sign-in
  (`src/jwt.ts`, `src/oauth.ts`; `tests/jwt.test.ts`, `tests/oauth.test.ts`).
- **Terminal refresh codes end the retry loop.** `invalid_grant`,
  `invalid_token`, `invalid_refresh_token`, `token_expired`,
  `refresh_token_expired`, `refresh_token_invalidated`, `refresh_token_reused`
  require re-authentication rather than another exchange
  (`packages/siwc-core/src/errors.ts`, `REAUTHENTICATION_CODES` /
  `requiresReauthentication`; `tests/oauth.test.ts`).
- **`earliestRefreshAt` gating** prevents a refresh storm against a gated
  endpoint (`src/oauth.ts`; `tests/oauth.test.ts`).
- **A rotating refresh token is exchanged exactly once** across in-process
  callers, separate store instances, and separate OS processes; a failed
  exchange leaves the stored set intact (`src/store.ts`, `src/oauth.ts`;
  `tests/security.test.ts`, including a real cross-process test).
- **Token origin allow-list.** The bearer token only ever travels to
  `https://api.openai.com` or an exact loopback host; look-alike suffixes,
  userinfo tricks, trailing dots, non-default ports, plaintext to the public
  origin, and the Codex backend are all rejected with `INVALID_CONFIG`
  (`src/api-origin.ts`; `tests/security.test.ts`, 57 tests).
- **Plan usage is a grant, not an identity.** The granted
  `chatgpt.tokens.use.direct` scope is the usage gate; sign-in alone enables
  nothing (`src/oauth.ts`, `src/store.ts`).
- **Vault platform injection** keeps credential storage on the host's own
  platform mechanism (`src/platform-dsh.ts`; `tests/vault-platform.test.ts`).

### Model catalog

- **Live discovery, no static list.** `GET /v1/models` per account, cached
  locally with an offline fallback; efforts come from the catalog entry and
  are never invented (`src/oauth.ts`, `src/index.ts`; `tests/oauth.test.ts`).
- **Catalog TTL, ETag, and freshness** (`CATALOG_TTL_MS = 5 * 60 * 1000`), so a
  stale index is revalidated instead of trusted
  (`packages/siwc-core/src/constants.ts`, `src/oauth.ts`; `tests/oauth.test.ts`).
- **Raw catalog rows are retained** for capacity and visibility decisions
  (`src/oauth.ts`; `tests/oauth.test.ts`).
- **Per-model overrides** for context window and advertised efforts
  (`src/index.ts`, `modelOverrides`; `tests/plugin.test.ts`).
- **Quota, empty-response, and medium classification** map provider wording to
  the host taxonomy (`QUOTA`, `RATE_LIMIT`, `SERVER`) without guessing
  (`src/adapter.ts`; `tests/reliability.test.ts`).

### UX

- **Thinking smoother** — reasoning deltas are smoothed for display without
  altering the underlying content (`packages/siwc-core/src/thinking.ts`;
  `tests/thinking.test.ts`, 14 tests).
- **Local spend meter** — per-account usage totals (requests, input, cache
  read, output, reasoning tokens) kept locally, never sent anywhere
  (`packages/siwc-core/src/account-types.ts`, `UsageTotals`;
  `tests/account-controller.test.ts`).
- **Settings card and account panel** render recognized attempt failures in
  the current locale with a retry, and wait for a pending sign-in start to
  cancel before unmounting (`src/client/`; `tests/card-form.test.ts`,
  `tests/account-panel.test.ts`, `tests/release-boundaries.test.ts`).
- **Bilingual CLI, doctor, and discover output** — `--lang zh|en`, else
  `LC_ALL` → `LC_MESSAGES` → `LANG` (`src/i18n.ts` relocated to
  `packages/siwc-core/src/i18n.ts`, CLI copy in `src/locales/cli.ts`;
  `tests/i18n.test.ts`).
- **Attachment projection is host policy.** Image and file blocks are
  projected to text by the host mapper, and the refusal for anything the route
  cannot carry stays explicit (`src/serialize.ts`;
  `tests/unsupported-content.test.ts`).

### Discovery & plugin readiness

- **Package & DSH discovery metadata** (`package.json`, `locale/en.json`,
  `locale/zh.json`, `visual/icon.svg`): added `icon: "./visual/icon.svg"`,
  `exports["./discover"]`, `dsh.manifestVersion: 1`,
  `dsh.bundle.listedByDefault: true`, `dsh.bundle.patch`, `dsh.client`, and
  bilingual plugin descriptions pointing to `docs/DETAIL.md` /
  `docs/DETAIL.zh.md`.
- **`siwc_discover` DSH tool** (`src/discover.ts`, wired optionally in
  `src/index.ts` via `ctx.inject(['tools'], ...)` while keeping
  `inject = ['llm']` unchanged): host-free, token-free, and PII-free
  inspection of plugin identity, auth/plan readiness, cached or live models,
  wire capabilities, and callback diagnostics (`action`, `refresh`, `lang`;
  concurrency-safe whenever `refresh !== true`), exported via `dsh-chatgpt-siwc`
  and `dsh-chatgpt-siwc/discover` (`discoverSiwc`, `createSiwcDiscoveryTool`,
  `SIWC_DISCOVERY_TOOL_NAME`, `SIWC_DISCOVERY_PARAMETERS_SCHEMA`,
  `SIWC_DISCOVERY_OUTPUT_SCHEMA`).
- **CLI `discover` command** (`src/bin.ts`, `src/locales/cli.ts`):
  `dsh-chatgpt-siwc discover [--refresh] [--json] [--store <path>] [--lang zh|en]`.
- **Stale `src/index.ts` comments reconciled**: route comments updated to
  `siwc-dsh-core` and `streamIdleTimeoutMs` doc comments updated to
  `300000 ms (300 seconds)` (`src/index.ts`).

### Live probe

- **Operator-gated wire probe** (`src/probe.ts`, `scripts/probe-wire.mjs`;
  `tests/probe.test.ts`, 19 tests). Captures response headers and unknown SSE
  events raw and redacted. **The probe is excluded from the published
  tarball** (`package.json` `files` negations, enforced by
  `tests/package-metadata.test.ts`), and no live run has been performed — that
  requires the operator present and an explicit go.

### Core extraction (`siwc-core`)

The engine is now a separate workspace package, `packages/siwc-core`, with
**zero host imports and zero `node:*` imports**. The host shell wires the real
platform mechanisms in **by reference** rather than the core reimplementing
them.

- **Import-boundary test** with an empty core allowlist and a named,
  shrink-only host allowlist (`tests/architecture.test.ts`,
  `tests/architecture-walker.ts`).
- **Golden fixtures** pin the wire bytes and stream chunks — 40 fixtures, all
  byte-identical across the extraction (`tests/golden-capture.test.ts`).
- **Semantic request IR** (`core/ir.ts`) and the **Responses wire builder**
  (`core/wire/request.ts`, `buildResponsesRequest`) — the plan contract is
  enforced by omission in one place.
- **Stable stream-event model** (`core/stream/events.ts`) and the
  **Responses SSE translator** (`core/stream/translator.ts`).
- **Engine client** (`core/engine/client.ts`, `SiwcClient`) and **account
  session** (`core/account/session.ts`).
- **Error/i18n closure** (`errors.ts`, `i18n.ts`, `locales/errors.ts`) and the
  **account/store/oauth contract types** moved out of the host shell; the host
  copies were deleted, not shimmed.
- **Portable hasher** (`hasher.ts`): a dependency-free pure-TS SHA-256 that is
  byte-identical to `node:crypto`, injectable via `setHasher`
  (`tests/core-hasher.test.ts`).
- **Inline image carriage in the core.** `SiwcInlineImage`
  (`{ mediaType, base64 }`) renders to an `input_image` content part in its
  exact position among text and tool outputs. The refusal guard *narrows*
  rather than disappearing: a bare image reference, a file part, an attachment
  inside a tool result, and an attachment on a `tool` item are all still
  refused with the same code and message. The core does no I/O and holds no
  store (`tests/core-image-carriage.test.ts`, 16 tests). **The host mapper does
  not yet hydrate these bytes, so 2.1.0 remains text-only on the wire.**

### Packaging and release

- **Version 2.1.0.** npm `latest` is 2.0.2, so a lower version could not
  publish as `latest`.
- **`siwc-core` is bundled.** It is a private workspace package and is not on
  npm, so `bundleDependencies: ["siwc-core"]` ships `node_modules/siwc-core`
  inside the tarball; without it every install would fail at import time
  (enforced by `tests/package-metadata.test.ts`).
- **Only the plugin is publishable.** `packages/siwc-core/package.json` is now
  `private: true`, so the internal engine can never be published as a second
  public product. The shipped product remains `dsh-chatgpt-siwc`, with one
  Cordis row (`id`/`name` `dsh-chatgpt-siwc`, provider `siwc-dsh-core`) and one
  `bin`. Bundling a private workspace was verified to still pack all 68 core
  entries.
- **Canonical repository URLs.** `homepage`, `repository`, and `bugs` now point
  at `calisweetleaf/dsh-siwc-native` (they previously pointed at the misspelled
  `dsh-chatgpt-swic`). The package name and `bin` are unchanged.
- **Release boundary enforced by test.** No private laboratory path, edit
  journal, archive, or patch directory in the shipped tree
  (`tests/release-artifact.test.ts`).
- **`engines` unchanged**: Node `^22.19.0 || >=24.0.0`, DSH
  `>=0.2.2-rc.1 <0.3.0`.

### Docs

- README, `docs/DETAIL*`, `docs/WIKI*`, and this changelog are paired EN /
  zh-CN with matching section structure.
- The GitHub wiki (`dsh-siwc-native.wiki.git`) carries paired pages for Home,
  Install, Sign-in, Models & Overrides, Caching, Troubleshooting, and
  Changelog.

### Verified

Local run on branch `release/2.1.0`, Node 24.22.1, 2026-12-02:

| Gate | Result |
| --- | --- |
| `npm ci` | exit 0 |
| `npm run typecheck` | exit 0 (core + server + client) |
| `npm test` | 604 / 604 pass, 34 files |
| Discovery & schema checks (R4) | `npm run build` exit 0; `dsh-chatgpt-siwc discover --json` / `--lang zh` exit 0; DSH `assertSupportedJsonSchema` & `validateJsonSchemaValue` pass; `tests/discovery.test.ts` (10 tests) + `tests/package-metadata.test.ts` (6 tests) + `tests/plugin.test.ts` (12 tests) + `tests/i18n.test.ts` (123 tests) pass |
| `npm pack` | 165 files (68 under `node_modules/siwc-core`, no probe); `335.3 kB` packed, `1.3 MB` unpacked |
| Installed-tarball import | plugin entry, browser bundle, `dsh-chatgpt-siwc/discover`, and six `siwc-core` subpaths all import; standalone `DSH_HOME` qualification passes |
| `npm publish --dry-run` | exit 0 |

### Known limits and open items

- **Image and file input is still text-only on the wire.** The core can carry
  resolved inline image bytes; the host mapper does not yet hydrate them.
- **The live cache probe has not been run.** The prompt-cache hit rate of this
  plugin is unmeasured; the independent Kogen bench evidence is cited in
  `docs/WIKI.md` and is not a measurement of this build.
- **Live Ultra inference has not been tested.**
- **The package name still carries the ChatGPT mark** (`dsh-chatgpt-siwc`).
  Renaming it is a separate, operator-gated decision; it is unchanged here.
- `store: false` means the full history is re-sent every request; the cache is
  what makes that affordable.

## 2.0.2 — 2026-11-11

- Cache-affinity and reasoning fixes on the 2.0.x label.
- Reverted the 2.0.0 adapter additions: bilingual `providerMessage()`, the
  `stream()` / `streamRequest()` split, the pre-header admission deadline, and
  the `SIWC_RESPONSE_HEADER_TIMEOUT` / `SIWC_RESPONSE_TRANSPORT` /
  `SIWC_RESPONSE_NO_BODY` codes with their six locale keys.
- Added `tests/prompt-cache.test.ts`, `tests/unsupported-content.test.ts`,
  `tests/bundle-identity.test.ts`, `tests/package-metadata.test.ts`.

## 2.0.1 — 2026-11-10

- Published to npm. Does not contain the rc.5 engine line.

## 2.0.0 — 2026-11-10

- Published to npm. Added the pre-header admission deadline and bilingual
  provider messages (both reverted in 2.0.2; the deadline is ported forward in
  2.1.0).

## v0.2.1-rc.3 — 2026-11-09

- Details-panel packaging repair (`meta.detail` as a file path).
- The native picker showed Ultra for GPT-6.1 Terra. Live Ultra inference was
  not tested.

## v1.0.0 — 2026-11-08

- Official public release.