# siwc-core

English | [简体中文](README.zh-CN.md)

The portable engine core of [dsh-chatgpt-siwc](https://github.com/calisweetleaf/dsh-siwc-native),
a DeepSeek Harness plugin for Sign in with ChatGPT. This package has **zero host
imports and zero `node:*` imports**, so the same engine runs under Node, a
browser, or another runtime as a clean-room SIWC reference.

> Private workspace package (`"private": true`), bundled inside
> `dsh-chatgpt-siwc`. Use its subpaths as a clean-room reference for wiring
> Sign in with ChatGPT into any harness.

## What's inside

- A semantic request IR (`core/ir.ts`) and the Responses wire builder
  (`core/wire/request.ts`), enforcing the plan-usage contract by omission.
- Catalog merge, visibility/utility filtering, and clamped context-budget
  resolution (`catalog.ts`).
- A stable stream-event model (`core/stream/events.ts`) and a Responses SSE
  translator (`core/stream/translator.ts`).
- A thinking smoother (`thinking.ts`).
- An error / i18n closure (English and Simplified Chinese).
- Account, store, and OAuth type contracts, including `toSafeCatalogModel` to
  strip `CatalogModel.raw` / `base_instructions` at RPC boundaries.
- A host-agnostic engine client (`core/engine/client.ts`) and account session
  (`core/account/session.ts`).
- A portable `Hasher` with a dependency-free pure-TS SHA-256 default that is
  byte-identical to `node:crypto`.

## Cache-affinity & prefix invariants

Any harness adopting `siwc-core` should preserve three cache-affinity
invariants so the ChatGPT plan route hits the prompt cache consistently:

1. **`session-id` HTTP header + `prompt_cache_key`:** The backend pins cache
   affinity on the `session-id` HTTP header, not the body field alone.
   `buildRequestInit` in `siwc-core/core/engine/client` emits `'session-id'`
   equal to `body.prompt_cache_key` (`sessionId`, or `sha256Hex(sessionId)` when
   longer than 64 chars) whenever a session id is present.
2. **`systemPromptUpdate: 'in-history'`:** Hosts must declare
   `systemPromptUpdate: 'in-history'` and map only **leading** system messages
   to top-level `instructions`, leaving mid-conversation system updates in place
   as `developer` items (`SiwcItem` with `role: 'system' | 'developer'`) so the
   prefix above them stays cached.
3. **Zero prefix contamination & `service_tier` omission:** Nothing from the
   model catalog, `serviceTier`, `contextBudget`, `modelOverrides`, or usage
   telemetry may ever enter `instructions` or `input`. When `serviceTier` is
   `'default'` (or unsupported), `service_tier` is omitted completely from the
   JSON wire body.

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
