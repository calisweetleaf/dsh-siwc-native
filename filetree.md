# File Tree: dsh-siwc-native

**Generated:** 2026-12-03
**Root Path:** `.` (repository root; local dependencies, Git internals, and private release history omitted)
**Release source files:** 306

```
├── docs
│   ├── wiki
│   │   ├── _Footer.md
│   │   ├── _Sidebar.md
│   │   ├── Architecture-zh-CN.md
│   │   ├── Architecture.md
│   │   ├── Changelog-zh-CN.md
│   │   ├── Changelog.md
│   │   ├── CLI-and-doctor-zh-CN.md
│   │   ├── CLI-and-doctor.md
│   │   ├── Configuration-zh-CN.md
│   │   ├── Configuration.md
│   │   ├── Contributing-zh-CN.md
│   │   ├── Contributing.md
│   │   ├── FAQ-zh-CN.md
│   │   ├── FAQ.md
│   │   ├── Home-zh-CN.md
│   │   ├── Home.md
│   │   ├── Install-zh-CN.md
│   │   ├── Install.md
│   │   ├── Models-and-catalog-zh-CN.md
│   │   ├── Models-and-catalog.md
│   │   ├── Prompt-cache-zh-CN.md
│   │   ├── Prompt-cache.md
│   │   ├── Route-and-compliance-zh-CN.md
│   │   ├── Route-and-compliance.md
│   │   ├── Sign-in-and-accounts-zh-CN.md
│   │   ├── Sign-in-and-accounts.md
│   │   ├── Troubleshooting-zh-CN.md
│   │   └── Troubleshooting.md
│   ├── DETAIL.md
│   ├── DETAIL.zh.md
│   ├── WIKI.md
│   └── WIKI.zh-CN.md
├── .github
│   └── workflows
│       └── ci.yml
├── lib
│   ├── locales
│   │   ├── cli.d.ts
│   │   ├── cli.js
│   │   ├── cli.js.map
│   │   ├── pages.d.ts
│   │   ├── pages.js
│   │   └── pages.js.map
│   ├── account-controller.d.ts
│   ├── account-controller.js
│   ├── account-controller.js.map
│   ├── adapter.d.ts
│   ├── adapter.js
│   ├── adapter.js.map
│   ├── api-origin.d.ts
│   ├── api-origin.js
│   ├── api-origin.js.map
│   ├── bin.d.ts
│   ├── bin.js
│   ├── bin.js.map
│   ├── client.js
│   ├── client.js.map
│   ├── discover.d.ts
│   ├── discover.js
│   ├── discover.js.map
│   ├── doctor.d.ts
│   ├── doctor.js
│   ├── doctor.js.map
│   ├── images.d.ts
│   ├── images.js
│   ├── images.js.map
│   ├── index.d.ts
│   ├── index.js
│   ├── index.js.map
│   ├── jwt.d.ts
│   ├── jwt.js
│   ├── jwt.js.map
│   ├── modalities.d.ts
│   ├── modalities.js
│   ├── modalities.js.map
│   ├── oauth.d.ts
│   ├── oauth.js
│   ├── oauth.js.map
│   ├── pages.d.ts
│   ├── pages.js
│   ├── pages.js.map
│   ├── platform-dsh.d.ts
│   ├── platform-dsh.js
│   ├── platform-dsh.js.map
│   ├── prefix-fingerprint.d.ts
│   ├── prefix-fingerprint.js
│   ├── prefix-fingerprint.js.map
│   ├── probe.d.ts
│   ├── probe.js
│   ├── probe.js.map
│   ├── serialize.d.ts
│   ├── serialize.js
│   ├── serialize.js.map
│   ├── sse.d.ts
│   ├── sse.js
│   ├── sse.js.map
│   ├── store.d.ts
│   ├── store.js
│   └── store.js.map
├── locale
│   ├── en.json
│   └── zh.json
├── packages
│   └── siwc-core
│       ├── lib
│       │   ├── core
│       │   │   ├── account
│       │   │   │   ├── session.d.ts
│       │   │   │   ├── session.js
│       │   │   │   └── session.js.map
│       │   │   ├── engine
│       │   │   │   ├── client.d.ts
│       │   │   │   ├── client.js
│       │   │   │   └── client.js.map
│       │   │   ├── stream
│       │   │   │   ├── events.d.ts
│       │   │   │   ├── events.js
│       │   │   │   ├── events.js.map
│       │   │   │   ├── translator.d.ts
│       │   │   │   ├── translator.js
│       │   │   │   └── translator.js.map
│       │   │   ├── wire
│       │   │   │   ├── request.d.ts
│       │   │   │   ├── request.js
│       │   │   │   └── request.js.map
│       │   │   ├── ir.d.ts
│       │   │   ├── ir.js
│       │   │   └── ir.js.map
│       │   ├── locales
│       │   │   ├── errors.d.ts
│       │   │   ├── errors.js
│       │   │   └── errors.js.map
│       │   ├── account-types.d.ts
│       │   ├── account-types.js
│       │   ├── account-types.js.map
│       │   ├── catalog.d.ts
│       │   ├── catalog.js
│       │   ├── catalog.js.map
│       │   ├── constants.d.ts
│       │   ├── constants.js
│       │   ├── constants.js.map
│       │   ├── errors.d.ts
│       │   ├── errors.js
│       │   ├── errors.js.map
│       │   ├── hasher.d.ts
│       │   ├── hasher.js
│       │   ├── hasher.js.map
│       │   ├── i18n.d.ts
│       │   ├── i18n.js
│       │   ├── i18n.js.map
│       │   ├── index.d.ts
│       │   ├── index.js
│       │   ├── index.js.map
│       │   ├── oauth-types.d.ts
│       │   ├── oauth-types.js
│       │   ├── oauth-types.js.map
│       │   ├── store-types.d.ts
│       │   ├── store-types.js
│       │   ├── store-types.js.map
│       │   ├── thinking.d.ts
│       │   ├── thinking.js
│       │   └── thinking.js.map
│       ├── src
│       │   ├── core
│       │   │   ├── account
│       │   │   │   └── session.ts
│       │   │   ├── engine
│       │   │   │   └── client.ts
│       │   │   ├── stream
│       │   │   │   ├── events.ts
│       │   │   │   └── translator.ts
│       │   │   ├── wire
│       │   │   │   └── request.ts
│       │   │   └── ir.ts
│       │   ├── locales
│       │   │   └── errors.ts
│       │   ├── account-types.ts
│       │   ├── catalog.ts
│       │   ├── constants.ts
│       │   ├── errors.ts
│       │   ├── hasher.ts
│       │   ├── i18n.ts
│       │   ├── index.ts
│       │   ├── oauth-types.ts
│       │   ├── store-types.ts
│       │   └── thinking.ts
│       ├── LICENSE
│       ├── package.json
│       ├── README.md
│       ├── README.zh-CN.md
│       ├── tsconfig.build.json
│       └── tsconfig.json
├── scripts
│   ├── build-client.mjs
│   ├── probe-v220.mjs
│   ├── probe-wire.mjs
│   └── sync-wiki.mjs
├── src
│   ├── client
│   │   ├── account-controller.ts
│   │   ├── account-remote.ts
│   │   ├── card-form.ts
│   │   ├── card.css
│   │   ├── card.tsx
│   │   ├── controller.ts
│   │   ├── css.d.ts
│   │   ├── index.ts
│   │   └── locales.ts
│   ├── locales
│   │   ├── cli.ts
│   │   └── pages.ts
│   ├── account-controller.ts
│   ├── adapter.ts
│   ├── api-origin.ts
│   ├── bin.ts
│   ├── discover.ts
│   ├── doctor.ts
│   ├── images.ts
│   ├── index.ts
│   ├── jwt.ts
│   ├── modalities.ts
│   ├── oauth.ts
│   ├── pages.ts
│   ├── platform-dsh.ts
│   ├── prefix-fingerprint.ts
│   ├── probe.ts
│   ├── serialize.ts
│   ├── sse.ts
│   └── store.ts
├── tests
│   ├── golden
│   │   ├── adapter-abort-midstream.json
│   │   ├── adapter-auth-no-credentials.json
│   │   ├── adapter-http-500.json
│   │   ├── adapter-live-config-functions.json
│   │   ├── adapter-malformed-tool-call.json
│   │   ├── adapter-message-backfill.json
│   │   ├── adapter-midstream-plan-usage-limit.json
│   │   ├── adapter-midstream-rate-limit.json
│   │   ├── adapter-midstream-server-error.json
│   │   ├── adapter-null-data-typeless-completed.json
│   │   ├── adapter-plan-not-granted.json
│   │   ├── adapter-reasoning-text-separate-index.json
│   │   ├── adapter-refusal-deltas.json
│   │   ├── adapter-stream-closed-no-terminal.json
│   │   ├── adapter-terminal-cancels-transport.json
│   │   ├── adapter-text-stream-full-usage.json
│   │   ├── adapter-tool-call-named.json
│   │   ├── adapter-tool-delta-nameless.json
│   │   ├── adapter-transport-read-failure.json
│   │   ├── adapter-usage-sparse-completed.json
│   │   ├── adapter-usage-sparse-incomplete.json
│   │   ├── cache-encrypted-reasoning-replay.json
│   │   ├── cache-no-replay-state.json
│   │   ├── cache-session-header-absent.json
│   │   ├── cache-session-header-long-id.json
│   │   ├── cache-session-header-short-id.json
│   │   ├── serialize-cache-key-absent.json
│   │   ├── serialize-cache-key-session-id.json
│   │   ├── serialize-reasoning-include-default.json
│   │   ├── serialize-reasoning-include-high.json
│   │   ├── serialize-reasoning-include-none.json
│   │   ├── serialize-replay-history-other-model.json
│   │   ├── serialize-replay-history-same-model.json
│   │   ├── serialize-system-prompt-turn1.json
│   │   ├── serialize-system-prompt-turn2.json
│   │   ├── serialize-unsupported-file.json
│   │   ├── serialize-unsupported-image.json
│   │   ├── serialize-unsupported-nested-tool-result.json
│   │   ├── unsupported-file-stream.json
│   │   └── unsupported-image-stream.json
│   ├── account-controller.test.ts
│   ├── account-panel.test.ts
│   ├── adapter.test.ts
│   ├── admission-deadline.test.ts
│   ├── architecture-walker.ts
│   ├── architecture.test.ts
│   ├── bundle-identity.test.ts
│   ├── card-form.test.ts
│   ├── catalog-merge.test.ts
│   ├── core-client.test.ts
│   ├── core-hasher.test.ts
│   ├── core-image-carriage.test.ts
│   ├── core-request.test.ts
│   ├── core-session.test.ts
│   ├── core-translator.test.ts
│   ├── discovery.test.ts
│   ├── golden-capture.test.ts
│   ├── i18n.test.ts
│   ├── image-input.test.ts
│   ├── jwt.test.ts
│   ├── lifecycle.test.ts
│   ├── login-recovery.test.ts
│   ├── oauth.test.ts
│   ├── package-metadata.test.ts
│   ├── plugin.test.ts
│   ├── prefix-fingerprint.test.ts
│   ├── probe.test.ts
│   ├── prompt-cache.test.ts
│   ├── release-artifact.test.ts
│   ├── release-boundaries.test.ts
│   ├── reliability.test.ts
│   ├── security.test.ts
│   ├── serialize.test.ts
│   ├── sse.test.ts
│   ├── store-account-changed.test.ts
│   ├── store-fixture.ts
│   ├── support.ts
│   ├── thinking.test.ts
│   ├── unsupported-content.test.ts
│   └── vault-platform.test.ts
├── visual
│   └── icon.svg
├── AGENTS.md
├── CHANGELOG.md
├── CHANGELOG.zh-CN.md
├── CONTEXT.md
├── CONTRIBUTING.md
├── CONTRIBUTING.zh-CN.md
├── cordis.patch.yml
├── filetree.md
├── .gitignore
├── LICENSE
├── MEMORY.md
├── package-lock.json
├── package.json
├── README.md
├── README.zh-CN.md
├── SECURITY.md
├── SECURITY.zh-CN.md
├── tsconfig.build.json
├── tsconfig.client.json
├── tsconfig.json
└── vitest.config.ts
```
