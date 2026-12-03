# siwc-core

[English](README.md) | 简体中文

[dsh-chatgpt-siwc](https://github.com/calisweetleaf/dsh-siwc-native) 的可移植
引擎核心，后者是一个用于 Sign in with ChatGPT 的 DeepSeek Harness 插件。本包
**不含任何主机导入，也不含任何 `node:*` 导入**，因此同一套引擎可以作为净室
SIWC 参考实现运行在 Node、浏览器或其他运行时之上。

> 私有 workspace 包（`"private": true`），随 `dsh-chatgpt-siwc` 捆绑发布。
> 可以其子路径作为在任意宿主中接入 Sign in with ChatGPT 的净室参考。

## 包含内容

- 语义请求 IR（`core/ir.ts`）与 Responses 线上协议构建器
  （`core/wire/request.ts`），通过省略强制执行套餐用量契约。
- 目录合并、可见性/工具模型过滤与钳位上下文预算解析（`catalog.ts`）。
- 稳定的流事件模型（`core/stream/events.ts`）与 Responses SSE 转换器
  （`core/stream/translator.ts`）。
- 思考平滑器（`thinking.ts`）。
- 错误 / i18n 闭包（英文与简体中文）。
- 账户、存储与 OAuth 类型契约，包含用于在 RPC 边界剥离 `CatalogModel.raw` /
  `base_instructions` 的 `toSafeCatalogModel`。
- 与主机无关的引擎客户端（`core/engine/client.ts`）和账户会话
  （`core/account/session.ts`）。
- 可移植的 `Hasher`，自带无依赖的纯 TS SHA-256 默认实现，与 `node:crypto`
  逐字节一致。

## 缓存亲和性与前缀不变量

任何采用 `siwc-core` 的宿主都应保持以下三条缓存亲和性不变量，以使 ChatGPT
套餐路由稳定命中提示缓存：

1. **`session-id` HTTP 请求头 + `prompt_cache_key`：** 后端按 `session-id`
   HTTP 请求头固定缓存亲和性，而不只是请求体字段。只要存在会话 ID，
   `siwc-core/core/engine/client` 中的 `buildRequestInit` 就会同时发送与
   `body.prompt_cache_key`（`sessionId`，超过 64 字符时取
   `sha256Hex(sessionId)`）相等的 `'session-id'` 请求头。
2. **`systemPromptUpdate: 'in-history'`：** 宿主应声明
   `systemPromptUpdate: 'in-history'`，仅将**开头**的系统消息映射为顶层
   `instructions`，而把对话中途的系统提示更新作为 `developer` 项保留在原位
   （`role: 'system' | 'developer'` 的 `SiwcItem`），以免上方已缓存前缀失效。
3. **零前缀污染与省略 `service_tier`：** 模型目录、`serviceTier`、
   `contextBudget`、`modelOverrides` 或用量遥测中的任何内容都绝不能进入
   `instructions` 或 `input`。当 `serviceTier` 为 `'default'`（或不受支持）
   时，线上 JSON 请求体完全省略 `service_tier`。

## 平台机制以引用方式注入

核心不重新实现平台设施。主机以引用方式接入真实的存储 / OAuth 函数、错误判定，
以及平台哈希器（`node:crypto`）；当没有注入哈希器时，核心的纯 TS SHA-256
默认实现让 `prompt_cache_key` 和重放键在各运行时之间保持稳定。

```ts
import { setHasher } from 'siwc-core/hasher'
import { createHash } from 'node:crypto'

setHasher({ sha256Hex: input => createHash('sha256').update(input).digest('hex') })
```

## 边界

一个导入边界测试强制执行这一划分：本包的允许列表为空（不含主机 SDK，不含
`node:*`）。DSH 集成外壳位于主机包 `dsh-chatgpt-siwc`。

以 MIT 许可证授权。与 OpenAI 或 DeepSeek 无隶属或背书关系。
