# Repository Entry and Work Router

## Project identity and current objective

**Repository:** `calisweetleaf/dsh-siwc-native` (`dsh-chatgpt-siwc`, npm package `2.3.0`, built on released `v2.2.0` / `9d2c324`).
**Purpose:** A DeepSeek Harness (DSH) bundle plugin and portable `siwc-core` engine that provides a clean-room Sign in with ChatGPT (SIWC) OAuth client, a provider adapter (`siwc-dsh-core`) for the public Responses API, a bilingual settings card, a token-free `siwc_discover` tool, and a bilingual CLI (`login`/`status`/`models`/`discover`/`doctor`/`logout`).
**Current state:** `packages/siwc-core` holds the host-free, `node:*`-free portable engine (`bundleDependencies: ["siwc-core"]`), and `src/` holds the DSH integration shell, browser card (`src/client/`), and CLI. Release `2.2.0` is published on npm `latest`; clean-clone verification and hosted Node 22/24 CI passed (see `CONTEXT.md`). Future publication remains behind the Stop-Before-Publish gate: do not `git push`, `git tag`, `npm publish`, or push `.wiki` without explicit operator approval.

## Entry sequence

1. Read this file first for repository ownership, hard boundaries, and validation commands.
2. Read [`CONTEXT.md`](CONTEXT.md) for the latest concise state and measured verification posture. Read [`MEMORY.md`](MEMORY.md) only when prior decisions or failure lessons affect the task.
3. Consult [`filetree.md`](filetree.md) for spatial orientation or after a structural change.
4. Check `git status --short --branch` before editing. Preserve pre-existing user changes. Read the relevant source and its caller/consumer before changing behavior.
5. Read [`README.md`](README.md) and [`docs/WIKI.md`](docs/WIKI.md) when changing public behavior, installation, boundaries, configuration, CLI, or the documented protocol contract.

If this router conflicts with live code, package metadata, tests, or current Git state, record the discrepancy and use the evidence closest to the affected boundary.

## Hard boundaries

- **SIWC public Responses API only.** Never touch `~/.codex/auth.json`, Codex backend endpoints (`chatgpt.com/backend-api/codex`), Codex app credentials, or unrelated harness authentication.
- **No pooling.** Never add account pooling, shared-token services, or forwarding of one account's client id with another account's tokens.
- **Plan usage is a grant, not an identity.** Model calls require the granted `chatgpt.tokens.use.direct` scope.
- **Prompt-prefix & cache-affinity invariant.** Nothing from catalog metadata, `serviceTier`, `contextBudget`, `modelOverrides`, `includeHiddenModels`, or usage telemetry may ever enter `instructions` or `input`. `prompt_cache_key` and the `session-id` header must stay identical; `'default'` omits `service_tier`.
- **Core / host boundary (`tests/architecture.test.ts`).** `packages/siwc-core/src/**` must keep zero `@deepseek-ai/*`, `react`, `cordis`, `dsh-*`, and `node:*` imports. `HOST_ALLOWLIST` in `tests/architecture.test.ts` must not grow or accumulate stale entries.
- **Credential & raw-catalog privacy.** Keep tokens, ID tokens, `CatalogModel.raw` / `base_instructions`, and private `/home/...` paths out of RPC projections (`toSafeCatalogModel`), logs, CLI output, tests, documentation, commits, and public artifacts (`tests/release-artifact.test.ts`). Never run a real OAuth login or revoke an account as a test.
- **Repository boundary.** Push only to `calisweetleaf/dsh-siwc-native` (and `calisweetleaf/dsh-siwc-native.wiki` once approved). Never touch or push to `calisweetleaf/dsh-chatgpt-swic`.
- **Bilingual parity (`tests/i18n.test.ts`).** Keep all 6 dictionary files (`packages/siwc-core/src/locales/errors.ts`, `src/locales/cli.ts`, `src/locales/pages.ts`, `src/client/locales.ts`, `locale/en.json`, `locale/zh.json`), `README*.md`, `docs/DETAIL*.md`, and `docs/WIKI*.md` synchronized (`你` / `账户`, never `您` / `帐户`).

## Surface and ownership map

