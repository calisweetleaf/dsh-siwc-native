# Contributing to dsh-chatgpt-siwc

English | [简体中文](CONTRIBUTING.zh-CN.md)

Thanks for your interest. This is a DeepSeek Harness (DSH) plugin that serves
model calls from your own ChatGPT plan through the official Sign in with ChatGPT
(SIWC) flow and the public Responses API. It is intentionally small: one LLM
provider route, one settings card, one CLI.

## Ground rules

- **SIWC only.** This project never touches Codex auth (`~/.codex/auth.json`),
  Codex backend endpoints, or the Codex client id. The only token it handles is
  the user's own SIWC token, issued to this app.
- **No pooling.** One account's client id only ever travels with that account's
  tokens. No sub2api, no shared-token service, no account pool.
- **Plan usage is a grant.** Model calls require the `chatgpt.tokens.use.direct`
  scope. Sign-in alone enables nothing.

## Development setup

Node `^22.19.0 || >=24.0.0`. This is an npm workspace with two packages:

```bash
npm install        # install the workspace (host + packages/siwc-core)
npm run build      # core (siwc-core) + server + client bundle
npm run typecheck  # both projects, noEmit
npm test           # build, then vitest
```

- **`dsh-chatgpt-siwc`** (package root) — the DSH integration shell. The only
  package that imports the host SDK (`@deepseek-ai/*`).
- **`siwc-core`** (`packages/siwc-core`) — the portable engine. **Zero host
  imports, zero `node:*`.** Keep it that way: an import-boundary test enforces
  the split (the core allowlist is empty; the host shell's SDK imports are
  confined to a named, shrink-only set of integration files).

## Changing the wire contract

The core wire builder (`siwc-core`) enforces the plan-usage contract by
omission. Do not add `max_output_tokens`, `temperature`, `top_p`,
`prompt_cache_retention`, `truncation`, `metadata`, or `user` to requests.
Golden fixtures pin the wire bytes and stream chunks; if you intentionally
change what the model sees, update the goldens in the same change and explain
why.

## Tests

- No test uses a real endpoint or a real account. Every control-plane fetch goes
  through an injected fake; OAuth is exercised against fake endpoints and a real
  local loopback listener only.
- The test count must never drop, and no test may be deleted or weakened to make
  a change pass.
- Keep English and Simplified Chinese in parity for every user-facing dictionary
  (card, errors, sign-in pages, CLI) and for the README and these docs.

## Adding a language

To add or extend a user-facing language:

1. Update all **6 dictionary files**:
   1. `packages/siwc-core/src/locales/errors.ts` (`errorEn` / `errorZh` — every `>= 4`-character template segment between `{placeholders}` is matched against `src/` and `packages/siwc-core/src/`)
   2. `src/locales/cli.ts` (`cliEn` / `cliZh`, `reporterEn` / `reporterZh`)
   3. `src/locales/pages.ts` (`pageEn` / `pageZh`)
   4. `src/client/locales.ts` (`cardEn` / `cardZh`, plus `err*`-prefixed error keys)
   5. `locale/en.json`
   6. `locale/zh.json`
2. Run `npm test` (`tests/i18n.test.ts` enforces identical keys, identical `{placeholder}` names, CJK characters on `zh`, `你` / `账户` glossary compliance, `docs/DETAIL*.md` path rules, and `README.md` / `README.zh-CN.md` section/code-fence parity).
3. For wiki pages (`docs/wiki/*.md`), keep every `<Page>.md` and `<Page>-zh-CN.md` pair synchronized, update `docs/WIKI.zh-CN.md` `source_sha256` (`sha256sum docs/WIKI.md`) if touching `docs/WIKI*.md`, and run `node scripts/sync-wiki.mjs` to sync `docs/wiki/*.md` into the sibling wiki checkout.

## Submitting changes

Open a pull request against
[calisweetleaf/dsh-siwc-native](https://github.com/calisweetleaf/dsh-siwc-native).
Describe the behavior change, include the test evidence, and keep the change
focused. By contributing, you agree your contributions are licensed under the
MIT License.
