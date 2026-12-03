<!--
wiki:
  project: dsh-chatgpt-siwc
  repo: calisweetleaf/dsh-siwc-native
  lang: en                      # canonical source language; translations point back here
  source_commit: e1b88ea        # main at v2.1.0; 2.2.0 prepared on top of v2.1.0
  updated: 2026-12-02
  translations:
    zh-CN: WIKI.zh-CN.md        # each translation stores the full-bytes sha256 of this file in its own header
  publish_as: Home.md           # name inside calisweetleaf/dsh-siwc-native.wiki.git (zh-CN -> Home-zh-CN.md); sync rewrites WIKI*.md and ../ links
  release_note: 2.1.0 is released (tagged v2.1.0, npm latest). 2.2.0 adds serviceTier, contextBudget, modelOverrides clamping, includeHiddenModels, shared mergeCatalogModels, settings-card catalog & usage-window panels, passive usage-window header capture, and live DSH session + priority/switch probe measurements.
Rules: every number, benchmark, and capability claim carries an evidence pointer
(file:line, test name, run id, or release asset). No pointer, no claim. Delete any
section that does not answer a reader question for this repo.
-->

# dsh-chatgpt-siwc

**English** | [简体中文](WIKI.zh-CN.md)

A DeepSeek Harness (DSH) plugin that serves model calls from your own ChatGPT Plus/Pro plan through the official Sign in with ChatGPT (SIWC) flow: dynamic OAuth registration, then the public Responses API with the issued OAuth access token. It is for DSH users who want their ChatGPT subscription — not an API key, not a Codex login — as a provider inside the harness. The one thing it does that its neighbours do not: it treats the plan route as a contract to be enforced in code, not a vibe — live model discovery with merge-per-slug capability retention, per-model efforts taken from the catalog, and deterministic prompt-cache behaviour (a `session-id` header carrying the same value as `prompt_cache_key`, a system prompt that stops rewriting itself mid-conversation, and encrypted reasoning replayed instead of re-reasoned) achieving **96.8–98% cache hit rates in live DSH sessions**.

