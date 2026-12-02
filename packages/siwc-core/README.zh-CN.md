# siwc-core

[English](README.md) | 简体中文

[dsh-chatgpt-siwc](https://github.com/calisweetleaf/dsh-siwc-native) 的可移植
引擎核心，后者是一个用于 Sign in with ChatGPT 的 DeepSeek Harness 插件。本包
**不含任何主机导入，也不含任何 `node:*` 导入**，因此同一套引擎可以运行在
Node、浏览器或其他运行时之上。

> 包名为暂定名，处于 pre-1.0 阶段。公开名称与版本可能在稳定发布前变化。

## 包含内容

- 语义请求 IR 与 Responses 线上协议构建器。
- 稳定的流事件模型与 Responses SSE 转换器。
- 思考平滑器。
- 错误 / i18n 闭包（英文与简体中文）。
- 账户、存储与 OAuth 类型契约。
- 与主机无关的引擎客户端和账户会话。
- 可移植的 `Hasher`，自带无依赖的纯 TS SHA-256 默认实现，与 `node:crypto`
  逐字节一致。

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
