# Changelog

**English** | [简体中文](Changelog-zh-CN)

This page points to the authoritative change history and summarizes each release in one line. The full entries, with source pointers, live in the repository's changelog.

## Where the history lives

This section names the sources that are kept up to date.

- [CHANGELOG.md](https://github.com/calisweetleaf/dsh-siwc-native/blob/main/CHANGELOG.md) (English) and [CHANGELOG.zh-CN.md](https://github.com/calisweetleaf/dsh-siwc-native/blob/main/CHANGELOG.zh-CN.md) (Simplified Chinese), grouped by release and by the area each change touched.
- [GitHub releases and tags](https://github.com/calisweetleaf/dsh-siwc-native/releases).
- [npm versions](https://www.npmjs.com/package/dsh-chatgpt-siwc?activeTab=versions) for what is actually installable.

The wiki does not duplicate release notes. When this page and the changelog disagree, the changelog wins.

## Releases at a glance

This section lists the published versions and the one change that matters most in each.

| Version | npm publish (UTC) | Summary |
| --- | --- | --- |
| 2.3.0 | 2026-12-03 | Per-model surface image input (`input_image` `data:` URLs, PNG/JPEG/WEBP/GIF magic-byte check, 20 MiB per-image and 64 MiB per-request base64 budgets with `IMAGE_OFFLOAD_REQUIRED`); restored localized `CATALOG_ACCOUNT_CHANGED` and usage-recording account-mismatch refusals; standalone CLI module boundary in pnpm DSH profiles; corrected 96.8% cache arithmetic. |
| 2.2.0 | 2026-12-03 08:15 | Fast tier (`serviceTier`) gated by the catalog with a one-time `400` fallback; merge-by-slug catalog on every write path; `contextBudget` and `modelOverrides` clamping; `includeHiddenModels`; usage-window capture; catalog and cache-hit panels on the card; recorded live cache measurements. |
| 2.1.0 | 2026-12-02 19:08 | The full engine line published for the first time: prompt-cache affinity header, in-place system prompt, encrypted reasoning replay, reliability and auth hardening, the bundled `siwc-core` engine, the pre-header admission deadline, the `siwc_discover` tool, and `discover` in the CLI. |
| 2.0.2 | 2026-11-11 07:24 | Cache-affinity and reasoning fixes; reverted the 2.0.0 adapter additions. |
| 2.0.1 | 2026-11-10 11:02 | npm publication without the engine line. |
| 2.0.0 | 2026-11-10 09:41 | First npm publication; its admission deadline was reverted in 2.0.2 and restored in 2.1.0. |

Earlier versions (`v1.0.0`, `v0.2.1-rc.3`) are tagged in the repository but were never published to npm.

## Upgrading

This section says what to do when moving to a new version.

```bash
dsh plugin --profile web update dsh-chatgpt-siwc
```

Restart the profile, then run `npx dsh-chatgpt-siwc doctor` from the profile directory and confirm `loaded.version`. Your accounts file and stored catalog carry over. Upgrading from 2.1.0 or 2.2.0 to 2.3.0 needs no settings change: with `serviceTier: default` and no images attached, text request bytes are unchanged.
