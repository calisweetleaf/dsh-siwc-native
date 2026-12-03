# 架构

[English](Architecture) | **简体中文**

本页说明插件的构成：两个包、每个模块负责什么、一次模型调用如何流经它们，以及出错时如何处理。面向想审阅或修改代码的读者。

## 两个包

本节介绍 DSH 集成外壳与可移植引擎之间的划分。

仓库是一个包含两个包的 npm workspace：

- **`dsh-chatgpt-siwc`**（仓库根目录，发布到 npm）是 DSH 集成外壳。它负责 Cordis 插件入口、提供方适配器、从 DSH 消息到请求的映射器、OAuth 与账户文件、设置卡片、发现工具和 CLI。
- **`siwc-core`**（`packages/siwc-core`，私有包，从不单独发布）是引擎。它负责请求模型、Responses 请求构建器、流翻译器、目录合并与过滤、账户会话、中英文错误词表和共享类型。

`siwc-core` 通过 `bundleDependencies` 随 npm tarball 一起发布，位于 `node_modules/siwc-core`。它不导入任何 DSH 包、React 或 Cordis，也不导入任何 `node:*` 模块；`tests/architecture.test.ts` 以空白名单强制这一点。引擎需要平台能力的地方（账户存储、OAuth 函数、DSH 的错误判定、哈希），由外壳把真实实现传进去。引擎自带的 SHA-256 是纯 TypeScript 实现，与 `node:crypto` 逐字节一致（`tests/core-hasher.test.ts`），因此 `prompt_cache_key` 和重放键在任何运行时上结果都相同；Node 外壳仍会注入 `node:crypto`。

## 各部分如何连接

本节用一张图给出模块关系，图后的表格包含同样的信息。

```mermaid
flowchart TB
  subgraph DSH["DeepSeek Harness"]
    Loop["Agent loop"]
    Picker["Model picker"]
    Card["Settings card (web client)"]
    Tools["Tool service"]
  end
  subgraph Plugin["dsh-chatgpt-siwc (src/)"]
    Entry["index.ts: Cordis entry"]
    Adapter["adapter.ts: ChatGptSiwcAdapter"]
    Mapper["serialize.ts: DSH messages to request model"]
    OAuth["oauth.ts, jwt.ts: sign-in, refresh, catalog fetch"]
    Store["store.ts: accounts file and lock"]
    Ctl["account-controller.ts: card remote calls"]
    Disc["discover.ts: siwc_discover"]
    CLI["bin.ts, doctor.ts: CLI"]
  end
  subgraph Core["siwc-core (bundled)"]
    Client["engine/client.ts: SiwcClient"]
    Wire["wire/request.ts: request builder"]
    Trans["stream/translator.ts"]
    Cat["catalog.ts"]
    Sess["account/session.ts"]
  end
  OpenAI["auth.openai.com and api.openai.com"]
  Loop --> Adapter
  Picker --> Entry
  Entry --> Adapter
  Card --> Ctl
  Tools --> Disc
  Adapter --> Mapper --> Wire
  Adapter --> Client
  Adapter --> Trans
  Client --> Cat
  Client --> OAuth
  Ctl --> Sess --> OAuth
  Disc --> OAuth
  CLI --> OAuth
  OAuth --> Store
  OAuth --> OpenAI
  Adapter --> OpenAI
```

| 模块 | 负责 |
| --- | --- |
| `src/index.ts` | 配置 schema 与校验；注册提供方路由及其目录条目、模型发现钩子、卡片的账户控制器、`siwc_discover` 工具和设置区块。只有 DSH 提供 `llm` 服务时插件才会加载；工具、设置和远程调用服务都是可选的。 |
| `src/adapter.ts` | DSH 的 `LlmAdapter`：认证、推理力度与服务层级的判定、带准入截止时间的请求、`401` 和 `400` 处理、用量窗口采集、把流映射为 DSH 分块，以及错误映射。 |
| `src/images.ts` | 从 DSH 为每个附件读取一个图片请求版本（`readImageRequest`，回退 `readImage`），按引用和文件头魔数校验 PNG/JPEG/WEBP/GIF，单张图片上限 20 MiB，并隐去附件存储自身的错误文本。不导入任何 DSH 包。 |
| `src/serialize.ts`、`src/modalities.ts` | 把 DSH 的请求转换为引擎的请求模型，区分开头与后续的系统消息，附加重放记录，对声明支持图片输入的模型在用户消息中把表面图片编码为 `input_image` `data:` URL，并把文件、工具结果中的附件、已卸载图片及非图片模型的附件替换为 DSH 的占位文本。 |
| `src/oauth.ts`、`src/jwt.ts`、`src/pages.ts` | 发现、带本地回环监听器及其页面的登录流程、令牌交换与刷新、ID 令牌校验、退出登录，以及目录请求。 |
| `src/store.ts`、`src/platform-dsh.ts` | 账户文件与主机文件、原子写入和跨进程锁；存在 DSH 的 `dsh-atomic-write` 和 `dsh-home-paths` 时使用它们，否则使用独立的回退实现。 |
| `src/api-origin.ts` | 套餐令牌只能发往 `https://api.openai.com` 或本地回环主机的规则。 |
| `src/account-controller.ts` | 卡片的远程调用：`getStatus`、`refreshCatalog`、`startSignIn`、`cancelSignIn`、`signOut`、`diagnose`。 |
| `src/discover.ts` | `siwc_discover` 工具和 CLI 的 `discover` 报告。不导入任何 DSH 包。 |
| `src/bin.ts`、`src/doctor.ts`、`src/locales/` | CLI 及其英文和简体中文文本。 |
| `src/client/` | 设置卡片，由 `scripts/build-client.mjs` 构建为 `lib/client.js`。 |
| `packages/siwc-core/src/core/wire/request.ts` | 构建 `POST /v1/responses` 请求体；套餐路线不接受的内容在构造上就不存在。 |
| `packages/siwc-core/src/core/stream/translator.ts` | 把 Responses 服务器推送事件转换为一小组稳定事件：块开始与结束、文本、推理、工具调用增量、用量、结束，以及针对未知事件的诊断。 |
| `packages/siwc-core/src/core/engine/client.ts` | `SiwcClient`：请求头、准入失败分类、目录缓存与合并，以及按模型的数据（推理力度、上下文窗口）。 |
| `packages/siwc-core/src/catalog.ts` | 按 slug 合并、可见性过滤、有效上下文窗口。 |
| `packages/siwc-core/src/core/account/session.ts` | 卡片背后的账户状态，包括安全的目录投影和用量窗口。 |

