# siwc-core

English | [简体中文](README.zh-CN.md)

The portable engine core of [dsh-chatgpt-siwc](https://github.com/calisweetleaf/dsh-siwc-native),
a DeepSeek Harness plugin for Sign in with ChatGPT. This package has **zero host
imports and zero `node:*` imports**, so the same engine runs under Node, a
browser, or another runtime.

> Provisional package name, pre-1.0. The public name and version may change
> before a stable release.

## What's inside

- A semantic request IR and the Responses wire builder.
- A stable stream-event model and a Responses SSE translator.
- A thinking smoother.
- An error / i18n closure (English and Simplified Chinese).
- Account, store, and OAuth type contracts.
- A host-agnostic engine client and account session.
- A portable `Hasher` with a dependency-free pure-TS SHA-256 default that is
  byte-identical to `node:crypto`.

## Platform mechanisms are injected by reference

The core does not reimplement platform facilities. The host wires in the real
store / OAuth functions, error predicates, and a platform hasher (`node:crypto`);
the core's pure-TS SHA-256 default keeps `prompt_cache_key` and replay keys
stable across runtimes when no hasher is injected.

```ts
import { setHasher } from 'siwc-core/hasher'
import { createHash } from 'node:crypto'

setHasher({ sha256Hex: input => createHash('sha256').update(input).digest('hex') })
```

## Boundary

An import-boundary test enforces the split: this package's allowlist is empty
(no host SDK, no `node:*`). The DSH integration shell lives in the host package
`dsh-chatgpt-siwc`.

MIT licensed. Not affiliated with or endorsed by OpenAI or DeepSeek.