| Surface | Owns / when to read | Does not own; route onward |
|---|---|---|
| `package.json`, `package-lock.json` | Package identity (`2.3.0`), entrypoints/exports (`./discover`, `./client`), `bundleDependencies: ["siwc-core"]`, `files` exclusions, DSH bundle/client metadata, Node `^22.19.0 \|\| >=24.0.0`. | Runtime logic. Follow exported entrypoints into `src/` and `packages/siwc-core/src/`; validate with `npm pack --dry-run`. |
| `packages/siwc-core/src/` | Host-free, `node:*`-free portable engine: `core/ir.ts`, `core/wire/request.ts`, `core/engine/client.ts`, `core/account/session.ts`, `core/stream/{events,translator}.ts`, `catalog.ts`, `account-types.ts`, `store-types.ts`, `oauth-types.ts`, `errors.ts`, `i18n.ts`, `locales/errors.ts`, `constants.ts`, `hasher.ts`, `thinking.ts`. | Host SDK imports (`@deepseek-ai/*`) or Node I/O. Enforced by `tests/architecture.test.ts`. |
| `src/index.ts` | Cordis plugin entry, `Config` schema (`serviceTier`, `contextBudget`, `includeHiddenModels`, `modelOverrides`, etc.), provider/settings/discovery/`tools` registrations, programmatic exports. | Provider wire details. Follow `src/adapter.ts` and `packages/siwc-core`. |
| `src/adapter.ts` | Harness `LlmAdapter`, `serviceTier` capability gating & one-shot `400` fallback after `401`, passive `x-codex-*`/`x-ratelimit-*` usage-window capture, `listModels`/`resolveModel` metadata & clamping, SSE translation, pre-header admission deadline. | Wire serialization & OAuth storage. Follow `src/serialize.ts`, `src/oauth.ts`, `src/store.ts`. |
| `src/oauth.ts`, `src/jwt.ts`, `src/store.ts`, `src/api-origin.ts` | SIWC discovery, dynamic registration, PKCE, callback, token refresh & JWKS verification, `fetchModels` parsing, atomic locked `accounts.json` (`0600`), token origin allow-list. | Host-global credentials or Codex auth. Validate with isolated temp stores and fake endpoints. |
| `src/serialize.ts`, `src/sse.ts`, `src/prefix-fingerprint.ts` | Host `GenerateOptions` -> `SiwcRequest` mapping (`SERIALIZABLE_INPUT_MODALITIES`, replay envelope), SSE parsing, prefix-cache fingerprint diagnostics. | Portable wire omission rules (`packages/siwc-core/src/core/wire/request.ts`). |
| `src/discover.ts`, `src/bin.ts`, `src/doctor.ts`, `src/account-controller.ts`, `src/platform-dsh.ts`, `src/pages.ts` | Host-free `siwc_discover` tool & discovery report, bilingual CLI (`bin.ts`), token-free `doctor`, `@Remote` account controller, DSH vault platform bridge, OAuth callback HTML pages. | Browser bundle UI (`src/client/`). |
| `src/client/` | Browser settings card (`card.tsx`, `card.css`, `card-form.ts`, `controller.ts`, `account-controller.ts`, `account-remote.ts`, `locales.ts`), strict `zod` RPC codecs, catalog/telemetry panels. | Server registration (`src/index.ts`, `package.json`). |
| `docs/`, `locale/`, `README*.md`, `CHANGELOG*.md`, `CONTRIBUTING*.md`, `SECURITY*.md` | Bilingual plugin details (`docs/DETAIL*.md`), multi-page wiki (`docs/wiki/*.md`), packaged reference (`docs/WIKI*.md`), DSH locale manifests (`locale/{en,zh}.json`), root documentation. | Generated `lib/`. Sync wiki with `node scripts/sync-wiki.mjs`. |
| `scripts/` | `build-client.mjs` (esbuild client bundle), `sync-wiki.mjs` (multi-page bilingual wiki sync from `docs/wiki/`), non-shipped dev probes (`probe-wire.mjs`, `probe-v220.mjs` excluded from `package.json` `files`). | Published runtime behavior. |
| `lib/`, `packages/siwc-core/lib/` | Built JS, `.d.ts`, and sourcemaps generated from `src/` and `packages/siwc-core/src/`. | Primary authoring source. Edit TypeScript sources, then run `npm run build`. |
| `tests/` | Vitest suite (`architecture`, `i18n`, `golden-capture`, `prompt-cache`, `catalog-merge`, `release-artifact`, `release-boundaries`, etc.). | Live OAuth or production network verification. |
| `cordis.patch.yml`, `.github/workflows/ci.yml` | DSH bundle default row (`dsh-chatgpt-siwc` -> `siwc-dsh-core`) and CI workflow (Node 22 + 24). | Hosted release publishing. |

## Work routing

| Work lane | Enter here | Required neighboring evidence |
|---|---|---|
| Portable core & catalog | `packages/siwc-core/src/` | `packages/siwc-core/package.json`, `tests/architecture.test.ts`, `tests/core-*.test.ts`, `tests/catalog-merge.test.ts`; `npm run typecheck`. |
| Adapter, wire & cache | `src/adapter.ts`, `src/serialize.ts` | `packages/siwc-core/src/core/wire/request.ts`, `tests/prompt-cache.test.ts`, `tests/golden-capture.test.ts`, `tests/adapter.test.ts`. |
| Plugin config & discovery | `src/index.ts`, `src/discover.ts`, `src/bin.ts` | `tests/plugin.test.ts`, `tests/discovery.test.ts`, `tests/package-metadata.test.ts`. |
| SIWC auth, store & OAuth | `src/oauth.ts`, `src/store.ts`, `src/jwt.ts` | `src/api-origin.ts`, `tests/oauth.test.ts`, `tests/security.test.ts`, `tests/login-recovery.test.ts`. |
| Account RPC & browser card | `src/account-controller.ts`, `src/client/*` | `packages/siwc-core/src/core/account/session.ts`, `tests/account-*.test.ts`, `tests/card-form.test.ts`, `tests/release-boundaries.test.ts`. |
| Docs, i18n & wiki | `docs/*`, `README*.md`, `CHANGELOG*.md`, `CONTRIBUTING*.md`, `scripts/sync-wiki.mjs` | `tests/i18n.test.ts`, `tests/release-artifact.test.ts`, `sha256sum docs/WIKI.md`. |

## Validation and handoff

Use the repository scripts under Node `^22.19.0 || >=24.0.0`:

```bash
npm ci
npm run typecheck
npm test
npm pack --dry-run
```

`npm test` runs `npm run build` (`build:core` + `tsc -p tsconfig.build.json` + `scripts/build-client.mjs` + `chmod 0755 lib/bin.js`) and then `vitest run`.

After a state-changing task:

1. Inspect `git diff --check` and `git status --short`.
2. Run the relevant validation and report exact commands and results.
3. Update `CONTEXT.md` for material current-state or validation changes; append to `MEMORY.md` only for durable decisions or failure lessons.
4. Refresh `filetree.md` after adds, moves, or deletions.
5. Respect the Stop-Before-Publish gate: never `git push`, `git tag`, `npm publish`, or push `.wiki` without explicit operator approval.