| | |
| --- | --- |
| Status | 2.2.0 prepared for release (2026-12-02), building on released 2.1.0 (`v2.1.0`); see Status and roadmap |
| Language / runtime | TypeScript, Node `^22.19.0 \|\| >=24.0.0`, DSH host `>=0.2.2-rc.1 <0.3.0` (`package.json`) |
| License | MIT |
| Latest release | [v2.1.0](https://github.com/calisweetleaf/dsh-siwc-native/releases/tag/v2.1.0); 2.2.0 is the prepared successor |
| npm | [dsh-chatgpt-siwc](https://www.npmjs.com/package/dsh-chatgpt-siwc) — `latest` is `2.1.0` (bundled `siwc-core`); `2.2.0` prepared |
| Repo | [calisweetleaf/dsh-siwc-native](https://github.com/calisweetleaf/dsh-siwc-native) |

## Contents

This list routes you to the section that answers your question.

1. [Why it exists](#why-it-exists)
2. [How it works](#how-it-works)
3. [Components](#components)
4. [Install](#install)
5. [Use](#use)
6. [Configuration](#configuration)
7. [Results and evidence](#results-and-evidence)
8. [API reference](#api-reference)
9. [Status and roadmap](#status-and-roadmap)
10. [Contributing](#contributing)
11. [Changelog](#changelog)
12. [License and citation](#license-and-citation)
13. [Glossary](#glossary)

## Why it exists

DSH is a harness, not a model provider. To use ChatGPT models inside it you need a provider that speaks the harness's LLM contract on one side and OpenAI's API on the other — using the account the user already pays for. The official SIWC flow exists for exactly this (dynamic OAuth registration, then the public Responses API), but the obvious ways to wire it up all cut corners that cost the user money or correctness.

The failure modes this plugin is built against, precisely:

| Problem | Usual approach | What dsh-chatgpt-siwc does instead | Evidence |
| --- | --- | --- | --- |
| The plan route silently burns tokens | Send `prompt_cache_key` in the body and assume the backend routes on it | Sends the same value as a `session-id` request header too, because the backend pins cache affinity on the header, not the body key | `packages/siwc-core/src/core/engine/client.ts` (`buildRequestInit`); `tests/prompt-cache.test.ts`; live DSH sessions: **98%** at 10,353,568 tokens and **96.8%** at 17,641,483 tokens |
| The system prompt rewrites itself every turn, nuking the cache | Fold every system message into `instructions` | Declares `systemPromptUpdate: 'in-history'`; only leading system messages become `instructions`, later ones stay in place as developer items | `src/adapter.ts` (`resolveModel`); `src/serialize.ts`; `tests/prompt-cache.test.ts` ("keeps a mid-conversation system prompt in place instead of rewriting instructions") |
| The model re-reasons from scratch on every tool round trip | `store: false` with no replay | Asks for `reasoning.encrypted_content` and replays completed reasoning items before their tool calls, keyed to the account + model | `src/serialize.ts` (`replayKey`, `replayBlocksFor`); `tests/prompt-cache.test.ts` ("round-trips encrypted reasoning through the host assembler and replays it before the tool call") |
| Static model lists go stale; thin refreshes erase capabilities | Hardcode models/efforts or overwrite catalog on refresh | Live `GET /v1/models` merged per slug (`mergeCatalogModels`), preserving capabilities and local `unsupportedServiceTiers`, with offline fallback and read-time visibility/utility filtering | `packages/siwc-core/src/catalog.ts`; `src/oauth.ts` (`fetchModels`); `src/index.ts` (`registerModelDiscovery`) |
| Sign-in is not authorization | Treat a successful login as permission to spend | The granted `chatgpt.tokens.use.direct` scope is the usage gate; sign-in alone enables nothing | `src/oauth.ts`; `src/store.ts`; `README.md` ("Boundaries") |
| Other plugins borrow Codex auth or pool tokens | `~/.codex/auth.json`, shared-token services, sub2api | SIWC public flow only; one account's client id only ever travels with that account's tokens; no pooling, no Codex endpoints | `src/oauth.ts`; `src/api-origin.ts`; `README.md` ("Boundaries") |

## How it works

```text
DSH loop -> adapter.stream() -> serializeRequest() -> POST /v1/responses (store:false, stream:true)
  -> SSE stream -> adapter translates chunks -> harness chunks (text / reasoning / tool calls / usage)
  -> next turn replays history + encrypted reasoning, same session-id header
```

```mermaid
flowchart LR
    Loop[DSH loop] --> Adapter[ChatGptSiwcAdapter]
    Adapter --> Ser[serializeRequest]
    Ser --> API[POST /v1/responses]
    API --> SSE[SSE stream]
    SSE --> Adapter
    Adapter --> Loop
```

### Core idea

The core wire builder (`siwc-core`) enforces the plan-usage contract **by omission**: the request carries only what the plan route allows, and anything the route forbids is never sent — not sanitised, not defaulted, just absent. In `2.2.0`, `service_tier` follows the same rule: when `serviceTier` resolves to `'default'` (or when `'priority'` is unsupported for the selected model), `service_tier` is completely omitted from the wire JSON body (zero-byte wire delta vs `2.1.0`). Four mechanisms keep the cache deterministic:

```text
prompt_cache_key = sessionId                     (sha256 when longer than 64 chars)
session-id header  = prompt_cache_key            (same value; the backend routes affinity on the header)
replay key         = sha256(client_id, subject, model)[:32]
instructions       = leading system messages only (later ones become in-place developer items)
```

Where:

- `sessionId`: the harness session id for this conversation (`GenerateOptions.sessionId`). One session, one cache route.
- `prompt_cache_key`: the Responses body field carrying that id. Alone it does nothing for affinity — the Kogen benchmark shows 0.00 cached with the body key only.
- `session-id`: the HTTP header carrying the same value. This is what the backend routes on.
- `replay key`: the identity a stored reasoning item must match before it is replayed — account + model, never a token or email.
- `in-history`: the `systemPromptUpdate` declaration that tells DSH to append a changed system prompt in history instead of rewriting message 0, which would invalidate the whole cached prefix.

Nothing from the model catalog, `serviceTier`, `contextBudget`, `modelOverrides`, `includeHiddenModels`, or usage telemetry ever enters `instructions` or `input`.

The sign-in half is a separate path from the model-call half. Sign-in is interactive OAuth (dynamic registration, PKCE, loopback callback, JWKS-verified ID token, refresh under a cross-process lock); model calls never touch the sign-in flow, they just use the stored account's access token.

## Components

### Portable engine — `packages/siwc-core`

- **Purpose:** The host-free half of the plugin: the semantic request IR, the stable stream-event model and Responses SSE translator, the thinking smoother, the error/i18n closure, the account/store/oauth type contracts, catalog merge/filtering helpers (`siwc-core/catalog`), the engine client and account session, and the Responses wire builder.
- **Lives in:** `packages/siwc-core/src/` (published as the private workspace package `siwc-core`, bundled into the plugin tarball).
- **Inputs / outputs:** Plain TypeScript values in → plain TypeScript values out. No harness types, no Node built-ins, no I/O.
- **Key behaviour:**
  - **Zero host imports and zero `node:*` imports**, enforced by `tests/architecture.test.ts` against an empty allowlist.
  - The host injects the real platform mechanisms **by reference** (store/oauth functions, `dsh-llm` error predicates, the `node:crypto` hasher) instead of the core reimplementing them.
  - A dependency-free pure-TS SHA-256 default is byte-identical to `node:crypto` (`tests/core-hasher.test.ts`), so `prompt_cache_key` and the replay key are stable across runtimes.
  - `siwc-core/catalog` provides `mergeCatalogModels`, `filterVisibleCatalogModels`, `resolveEffectiveContextWindow`, and `UTILITY_MODEL_SLUGS`, plus `toSafeCatalogModel` in `siwc-core/account-types` so `CatalogModel.raw` / `base_instructions` never cross RPC boundaries.
  - Golden fixtures pin the wire bytes and stream chunks (`tests/golden-capture.test.ts`, 40 fixtures), keeping `'default'` requests byte-identical across releases.

### Adapter — `src/adapter.ts`

- **Purpose:** The harness `LlmAdapter`: dispatches Responses requests, enforces `serviceTier` capability gating and fallback, captures passive usage-window headers, and translates the SSE stream into harness chunks.
- **Lives in:** `src/adapter.ts` (`ChatGptSiwcAdapter`)
- **Inputs / outputs:** `GenerateOptions` in → async stream of harness chunks (text, reasoning, tool calls, usage) out; errors as `LlmError`.
- **Key behaviour:**
  - Sends the `session-id` header equal to `prompt_cache_key` when a session id exists; sends none without one (`tests/prompt-cache.test.ts`).
  - **Speed (`serviceTier`):** Sends `service_tier: 'priority'` only when configured to `'priority'` **and** the model's cached `serviceTiers` includes `'priority'` **and** `'priority'` is not in `unsupportedServiceTiers`. On HTTP `400` naming `service_tier` (ordered cleanly after the `401` token-refresh retry), drains the body, persists `'priority'` into `unsupportedServiceTiers` for that slug, drops `service_tier`, and retries once.
  - **Context budget & rich metadata:** `listModels()` and `resolveModel()` pass `description`, per-effort `effortDescriptions`, and clamped `context.contextWindow` (`modelOverrides[slug].contextWindow` > `contextBudget` > catalog `contextWindow`, never exceeding disclosed catalog `contextWindow`; `maxContextWindow` is recorded catalog metadata only and never exposed in the picker).
  - **Passive usage-window headers:** Inspects `x-codex-primary-*`, `x-codex-secondary-*`, and `x-ratelimit-*` headers on `/v1/responses` responses (excluding secret-shaped values and `x-codex-turn-state`) into `lastUsageWindow` and `store.recordUsageWindow()`.
  - Omits unavailable usage fields (conditional spreads) — the host's stream accumulator rejects own properties containing `undefined` (`mapUsage`).
  - Preserves the selected reasoning effort exactly; an unsupported explicit effort fails upstream (`UNSUPPORTED_REASONING_EFFORT`), while an unsupported configured default is omitted.
  - Bounds the wait for HTTP headers with the same budget as the stream idle watchdog. A pre-header failure is `TIMEOUT` (named, with the budget) or `TRANSPORT`, and is **never retried** — a POST that never returned headers may already have spent plan usage (`tests/admission-deadline.test.ts`).

```ts
...(body.prompt_cache_key !== undefined ? { 'session-id': body.prompt_cache_key } : {}),
```

### Serializer — `src/serialize.ts`

- **Purpose:** Builds the `POST /v1/responses` wire body and enforces the plan contract by omission.
- **Lives in:** `src/serialize.ts` (`serializeRequest`, `promptCacheKey`, `replayKey`) over the core wire builder `siwc-core/core/wire/request` (`buildResponsesRequest`)
- **Inputs / outputs:** `GenerateOptions` + `{ reasoningEffort?, reasoningSummary?, replayKey?, serviceTier? }` in → `ResponsesRequest` out.
- **Key behaviour:**
  - Always `store: false`, `stream: true`. Never sends `max_output_tokens`, `temperature`, `top_p`, `prompt_cache_retention`, `truncation`, `metadata`, `user`.
  - Leading system messages become `instructions`; later ones become in-place developer items.
  - Reasoning replay: `include: ['reasoning.encrypted_content']` when effort is not `none`; completed reasoning items re-inserted before their tool calls only when the replay key matches.
  - **Image & file input:** `siwc-core/core/wire/request` (`buildResponsesRequest`) renders resolved surface `input_image` `data:` URLs (`SiwcInlineImage`) in their exact position and refuses bare image references, files, and attachments inside tool results (`UNSUPPORTED_CONTENT`, `tests/core-image-carriage.test.ts`). The DSH host mapper (`src/serialize.ts`) declares `SERIALIZABLE_INPUT_MODALITIES = ['text', 'image']`; for a model whose catalog row discloses `image` input the adapter reads each surface user image from the host attachment service (`readImageRequest`, fallback `readImage`; `src/images.ts`), validates PNG/JPEG/WEBP/GIF by magic number, caps one image at 20 MiB and a request at 64 MiB of base64 (over budget → `IMAGE_OFFLOAD_REQUIRED`), and serializes host handle text + `input_image`. Other models, offloaded images, files, and tool-result attachments keep the host's text (`textOnlyImageText` / `offloadedImageText` / `fileHandleText`; `tests/image-input.test.ts`, `tests/unsupported-content.test.ts`).

```ts
serializeRequest(options, { reasoningEffort: 'high' })
// -> { model, instructions, input, tools?, reasoning: { effort: 'high', summary: 'auto' },
//      include: ['reasoning.encrypted_content'], prompt_cache_key, store: false, stream: true }
```

### OAuth and accounts — `src/oauth.ts`, `src/jwt.ts`, `src/store.ts`

- **Purpose:** SIWC discovery, dynamic registration, PKCE, callback, token refresh, catalog parsing, and account persistence.
- **Lives in:** `src/oauth.ts` (`login`, `refreshAccount`, `fetchModels`, `modelCatalogEndpoint`), `src/jwt.ts`, `src/store.ts` (`AccountsStore`)
- **Inputs / outputs:** OIDC discovery document + user approval in → account record (client id, tokens, granted scopes, merged model index, optional `usageWindow`) in `chatgpt-siwc/accounts.json` (`0600`, directory `0700`) + non-secret `host.json`.
- **Key behaviour:**
  - Dynamic registration starts with `client_id=dynamic_agent_client` and the host's stable `ext_agent_host_id`; the issued `oaiapp_…` client id is saved before the code exchange, so a retry reconnects the same app instead of registering another one.
  - Code exchange at the token endpoint with `resource=https://api.openai.com/v1`, no client secret; ID-token verification by JWKS, issuer, audience, nonce.
  - Refresh runs inside the accounts-file writer lock after re-reading the record, and reuses a rotation another process committed instead of spending the refresh token again.
  - `fetchModels()` drops entries only when `supported_in_api === false`, retaining `visibility`, `description`, `effortDescriptions`, `maxContextWindow` (recorded fact only), and `serviceTiers`. All three catalog-write paths (`SiwcClient.rebuildCatalog()`, `dsh-chatgpt-siwc models`, `refreshDirect()`) merge incoming rows per slug via `mergeCatalogModels`.
  - The plan token is attached only to `https://api.openai.com` or a loopback host (`src/api-origin.ts`), checked at config time and before every bearer request.

### Model discovery — `src/oauth.ts` + `src/index.ts`

- **Purpose:** The picker shows what the account can actually use, live, with no static list.
- **Lives in:** `src/oauth.ts` (`fetchModels`), `src/index.ts` (`registerModelDiscovery`)
- **Inputs / outputs:** Plan token + endpoint in → filtered catalog of `{ id, name, contextWindow?, inputModalities }` out, cached per account, falling back cleanly to `adapter.cachedDiscoveryModels()` on network errors or timeouts.
- **Key behaviour:**
  - Accepts both catalog shapes (subscription visibility catalog and public API data-array catalog); unknown shapes raise a catalog error rather than inventing an empty result.
  - Read-time visibility filtering (`filterVisibleCatalogModels`) hides `visibility: 'hide'` models by default; when `includeHiddenModels: true`, hidden chat models appear while non-chat utility slugs (`codex-auto-review`, `gpt-reserve`) remain excluded unless listed in `modelOverrides`.
  - `ultra` appears only when a model advertises it — verified in the UI for GPT-6.1 Terra (see Results and evidence). Live Ultra inference has not been tested.

### Discovery & CLI — `src/discover.ts`, `src/bin.ts`, `src/doctor.ts`

- **Purpose:** Plugin readiness, sign-in, model index, and diagnostics outside the model-call path — both for humans via CLI and for DSH via the `siwc_discover` tool. Token-free and email/PII-free by design.
- **Lives in:** `src/discover.ts` (`discoverSiwc`, `createSiwcDiscoveryTool`, `SIWC_DISCOVERY_TOOL_NAME`), `src/bin.ts`, `src/doctor.ts`
- **Inputs / outputs:** Commands or tool args (`action`, `refresh`, `lang`) in → human text or structured JSON (`plugin`, `auth`, `models`, `capabilities`, `diagnostics`, `summary`) out; no command or tool output prints a token.
- **Key behaviour:**
  - `login [--no-browser] [--new]`, `doctor`, `discover [--refresh] [--json]`, `status`, `models`, `logout [--purge]`, `help`.
  - `capabilities` derives `textOnlyInput` and `surfaceImageInput` from `SERIALIZABLE_INPUT_MODALITIES` and the catalog: `surfaceImageInput: true`; `textOnlyInput: true` only when the known catalog has no image-disclosing model; `fileInput: false`, `toolResultAttachmentInput: false`. Each `models.items[]` row carries `imageInput`.
  - `siwc_discover` is registered optionally via `ctx.inject(['tools'], ...)` in `src/index.ts` (keeping `inject = ['llm']` unchanged so `tools` absence never blocks plugin load); `isConcurrencySafe` is `true` whenever `refresh !== true`.
  - `src/discover.ts` has zero `@deepseek-ai/*`, `react`, or `dsh-*` imports so `HOST_ALLOWLIST` in `tests/architecture.test.ts` stays unchanged.
  - Human output is English or Simplified Chinese (`--lang zh|en`, else `LC_ALL` → `LC_MESSAGES` → `LANG`); JSON, error codes, model slugs and URLs are never translated.

```bash
dsh-chatgpt-siwc doctor
dsh-chatgpt-siwc discover --json
dsh-chatgpt-siwc status --lang zh
```

### Settings card (browser half) — `src/client/`, `locale/`

- **Purpose:** The plugin's card in the DSH web client: staged settings (`serviceTier`, `contextBudget`, `includeHiddenModels`, `modelOverrides`, plus route/effort/store settings), connection state, plan access, cached catalog table, cache-hit telemetry, and passive usage-window readout.
- **Lives in:** `src/client/` (`card.tsx`, `card-form.ts`, `controller.ts`, `account-controller.ts`, `account-remote.ts`, `locales.ts`), `package.json` (`icon`, `dsh`), `locale/en.json`, `locale/zh.json`, `docs/DETAIL.md`, `docs/DETAIL.zh.md`
- **Inputs / outputs:** Host locale + `siwcAccount` Typert remote in → rendered card out; the remote uses strict `zod` codecs and projects `SafeCatalogModel[]` without `raw` or `base_instructions`.
- **Key behaviour:**
  - `SiwcConfigForm` exposes `serviceTier` (with a 2x plan-usage burn warning on `'priority'`), `contextBudget`, `includeHiddenModels`, and `modelOverrides` JSON validation.
  - `SiwcAccountPanel` displays local **Cache Hit %** (`cacheReadTokens / (inputTokens + cacheReadTokens)`), an account-scoped **Cached model catalog** table with **Refresh Catalog** (`@Remote refreshCatalog()`), and an **Observed usage window** block (hidden when `usageWindow` is `null`).
  - `zh` and `en` dictionaries carry identical key sets (type-enforced); the card renders errors through the active host locale.
  - `package.json` declares `icon: "./visual/icon.svg"`, `dsh.manifestVersion: 1`, `dsh.bundle.listedByDefault: true`, `dsh.bundle.patch`, `dsh.client`, and `exports["./discover"]` for plugin-manager discovery.
  - Each locale's `meta.detail` points to a packaged Markdown document (`docs/DETAIL.md` / `docs/DETAIL.zh.md`) — required by the DSH Plugins Details panel.

## Install

**Prerequisites:** Node `^22.19.0 || >=24.0.0`, DeepSeek Harness `>=0.2.2-rc.1 <0.3.0`. The machine must reach `auth.openai.com` (discovery, token, JWKS) and `api.openai.com` (models, Responses) over HTTPS; the browser used for sign-in must run on the same machine as DSH (loopback callback on `127.0.0.1`).

**From the web client:** Plugins → install by package name, Git URL, tarball or local path → restart when DSH asks → open the plugin's card → **Sign in with ChatGPT**.

**From a terminal** (the profile must precede pnpm arguments):

```bash
dsh plugin --profile web add dsh-chatgpt-siwc              # npm (2.1.0 is published; 2.2.0 prepared)
dsh plugin --profile web add ./dsh-chatgpt-siwc-2.2.0.tgz  # a packed tarball (bundles siwc-core)
dsh plugin --profile web why dsh-chatgpt-siwc              # inspect linkage & resolved version
dsh web --dump-config                                      # confirm siwc-dsh-core route config
```

Install the packed tarball or the npm package, not a source directory: the published `lib/` needs no build step on the host. Ensure `pnpm` resolves on `PATH` (for example via `corepack enable pnpm` if `dsh plugin` fails with `spawn pnpm ENOENT`). `siwc-core` is a private workspace package and is **not** on npm, so it ships inside the tarball via `bundleDependencies` (`node_modules/siwc-core`); an install that cannot see it would fail at import time. A stale copy of this package elsewhere on Node's module path (for example an old symlink in an ancestor `node_modules`) can shadow the installed one; the plugin logs `dsh-chatgpt-siwc <version> loaded from <path>` at startup, and `dsh-chatgpt-siwc doctor` / `discover` print the same, so check it after every install.

Development install:

```bash
git clone https://github.com/calisweetleaf/dsh-siwc-native.git
cd dsh-siwc-native
npm ci
npm run typecheck
npm test
```

Check that it worked:

```bash
dsh-chatgpt-siwc doctor          # expected: token-free JSON naming the loaded build, accounts file, registrations, lock, port
dsh-chatgpt-siwc discover --json # expected: token-free plugin, auth, models, capabilities, diagnostics report
npm pack --dry-run               # expected: includes node_modules/siwc-core and lib/discover.js (no probe)
```

## Use

### Quick start

1. Install (above) and restart DSH when asked.
2. Open the plugin's card and sign in with ChatGPT — or run `dsh-chatgpt-siwc login` from a terminal.
3. Pick a model in DSH. The first picker load fetches the account's catalog; later loads read the local index.
4. Chat. Watch the card's usage line for **Cache Hit %** and per-request `cacheReadTokens`.

### Common tasks

| I want to | Run / call | Notes |
| --- | --- | --- |
| Sign in | Card → **Sign in with ChatGPT**, or `dsh-chatgpt-siwc login` | Interactive; browser and DSH must be on the same machine |
| Check whether I am signed in | `dsh-chatgpt-siwc status` | Token-free public view of the account |
| Rebuild the model index | Card → **Refresh Catalog**, or `dsh-chatgpt-siwc models` | Merges per slug; prints visible model IDs, names, advertised effort IDs; no credentials |
| Check which build is loaded | `dsh-chatgpt-siwc doctor` | First check after any install; also prints the load path |
| Inspect readiness & cached models | `dsh-chatgpt-siwc discover` or tool `siwc_discover` | Token-free & PII-free summary/JSON; pass `--refresh` / `refresh: true` to refresh `/v1/models` |
| Enable Fast tier (`priority`) | Card → **Service tier** (`priority`), or set `serviceTier: 'priority'` | Sent only when model catalog discloses `priority`; falls back once on `400 service_tier`; burns plan usage faster |
| Cap context window or show hidden models | Card → **Context budget** / **Include hidden catalog models** / **Per-model overrides** | Clamped `<=` model's catalog `context_window`; utility slugs stay hidden unless overridden |
| Sign out | Card → disconnect, or `dsh-chatgpt-siwc logout` | Revokes at the discovery revocation endpoint, then clears local tokens; `--purge` removes the account record |
| See why sign-in stopped | Card error line or host log | Names the step + machine code (for example *exchanging the approval for access*) |
| Change the reasoning effort | Pick it in DSH, or set `reasoningEffort` in config | Explicit per-request effort stays strict; unsupported default effort is omitted |

## Configuration

| Key | Default | Effect | Defined in |
| --- | --- | --- | --- |
| `provider` | `siwc-dsh-core` | The provider route id the plugin registers; renaming it re-registers the route atomically | `cordis.patch.yml`; `src/index.ts` |
| `agentNameHint` | `DSH SIWC` | The name shown to ChatGPT during dynamic registration | `cordis.patch.yml`; `src/index.ts` |
| `apiBaseUrl` | `https://api.openai.com` | Only `https://api.openai.com` or a loopback host is accepted | `src/index.ts`; `src/api-origin.ts` |
| `reasoningEffort` | unset | When set, sent as the Responses `reasoning.effort` when supported by the model | `src/index.ts`; `src/serialize.ts` (`EFFORT_MAP` preserves the selected effort exactly) |
| `serviceTier` | `'default'` | `'default'` omits `service_tier`; `'priority'` requests Fast tier when the model discloses it | `src/index.ts`; `src/adapter.ts`; `packages/siwc-core/src/core/wire/request.ts` |
| `contextBudget` | unset | Optional global positive-integer token cap, clamped to never exceed the model's catalog `contextWindow` | `src/index.ts`; `packages/siwc-core/src/catalog.ts` |
| `includeHiddenModels` | `false` | Shows `visibility: 'hide'` chat models in discovery/picker; excludes utility slugs unless in `modelOverrides` | `src/index.ts`; `packages/siwc-core/src/catalog.ts` |
| `modelOverrides` | unset | Per-model `{ contextWindow?, efforts? }`; overrides `contextBudget` while still clamping to catalog `contextWindow` | `src/index.ts`; `src/adapter.ts`; `packages/siwc-core/src/catalog.ts` |
| `storePath` | Harness home `chatgpt-siwc/accounts.json` | Accounts file override | `src/index.ts`; `src/store.ts` |
| `streamIdleTimeoutMs` | `300000` | Byte-idle watchdog for the Responses stream, and the same budget for the wait for HTTP headers; accepts heartbeat traffic | `src/adapter.ts` (`streamIdleTimeoutSource`, the `300_000` fallback); `src/index.ts` |

Config fields are volatile: a committed change applies without a restart. Language for human CLI output is not a config key: `--lang zh|en`, else `LC_ALL` → `LC_MESSAGES` → `LANG` (`zh_*` selects Chinese).

## Results and evidence

Measured results only. Anything not yet measured is labelled as such — there is no number here without a pointer.

| Metric | Value | Setup | Reproduce |
| --- | --- | --- | --- |
| Live DSH session prompt-cache hit rate (this plugin) | **98%** at **10,353,568** tokens; **96.8%** at **17,641,483** tokens (**17,071,616** cached; the recorded uncached count, 491,419, does not reconcile: cached + uncached = 17,563,035, 78,448 short of the total. That gap is unexplained; no per-request log is committed, so it cannot be traced.) | Live DSH session measurements running `dsh-chatgpt-siwc` against `api.openai.com/v1/responses` (a same-task Codex CLI A/B is separate) | Read `usage.cacheReadTokens` vs `usage.inputTokens + usage.cacheReadTokens` on live DSH sessions |
| Live `service_tier: 'priority'` 1-turn probe | HTTP `200`, `1,391 ms`; `response.created` `service_tier: 'auto'`, `response.completed` `service_tier: 'default'`; `11` input, `0` cached, `5` output tokens; headers `x-codex-safety-buffering-enabled: true`, `x-codex-safety-buffering-faster-model: gpt-6-luna`, `x-codex-turn-state` present | `2.2.0` live probe on `gpt-6.2-astra` (catalog `service_tiers: priority`), `2026-12-02T23:43Z` | `scripts/probe-v220.mjs` |
| Live mid-session switch cold-cache measurement | Turn 1 (`gpt-6.2-astra`, `default`): `4,135` in / `0` cached (`2,075 ms`). Turn 2 (`gpt-6.2-astra`, `default`): `4,159` in / `2,176` cached (**52.32%** warm hit, `1,458 ms`). Turn 3 (`gpt-6.2-astra`, switch to `priority`): `4,183` in / `0` cached (**cold cache**, `1,842 ms`, completed `default`). Turn 4 (`gpt-6.2-sol`, `default`): `4,207` in / `0` cached (**cold cache**, `1,212 ms`) | `2.2.0` 4-turn probe, `23,546`-char static prefix (`10,661` system + `12,885` user), `10s` spacing, fixed `session-id` / `prompt_cache_key`, `2026-12-02T23:43Z` | `scripts/probe-v220.mjs` |
| Prompt-cache affinity, independent bench | Body `prompt_cache_key` alone: 0.00 cached in 6/6 runs. With `session_id` header: 0.91–0.98 in 6/6 runs, two models | Kogen Bench round `chatgpt-session-cache-1`, synthetic 8-turn conversation on `api.openai.com/v1/responses` | [bench.kogen.dev](https://bench.kogen.dev/rounds/chatgpt-session-cache-1/) |
| 2.1.0 baseline tests & pack | 604 / 604 pass, 34 files; `npm pack` 165 files (`335.3 kB` packed, `1.3 MB` unpacked, 68 under `node_modules/siwc-core`) | `v2.1.0` (`e1b88ea`), Node 24.22.1, `2026-12-02`; installed-tarball & isolated `DSH_HOME` qualification passed | `npm ci && npm test && npm pack` |
| CI | success on main `02013f2`, Node 22 + 24 | GitHub Actions, push event, `2026-11-10T10:10:28Z`, `.github/workflows/ci.yml` | [Actions run](https://github.com/calisweetleaf/dsh-siwc-native/actions) |
| Ultra in picker | Ultra shown for GPT-6.1 Terra in the native effort picker | Live DSH UI check, `2026-11-09` | v0.2.1-rc.3 release notes |
| Live Ultra inference | **Not tested** | — | — |

## API reference

The public interface is the Cordis registration, the CLI, and the serializer. Anything not listed here is internal and may change.

### Cordis bundle registration

`package.json` (`dsh.bundle.patch`) points at `cordis.patch.yml`, which inserts one row:

```yaml
- insert:
    - id: dsh-chatgpt-siwc
      name: dsh-chatgpt-siwc
      config:
        provider: siwc-dsh-core
        agentNameHint: DSH SIWC
```

The patch-row id always equals the npm package name. Install and Cordis configuration are two separate operations; conflating them is the architectural error this repo documents in its own history.

### CLI — `dsh-chatgpt-siwc`

```bash
dsh-chatgpt-siwc login [--no-browser] [--new]
dsh-chatgpt-siwc doctor
dsh-chatgpt-siwc discover [--refresh] [--json]
dsh-chatgpt-siwc status
dsh-chatgpt-siwc models
dsh-chatgpt-siwc logout [--purge]
dsh-chatgpt-siwc help
```

| Command | Meaning |
| --- | --- |
| `login` | Interactive SIWC sign-in; reuses this host's registration unless `--new`; `--no-browser` prints the URL instead of opening it |
| `doctor` | Token-free JSON diagnostics: loaded build + path, accounts file, registrations, lock, port |
| `discover` | Token-free & PII-free summary/JSON (`--json`, `--refresh`, `--store <path>`, `--lang zh|en`) |
| `status` | Token-free public view of the account |
| `models` | Rebuilds and merges the account's index per slug; prints visible model IDs, names, advertised effort IDs |
| `logout` | Revokes, then clears local tokens; `--purge` removes the account record |

Returns: human text or JSON. Never prints a token. `--lang zh|en` selects the human language.

Also exposed as the DSH tool `siwc_discover` (via `ctx.inject(['tools'], ...)` and `dsh-chatgpt-siwc/discover` exports `discoverSiwc`, `createSiwcDiscoveryTool`, `SIWC_DISCOVERY_TOOL_NAME`) taking `{ action?: 'all' | 'status' | 'models', refresh?: boolean, lang?: 'en' | 'zh' }`.

### `serializeRequest(options, defaults?)`

```ts
serializeRequest(
  options: GenerateOptions,
  defaults?: {
    reasoningEffort?: string
    reasoningSummary?: boolean
    replayKey?: string
    serviceTier?: 'default' | 'priority'
  },
): ResponsesRequest
```

| Parameter | Type | Default | Meaning |
| --- | --- | --- | --- |
| `options` | `GenerateOptions` | — | Harness generation options: `system`, `messages`, `tools`, `sessionId`, `model` |
| `defaults.reasoningEffort` | `string` | unset | Selected Responses effort, preserved exactly |
| `defaults.reasoningSummary` | `boolean` | `true` unless effort is `none` | Whether to request `reasoning.summary: 'auto'` |
| `defaults.replayKey` | `string` | unset | `replayKey(clientId, subject, model)`; reasoning is replayed only when the stored item's key matches |
| `defaults.serviceTier` | `'default' \| 'priority'` | `'default'` | Emits `service_tier: 'priority'` only when `'priority'`; omitted otherwise |

Returns: the `POST /v1/responses` body (`model`, `instructions`, `input`, `tools?`, `reasoning?`, `include?`, `prompt_cache_key?`, `service_tier?`, `store: false`, `stream: true`). Raises: `LlmError` with code `UNSUPPORTED_CONTENT` for unsupported image/file input. Defined in `src/serialize.ts`.

### `promptCacheKey(sessionId)` / `replayKey(clientId, subject, model)`

```ts
promptCacheKey(sessionId: string): string  // session id as-is; sha256 when longer than 64 chars
replayKey(clientId: string, subject: string, model: string): string  // sha256([clientId, subject, model]).slice(0, 32)
```

Neither value contains a token or email. Defined in `src/serialize.ts`; the hash itself comes from `siwc-core/hasher` (portable SHA-256, or the host-injected `node:crypto`).

### Portable core exports (`siwc-core`)

The engine is importable on its own subpaths. It is bundled inside the plugin, so these resolve from within the installed package, not from a consumer's root.

```ts
import { SiwcClient } from 'siwc-core/core/engine/client'
import { mergeCatalogModels, filterVisibleCatalogModels, resolveEffectiveContextWindow } from 'siwc-core/catalog'
import { buildResponsesRequest } from 'siwc-core/core/wire/request'
import { ResponsesTranslator } from 'siwc-core/core/stream/translator'
import { SiwcError, localizeError } from 'siwc-core/errors'
import { setHasher } from 'siwc-core/hasher'
```

| Subpath | Contents |
| --- | --- |
| `siwc-core` | Barrel: the public engine surface |
| `siwc-core/catalog` | `mergeCatalogModels`, `filterVisibleCatalogModels`, `resolveEffectiveContextWindow`, `UTILITY_MODEL_SLUGS` |
| `siwc-core/core/ir` | Semantic request IR (`SiwcInputPart`, `SiwcInlineImage`, assistant parts, `SiwcRequest.serviceTier`) — types only |
| `siwc-core/core/wire/request` | `buildResponsesRequest`: IR → the `POST /v1/responses` body, enforcing the plan contract by omission |
| `siwc-core/core/stream/translator` | `ResponsesTranslator`: Responses SSE → stable stream events |
| `siwc-core/core/stream/events` | The stable stream-event model |
| `siwc-core/core/engine/client` | `SiwcClient`: admission, auth retry, request-init building, spend accounting, catalog merge & budget clamping |
| `siwc-core/core/account/session` | Account session helpers (`getStatus()` safe catalog/usageWindow projection, `refreshCatalog()`) |
| `siwc-core/thinking` | The thinking smoother |
| `siwc-core/errors`, `siwc-core/i18n`, `siwc-core/locales/errors` | The error/i18n closure (`SiwcError`, `localizeError`, `localizeMessage`, `formatMessage`) |
| `siwc-core/constants` | Issuer, fallback endpoints, catalog TTL, agent-name hint |
| `siwc-core/account-types`, `siwc-core/store-types`, `siwc-core/oauth-types` | Host-agnostic contract types (`SafeCatalogModel`, `toSafeCatalogModel`, `UsageWindowSnapshot`, `CatalogServiceTier`) |
| `siwc-core/hasher` | `setHasher` and the portable SHA-256 default |

## Status and roadmap

| Area | State | Notes |
| --- | --- | --- |
| SIWC sign-in (dynamic registration, PKCE, JWKS, refresh) | Working | Operator report + `tests/oauth.test.ts`, `tests/login-recovery.test.ts`; live sign-in is an operator step, never an automated test |
| Model discovery & merge-per-slug catalog (`siwc-core/catalog`) | Working | `src/oauth.ts`, `SiwcClient.rebuildCatalog`, CLI `models`, `refreshDirect` all use `mergeCatalogModels`; `includeHiddenModels` + utility-slug filter; `contextBudget` / `modelOverrides` clamping |
| Per-model efforts & Fast tier (`serviceTier`) | Working | Catalog efforts + `effortDescriptions`; `service_tier: 'priority'` gated by catalog & `unsupportedServiceTiers` with one-shot `400` fallback after `401` retry |
| Prompt cache (key + header + in-history + replay) | Working (measured live) | Live DSH session measurements: **98%** at 10,353,568 tokens and **96.8%** at 17,641,483 tokens (17,071,616 cached of 17,641,483; the recorded 491,419 uncached leaves 78,448 tokens unexplained). Mid-session `serviceTier` or model switches incur a cold cache on the switched turn (2.2.0 live probe) |
| Portable core extraction (`siwc-core`) | Working | Zero host and `node:*` imports enforced by `tests/architecture.test.ts`; bundled into the tarball and import-verified after install |
| Pre-header admission deadline | Working | Ported from published 2.0.0; `tests/admission-deadline.test.ts` (8 tests) |
| Settings card & Account RPC (`SiwcCard` / `siwcAccount`) | Working | `2.2.0` controls (`serviceTier`, `contextBudget`, `includeHiddenModels`, `modelOverrides`), local Cache Hit %, SafeCatalogModel table + **Refresh Catalog**, passive `UsageWindow` readout |
| Live Ultra inference | Not tested | Ultra shown in picker for GPT-6.1 Terra (v0.2.1-rc.3) |
| `2.1.0` release | Released | Tagged `v2.1.0`, published on npm `latest` (`e1b88ea`) |
| `2.2.0` release | Prepared (pre-publish gate) | Workstreams A–E implemented and verified locally; stop-before-publish gate active before `git push` / `v2.2.0` / `npm publish` |
| Image / file input | Surface images per model (Unreleased); files text-projected | User-message images go out as `input_image` `data:` URLs only for models whose catalog discloses `image` input (PNG/JPEG/WEBP/GIF, 20 MiB per image, 64 MiB base64 per request, `IMAGE_OFFLOAD_REQUIRED` over budget). Files and tool-result attachments stay text. Not yet exercised against the live API |
| Hosted tools | Not planned | Unsupported on the plan route |

Known limits:

- `store: false` means the full conversation history is re-sent on every request; the measured **96.8–98%** live DSH session cache hit rate makes that practical, while switching `serviceTier` or `model` mid-session lands on a cold cache on the switched turn (`0` cached vs `2,176` warm baseline in the 2.2.0 probe).
- A same-task Codex CLI A/B cache comparison is separate and not yet run.
- Reasoning items are sent without `id` (see `CONTEXT.md` rc.5 section).
- A process killed while holding `accounts.json.lock` leaves an orphan lock that blocks writers until removed (dsh-atomic-write policy; `CONTEXT.md` security section).

Next:

- Operator: approve and run final publish for `2.2.0` (`v2.2.0` tag, npm `latest`, collapsed `Home.md` + `Home-zh-CN.md` wiki push).
- Run one live image request on an image-disclosing model to confirm the plan route accepts `input_image` `data:` URLs end to end.
- Separate same-task Codex CLI A/B cache comparison (optional).

## Contributing

1. Read `AGENTS.md` — it is the work router (lanes, ownership, hard boundaries, validation).
2. Read `CONTEXT.md` for the latest concise state before changing behaviour.
3. Branch from `main`.
4. Run the gates before you push — the same four CI runs for every pull request and every `main` push (`.github/workflows/ci.yml`, Node 22 and 24):

```bash
npm ci
npm run typecheck
npm test
npm pack --dry-run
```

5. Adding or updating a language requires keeping all 6 dictionary files in sync and running `tests/i18n.test.ts` (see `CONTRIBUTING.md`); updating `docs/WIKI.zh-CN.md` requires refreshing `source_sha256` to the full-bytes SHA-256 of `docs/WIKI.md`.

Hard boundaries (from `AGENTS.md` — these are not negotiable in a PR):

- SIWC public Responses API only. Never `~/.codex/auth.json`, Codex backend endpoints, Codex app credentials, pooling, or shared tokens.
- A successful sign-in is not authorization: the granted `chatgpt.tokens.use.direct` scope is the usage gate.
- Keep tokens, ID tokens, `CatalogModel.raw` / `base_instructions`, and private `/home/...` paths out of RPC projections, logs, CLI output, tests, documentation, commits, and public artifacts. Do not run a real OAuth login or revoke an account as a test.
- `lib/` is generated from `src/` — edit `src/`, then build. Do not hand-edit generated output.
- Do not publish, push, release, or alter external GitHub state without the operator's explicit word for that operation.

## Changelog

See [CHANGELOG.md](../CHANGELOG.md) for the full phase-grouped entries (`2.1.0` and `2.2.0`), and the [GitHub releases page](https://github.com/calisweetleaf/dsh-siwc-native/releases) for the full history.

| Version | Date | Highlights |
| --- | --- | --- |
| 2.2.0 | 2026-12-02 | Speed (`serviceTier` with catalog gating & one-shot `400` fallback ordered after `401`), shared `mergeCatalogModels` across all 3 write paths, `contextBudget` / `modelOverrides` clamping, `includeHiddenModels` + utility-slug filter, passive `x-codex-*` / `x-ratelimit-*` usage-window capture, Settings Card catalog & telemetry panels, live DSH session measurements (96.8–98%) & priority/switch probes, GitHub Wiki collapse |
| 2.1.0 (npm `latest`, `v2.1.0`) | 2026-12-02 | The rc.5 engine line ported onto main: reliability, auth hardening, catalog freshness, UX, host-free `siwc-core` extraction (bundled), pre-header admission deadline from 2.0.0, plus R4 discovery metadata (`dsh` manifest, `icon`, `locale/*.json`), `siwc_discover` tool, and CLI `discover` |
| 2.0.2 (npm) | 2026-11-11 | Cache-affinity and reasoning fixes on the 2.0.x label; reverted the 2.0.0 adapter/locale additions |
| 2.0.1 (npm) | 2026-11-10 | Published to npm; does **not** contain the rc.5 engine line |
| 2.0.0 (npm) | 2026-11-10 | Published to npm; added the pre-header deadline and bilingual provider messages (both reverted in 2.0.2) |
| 0.2.1-rc.5 + session-id patch | 2026-11-10 | Prompt cache + reasoning replay + `session-id` header; 301/301 tests; the engine line 2.1.0 is built from |
| v0.2.1-rc.3 | 2026-11-09 | Details-panel packaging repair (`meta.detail` as a file path); native picker showed Ultra for GPT-6.1 Terra; live Ultra inference not tested |
| v1.0.0 | 2026-11-08 | Official public release |

## License and citation

Licensed under MIT. See [LICENSE](https://github.com/calisweetleaf/dsh-siwc-native/blob/main/LICENSE).

There is no `CITATION.cff` and no DOI yet, so cite the repo directly:

```bibtex
@software{dsh-chatgpt-siwc,
  author  = {calisweetleaf},
  title   = {dsh-chatgpt-siwc},
  version = {2.2.0},
  year    = {2026},
  url     = {https://github.com/calisweetleaf/dsh-siwc-native}
}
```

## Glossary

| Term | Meaning |
| --- | --- |
| SIWC | Sign in with ChatGPT — OpenAI's open-source OAuth flow for letting a user's ChatGPT plan authorize an app |
| DSH | DeepSeek Harness — the host this plugin runs in |
| Cordis | The plugin framework DSH is built on; this package is a Cordis plugin, registered through `cordis.patch.yml` |
| `prompt_cache_key` | The Responses body field carrying the session id, used for prompt-cache routing |
| `session-id` header | The HTTP header carrying the same value as `prompt_cache_key`; the backend pins cache affinity on this header |
| Cache affinity | The backend routing a session's requests to the same cache; without it, the cache is missed even with a stable prefix |
| `systemPromptUpdate: 'in-history'` | The adapter's declaration that a changed system prompt is appended in history instead of rewriting message 0 |
| `serviceTier` | Config option (`'default'` omits `service_tier`; `'priority'` requests Fast tier when the model discloses it and is not blacklisted) |
| `contextBudget` | Optional global positive-integer token cap, clamped to never exceed the model's disclosed catalog `context_window` |
| `replayState` | Adapter-private data on a message holding completed reasoning items (`{v:1, key}` + per-block entries), replayed only when the key matches |
| Plan-scope gate | The rule that model calls require the granted `chatgpt.tokens.use.direct` scope — sign-in alone is not authorization |
| Per-app cap | The per-application usage limit the user manages in ChatGPT settings (Manage usage) |
| Loopback | The `127.0.0.1` listener that receives the OAuth callback; the browser and DSH must run on the same machine |
| Doctor | The `dsh-chatgpt-siwc doctor` command: token-free JSON diagnostics for the loaded build |
| Effort | A reasoning-effort level (`minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra` where advertised) taken from the model's catalog entry |
| Provider route | The LLM route id (`siwc-dsh-core`) the plugin registers in DSH |
| `siwc-core` | The private workspace package holding the host-free engine; bundled into the plugin tarball, never published to npm on its own |
| `bundleDependencies` | The npm field that ships a dependency's installed tree inside the tarball, so a private package resolves without a registry entry |
| Golden fixture | A pinned wire-body or stream-chunk snapshot that fails the build if the extraction changes what the model sees |

---

<sub>Facts checked on `2026-12-02` against `v2.1.0` (`e1b88ea`) and the `2.2.0` preparation tree (Node 24.22.1), including live DSH session measurements (96.8–98% cache hit rate) and Workstream C live `priority` / mid-session switch probes. Translations: [简体中文](WIKI.zh-CN.md).</sub>