## 一次模型调用的步骤

本节跟随一个请求，从 DSH 到 OpenAI 再返回。

1. **认证。** 读取活动账户，确保访问令牌有效（需要时刷新）。如果没有授予套餐用量，在本地以 `AUTH` 拒绝。
2. **解析模型。** 在已保存的目录中查找模型。为本次调用选择的推理力度必须在目录列表中，否则以 `UNSUPPORTED_REASONING_EFFORT` 失败；模型未列出的默认推理力度会被丢弃。判定是否适用 `service_tier: "priority"`。
3. **构建请求体。** 把 DSH 消息映射为请求模型，再构建 Responses 请求体（[路由与合规](Route-and-compliance-zh-CN#一次模型调用包含什么)列出了每个字段）。
4. **带截止时间发送。** 携带 bearer 令牌和 `session-id` 请求头发送。等待响应头的时间受 `streamIdleTimeoutMs` 限制。
5. **处理拒绝。** `401` 触发一次强制令牌刷新和一次重试。指明 `service_tier` 的 `400` 会把该层级记录为该模型不支持，并去掉它重试一次。其他非成功状态按以下顺序分类：套餐用量错误、上下文窗口溢出、配额、`401`、`429`、其他。
6. **读取响应头。** 保存白名单内的用量窗口响应头。
7. **流式处理。** 解析服务器推送事件，转换为引擎事件，再输出 DSH 分块：文本、推理、工具调用、用量。字节空闲看门狗会以 `TIMEOUT` 结束一个沉默的流。
8. **结束。** 把用量报告给 DSH（单独列出缓存 token），计入本地用量计，并把加密推理附加到消息上，供下一轮重放。

## 出错时的行为

本节记录适配器在出错时的选择及原因。

- **收到响应头之前不重试。** 如果连接在收到任何响应头之前失败或超时，插件不会重试。它无法知道 OpenAI 是否已经收到这个 POST，再发一次可能会重复消耗套餐用量。错误为 `TIMEOUT`（会写明时间预算）或 `TRANSPORT`。`tests/admission-deadline.test.ts` 覆盖了这一点。
- **`401` 和 `400 service_tier` 各最多重试一次。** 都不会循环。
- **流在没有终止事件的情况下结束** 为 `TRANSPORT`。没有响应体的响应为 `MALFORMED_RESPONSE`。
- **OpenAI 的套餐用量拒绝** 会变为 `QUOTA`（达到用量上限）或 `AUTH`（不具备资格、未授予或暂不可用），消息会指向 **管理用量**。
- **未知的流事件** 作为诊断报告并跳过，所以 OpenAI 新增的事件类型不会中断流。

错误码及处理方法见[故障排查](Troubleshooting-zh-CN)。

## 测试覆盖了什么，没覆盖什么

本节区分自动化测试能证明的内容和只有实时运行才能显示的内容。

测试套件共 37 个文件、672 个测试（发布验证在 Node 24.22.1 上完成，记录于 `CONTEXT.md`），CI 在 Node 22 和 24 上运行。测试使用注入的替身，从不访问真实端点：请求约定及其字节稳定性、按模型门控的图片输入与卸载预算、目录合并、`service_tier` 回退及其排在 `401` 之后的顺序、流翻译、ID 令牌校验、针对真实本地回环监听器的端到端 OAuth、磁盘上无 `@deepseek-ai/*` 时的独立 CLI 运行、插件注册、设置卡片，以及中英文一致性。40 个黄金夹具固定了请求字节和流分块。

真实登录、真实撤销和真实推理从不属于测试套件，它们是操作者手动执行的步骤。实时结果见[提示缓存](Prompt-cache-zh-CN#实测结果)。

## 存在但未接入 DSH 的部分

本节说明读者可能在代码中看到、并感到疑惑的导出代码。

- **`ThinkingSmoother`**（`siwc-core/thinking`）：一个为显示而控制推理文本节奏的呈现引擎。它被导出了，但卡片没有使用。
- **前缀指纹**（`src/prefix-fingerprint.ts`）：一个诊断工具，为每个请求中与缓存相关的前缀生成指纹，并与报告的缓存 token 对照。适配器把它作为可选项接受；DSH 入口没有启用它。
- **开发探针**（`src/probe.ts`、`scripts/probe-wire.mjs`、`scripts/probe-v220.mjs`）：实时测量脚本，不包含在 npm 包中。
