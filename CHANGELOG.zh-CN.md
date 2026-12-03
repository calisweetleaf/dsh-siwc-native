# 更新日志

[English](CHANGELOG.md) | **简体中文**

`dsh-chatgpt-siwc` 的所有重要变更。格式遵循
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/)；版本遵循
[语义化版本](https://semver.org/spec/v2.0.0.html)。

## 2.3.0 — 2026-12-03

### 新增

- **按模型门控的图片输入。** 用户消息中的表面图片现在会以 `input_image`
  `data:` URL 发送（前置宿主的 `requestImageHandleText`），前提是该模型的目录条目
  声明支持 `image` 输入（`SERIALIZABLE_INPUT_MODALITIES` 现为 `['text', 'image']`）。
  图片字节按本路由的 `imageRequestTarget`（保持源尺寸，编码后不超过 20 MiB）从 DSH
  附件服务读取（`readImageRequest`，回退 `readImage`）。图片只出现在用户输入项中、
  位于顶层 `instructions` 之后，因此缓存的系统前缀不受影响
  （`src/images.ts`、`src/serialize.ts`、`src/adapter.ts`、`src/index.ts`）。
- **发送前校验：** 仅支持 PNG/JPEG/WEBP/GIF，同时校验引用声明与返回字节的文件头；
  单张不超过 20 MiB；单次请求图片 base64 合计不超过 64 MiB，超出时以
  `IMAGE_OFFLOAD_REQUIRED` 失败，由 DSH 卸载最早的图片后重试。其他失败为
  `UNSUPPORTED_CONTENT`；附件存储自身的错误文本（可能包含宿主路径）不会透出，
  图片字节从不写入日志或错误信息。

### 变更

- 目录未声明图片输入的模型、已卸载的图片、文件以及工具结果内的附件，仍使用宿主的
  文本投影；不含图片的请求与 2.2.0 逐字节一致（全部黄金样例不变）。
- `siwc_discover`：`surfaceImageInput: true`；仅当已知目录中没有声明图片输入的模型时
  `textOnlyInput` 为 `true`；每个 `models.items[]` 条目新增 `imageInput`。

### 修复

- 独立 CLI 模块边界（`src/modalities.ts`）：将 `SERIALIZABLE_INPUT_MODALITIES` 拆入零导入叶模块并由 `src/serialize.ts` 重新导出，确保在由 `pnpm` 安装的 DSH profile（`@deepseek-ai/*` 由运行时提供而非落盘）下，`lib/bin.js` 与 `lib/discover.js` 可独立正常运行。
- 恢复 2.0.2（`cf9c5d7`）中丢失的本地化 `catalogAccountChanged` 错误：
  `AccountsStore.saveModels` 抛出
  `SiwcError.fromKey('catalogAccountChanged', 'CATALOG_ACCOUNT_CHANGED')`，使用 rc.3 的
  中英文文本。两处用量记录错误同样处理（`USAGE_ACCOUNT_CHANGED`、
  `USAGE_WINDOW_ACCOUNT_CHANGED`）；其调用方仍会吞掉这些错误，因此除文本外行为不变。
- 缓存实测算术：会话 B 为 17,641,483 总量中 17,071,616 命中 = **96.8%**（此前向上取整为
  97%）。记录的 491,419 未命中对不上（命中 + 未命中 = 17,563,035，少 78,448）；差额原因
  不明，现已在 README、Wiki、DETAIL 与 CONTEXT 中如实说明。
- `CONTEXT.md` 曾称 2.2.0 报告 `textOnlyInput: false` / `surfaceImageInput: true`；
  2.2.0 实际报告的恰好相反。已更正。

## 2.2.0 — 2026-12-02

2.2.0 新增带目录门控和单次 `400` 回退的快速服务层级（`serviceTier`）、
跨全部三个写入路径共享的按 slug 合并目录持久化、全局 `contextBudget` 与单模型
`modelOverrides` 钳位、`includeHiddenModels` 与工具模型排除、被动用量窗口
响应头采集、设置卡片目录与遥测面板、实时 DSH 会话提示缓存实测（**96.8–98%**）、
工作流 C 实时 `priority`/切换探针，以及精简后的双语 GitHub Wiki。

### 线上协议与核心（`siwc-core`）

- **速度层级（`serviceTier`）：** `SiwcRequest.serviceTier`（`'priority'`）
  仅在显式请求且符合条件时于 `buildResponsesRequest` 中发出
  `service_tier: 'priority'`；`'default'` 完全省略 `service_tier`，相对 `2.1.0`
  保持零字节线上协议差异（`packages/siwc-core/src/core/ir.ts`、
  `packages/siwc-core/src/core/wire/request.ts`、`src/serialize.ts`）。
- **共享目录合并与预算辅助（`siwc-core/catalog`）：** 提供
  `mergeCatalogModels`、`filterVisibleCatalogModels`、
  `resolveEffectiveContextWindow` 与 `UTILITY_MODEL_SLUGS`
  （`packages/siwc-core/src/catalog.ts`、`packages/siwc-core/package.json`）。
  瘦 `data[]` 响应按 `slug` 合并到已有行而不抹掉能力字段，且本地
  `unsupportedServiceTiers` 跨刷新保留。已接入全部三个目录写入路径：
  `SiwcClient.rebuildCatalog()`、`dsh-chatgpt-siwc models` 与 `refreshDirect()`。
- **安全 RPC 投影（`SafeCatalogModel` / `toSafeCatalogModel`）：** 在账户会话
  边界剥离 `CatalogModel.raw` 与 `base_instructions`
  （`packages/siwc-core/src/account-types.ts`、
  `packages/siwc-core/src/core/account/session.ts`）。

### 适配器、配置与发现

- **目录门控与单次 `400 service_tier` 回退：** `src/adapter.ts` 仅在配置为
  `'priority'`、模型 `CatalogModel.serviceTiers` 声明支持且未记入
  `unsupportedServiceTiers` 时才发送 `service_tier: 'priority'`。遇到点名
  `service_tier` 的 HTTP `400`（明确排在 `401` 刷新重试之后）时，排空响应体、
  将该 slug 的 `'priority'` 持久化到 `unsupportedServiceTiers`、移除
  `service_tier` 并重试一次（`src/adapter.ts`）。
- **上下文预算与钳位：** 在 `PluginConfig`、`Config`、`resolveConfig()` 与
  `validateConfig()` 中新增 `serviceTier`、`contextBudget` 与
  `includeHiddenModels`。优先级为 `modelOverrides[slug].contextWindow` >
  `contextBudget` > 目录 `contextWindow`，始终钳位至 `<= catalog.contextWindow`。
  `maxContextWindow` 仅作目录事实记录，绝不暴露到选择器（`src/index.ts`、
  `src/adapter.ts`、`packages/siwc-core/src/core/engine/client.ts`）。
- **隐藏模型与离线发现回退：** `fetchModels()`（`src/oauth.ts`）保留非
  `list` 行及 `visibility`（仅丢弃 `supported_in_api === false`），同时解析
  `description`、按力度 `effortDescriptions`、`maxContextWindow` 与
  `serviceTiers`。读取时 `filterVisibleCatalogModels` 默认隐藏
  `visibility: 'hide'` 模型，并保持排除 `codex-auto-review` / `gpt-reserve`
  （除非列入 `modelOverrides`）。`registerModelDiscovery` 在网络错误或超时时
  回退至 `adapter.cachedDiscoveryModels()`（`src/index.ts`）。
- **被动用量窗口响应头采集：** 从 `/v1/responses` 响应中采集白名单内的非机密
  `x-codex-primary-*`、`x-codex-secondary-*` 与 `x-ratelimit-*` 响应头到
  `lastUsageWindow` 与 `AccountsStore.recordUsageWindow()`（`src/adapter.ts`、
  `src/store.ts`）。
- **`discover.ts` 能力标志修正：** 直接从 `src/serialize.ts` 的
  `SERIALIZABLE_INPUT_MODALITIES` 派生 `textOnlyInput` 与 `surfaceImageInput`
  （当前为 `textOnlyInput: true`、`surfaceImageInput: false`、`fileInput: false`、
  `toolResultAttachmentInput: false`），并应用读取时可见性过滤（`src/discover.ts`）。

### 设置卡片与账户 RPC

- **账户 RPC（`@Remote refreshCatalog()` 与安全状态）：**
  `SiwcAccountController`（`src/account-controller.ts`）与严格 `zod`
  客户端编解码器（`src/client/account-remote.ts`）投影 `SafeCatalogModel[]`、
  `catalogUpdatedAt` 与 `usageWindow`，并暴露带 HTTP `304` 与空目录保护的
  `refreshCatalog()`。
- **设置卡片（`src/client/`）：** `SiwcConfigForm` 新增 `serviceTier`
  （附带快速模式 2 倍消耗提示）、`contextBudget`、`includeHiddenModels` 与
  带校验的 `modelOverrides` JSON 编辑器；`SiwcAccountPanel` 新增**缓存命中率 %**、
  账户级**缓存模型目录**表与**刷新目录**按钮，以及条件渲染的**观测到的用量窗口**
  面板（`null` 时隐藏）。

### 实时实测与文档

- **实时 DSH 会话提示缓存实测：** `10,353,568` tokens 时为 **98%**，
  `17,641,483` tokens 时为 **96.8%**（`17,071,616` 命中缓存；由 97% 更正——记录的
  `491,419` 未命中使总量中有 `78,448` 个 token 原因不明）；
  同任务 Codex CLI A/B 对比另行独立进行（`docs/WIKI.zh-CN.md`、
  `README.zh-CN.md`、`docs/DETAIL.zh.md`）。
- **工作流 C 实时探针（`scripts/probe-v220.mjs`，不随包发布）：** 对
  `gpt-6.2-astra` 的单轮 `service_tier: 'priority'` 探针返回 HTTP `200`
  （`1,391 ms`，`response.created` 为 `auto`，`response.completed` 为
  `default`，带 `x-codex-safety-buffering-enabled: true`、
  `x-codex-safety-buffering-faster-model: gpt-6-luna`）；四轮会话中途切换探针
  确认 Turn 2 达到 `52.32%` 热命中（`2,176 / 4,159` tokens），并在切换
  `serviceTier`（Turn 3）或模型（Turn 4）时落在冷缓存（`0` 命中）。
- **Wiki 精简与双语同步：** 通过 `scripts/sync-wiki.mjs` 将
  `dsh-siwc-native.wiki` 精简为 `Home.md` + `Home-zh-CN.md`（删除 12 个旧页面并
  重写相对链接），刷新 `docs/WIKI.zh-CN.md` 中的 `source_sha256`，并在
  `tests/release-artifact.test.ts` 中加入 `CHANGELOG.zh-CN.md`。

## 2.1.0 — 2026-12-02（已发布：`v2.1.0`，npm `latest`）

2.1.0 是基于 `0.2.1-rc.5` 引擎线构建并已发布的基线版本（`v2.1.0` tag，npm `latest`）。npm 上的 `2.0.x`
版本以 2.0 标签发布了 rc.5 的*源码*；下面的引擎工作（35 个补丁）从未发布过。
本版本把那棵完成的树移植到 `main`，把不含宿主的引擎提取为捆绑的 `siwc-core`
包，并补上 2.0.0 中曾被 2.0.2 回退的那一项可靠性行为。

按工作落地的阶段分组。每条声明都带出处。

### 可靠性

- **提示缓存亲和性通过请求头发送，而不只是请求体。**`session-id` 请求头携带与
  `prompt_cache_key` 相同的值，因为后端按请求头固定缓存亲和性
  （`packages/siwc-core/src/core/engine/client.ts`、`buildRequestInit`；
  `tests/prompt-cache.test.ts`）。
- **系统提示不再在对话中途重写自己。**`systemPromptUpdate: 'in-history'`；
  只有开头的系统消息成为 `instructions`，后面的在原位保留为 developer 消息
  （`src/adapter.ts`、`src/serialize.ts`；`tests/prompt-cache.test.ts`）。
- **加密推理被重放，而不是重新推理。**力度不是 `none` 时请求
  `include: ['reasoning.encrypted_content']`；已完成的推理项只在重放键
  （账户 + 模型）匹配时才在工具调用前重新插入（`src/serialize.ts`；
  `tests/prompt-cache.test.ts`）。
- **提供方的上下文溢出失败映射到宿主的规范码** `CONTEXT_WINDOW_EXCEEDED`，
  覆盖准入时、流中途和带内措辞（`tests/reliability.test.ts`）。
- **模型不支持的已配置默认力度会被省略**，而不是悄悄降级；显式的按请求力度
  保持严格（`tests/reliability.test.ts`）。
- **流空闲看门狗**，回退值 `300_000` ms，尊重显式的 `streamIdleTimeoutMs`
  覆盖并接受心跳流量（`src/adapter.ts`、`src/sse.ts`；
  `tests/reliability.test.ts`、`tests/sse.test.ts`）。
- **重试策略与可重试码分类。**5xx/408 映射为可重试的 `SERVER`；被门控的刷新
  会以 `SERVER` 浮现并带 `providerRetryAfterMs` 提示；其他状态码保持规范的
  `HTTP_<status>` 形式（`src/adapter.ts`；`tests/reliability.test.ts`）。
- **前缀缓存指纹记录器。**已缓存前缀的稳定指纹加上提供方报告的
  `cached_tokens`，让缓存未命中可观测而不是靠推断（`src/prefix-fingerprint.ts`；
  `tests/prefix-fingerprint.test.ts`，20 个测试）。
- **响应头前准入截止**（从已发布的 2.0.0 移植，2.0.2 曾回退）。等待 HTTP
  响应头的时间由与空闲看门狗相同的预算限定。响应头之前的失败是 `TIMEOUT`
  （具名，带以 ms 计的预算）或 `TRANSPORT`，且**绝不重试**——一个从未返回
  响应头的 POST 可能已经花掉了套餐用量。明确 401 之后的那一次强制刷新重试
  保留。无响应体的 2xx 现在是 `MALFORMED_RESPONSE`，不再走非 2xx 准入分类器；
  以 socket 拒绝形式到达流读取的中止会以 `ABORTED` 而不是 `TRANSPORT` 结束
  （`src/adapter.ts`；`tests/admission-deadline.test.ts`，8 个测试）。

### 认证加固

- **回调 state 与 argv 加固**，作用于本地回环登录路径
  （`src/oauth.ts`；`tests/oauth.test.ts`、`tests/security.test.ts`）。
- **刷新时重新验证 ID 令牌**，而不只在首次登录时
  （`src/jwt.ts`、`src/oauth.ts`；`tests/jwt.test.ts`、`tests/oauth.test.ts`）。
- **终态刷新码结束重试循环。**`invalid_grant`、`invalid_token`、
  `invalid_refresh_token`、`token_expired`、`refresh_token_expired`、
  `refresh_token_invalidated`、`refresh_token_reused` 要求重新认证，
  而不是再兑换一次（`packages/siwc-core/src/errors.ts`、
  `REAUTHENTICATION_CODES` / `requiresReauthentication`；`tests/oauth.test.ts`）。
- **`earliestRefreshAt` 门控**防止对被门控端点的刷新风暴
  （`src/oauth.ts`；`tests/oauth.test.ts`）。
- **轮换的刷新令牌只兑换一次**，跨进程内调用方、不同 store 实例和不同操作
  系统进程；兑换失败时已存储的令牌集保持完好（`src/store.ts`、`src/oauth.ts`；
  `tests/security.test.ts`，包括一个真实的跨进程测试）。
- **令牌来源白名单。**bearer 令牌只会被发送到 `https://api.openai.com` 或
  精确的本地回环宿主；形似后缀、userinfo 花招、末尾点号、非默认端口、向公开
  来源的明文传输、以及 Codex 后端，全部以 `INVALID_CONFIG` 拒绝
  （`src/api-origin.ts`；`tests/security.test.ts`，57 个测试）。
- **套餐用量是授予，不是身份。**授予的 `chatgpt.tokens.use.direct` 作用域
  才是用量开关；只登录什么也启用不了（`src/oauth.ts`、`src/store.ts`）。
- **Vault 平台注入**让凭证存储留在宿主自己的平台机制上
  （`src/platform-dsh.ts`；`tests/vault-platform.test.ts`）。

### 模型目录

- **实时发现，没有静态列表。**按账户调用 `GET /v1/models`，本地缓存并有离线
  回退；力度取自目录条目，绝不编造（`src/oauth.ts`、`src/index.ts`；
  `tests/oauth.test.ts`）。
- **目录 TTL、ETag 与新鲜度**（`CATALOG_TTL_MS = 5 * 60 * 1000`），过时的索引
  会被重新验证而不是被信任（`packages/siwc-core/src/constants.ts`、
  `src/oauth.ts`；`tests/oauth.test.ts`）。
- **保留原始目录行**，用于容量和可见性决策（`src/oauth.ts`；
  `tests/oauth.test.ts`）。
- **按模型覆盖**上下文窗口和声明的力度（`src/index.ts`、`modelOverrides`；
  `tests/plugin.test.ts`）。
- **配额、空响应与 medium 分类**把提供方措辞映射到宿主分类法
  （`QUOTA`、`RATE_LIMIT`、`SERVER`），不做猜测（`src/adapter.ts`；
  `tests/reliability.test.ts`）。

### 用户体验

- **思考平滑器**——推理增量在显示时被平滑，不改变底层内容
  （`packages/siwc-core/src/thinking.ts`；`tests/thinking.test.ts`，14 个测试）。
- **本地用量计**——按账户的用量合计（请求、输入、缓存读取、输出、推理 token）
  保存在本地，绝不发送到任何地方（`packages/siwc-core/src/account-types.ts`、
  `UsageTotals`；`tests/account-controller.test.ts`）。
- **设置卡片与账户面板**用当前语言渲染可识别的尝试失败并提供重试，卸载前会
  等待待处理的登录启动取消（`src/client/`；`tests/card-form.test.ts`、
  `tests/account-panel.test.ts`、`tests/release-boundaries.test.ts`）。
- **双语 CLI、doctor 与 discover 输出**——`--lang zh|en`，否则按
  `LC_ALL` → `LC_MESSAGES` → `LANG`（`src/i18n.ts` 迁移到
  `packages/siwc-core/src/i18n.ts`，CLI 文案位于 `src/locales/cli.ts`；
  `tests/i18n.test.ts`）。
- **附件投影是宿主策略。**图片和文件块由宿主映射器投影为文本，对路由无法
  携带的内容的拒绝保持显式（`src/serialize.ts`；
  `tests/unsupported-content.test.ts`）。

### 发现与插件就绪

- **包与 DSH 发现元数据**（`package.json`、`locale/en.json`、
  `locale/zh.json`、`visual/icon.svg`）：新增 `icon: "./visual/icon.svg"`、
  `exports["./discover"]`、`dsh.manifestVersion: 1`、
  `dsh.bundle.listedByDefault: true`、`dsh.bundle.patch`、`dsh.client`，
  以及指向 `docs/DETAIL.md` / `docs/DETAIL.zh.md` 的双语插件描述。
- **`siwc_discover` DSH 工具**（`src/discover.ts`，在 `src/index.ts` 中通过
  `ctx.inject(['tools'], ...)` 可选注册，同时保持 `inject = ['llm']` 不变）：
  与宿主无关、不含令牌、不含 PII 的插件身份、认证/套餐就绪状态、缓存或实时模型、
  线上协议能力与回调诊断检查（`action`、`refresh`、`lang`；只要
  `refresh !== true` 即并发安全），经 `dsh-chatgpt-siwc` 与
  `dsh-chatgpt-siwc/discover` 导出（`discoverSiwc`、`createSiwcDiscoveryTool`、
  `SIWC_DISCOVERY_TOOL_NAME`、`SIWC_DISCOVERY_PARAMETERS_SCHEMA`、
  `SIWC_DISCOVERY_OUTPUT_SCHEMA`）。
- **CLI `discover` 命令**（`src/bin.ts`、`src/locales/cli.ts`）：
  `dsh-chatgpt-siwc discover [--refresh] [--json] [--store <path>] [--lang zh|en]`。
- **协调 `src/index.ts` 中过时注释**：路由注释更新为 `siwc-dsh-core`，
  `streamIdleTimeoutMs` 文档注释更新为 `300000 ms (300 seconds)`（`src/index.ts`）。

### 在线探针

- **由操作者把关的线上探针**（`src/probe.ts`、`scripts/probe-wire.mjs`；
  `tests/probe.test.ts`，19 个测试）。原始捕获响应头和未知 SSE 事件并做脱敏。
  **探针被排除在发布 tarball 之外**（`package.json` `files` 取反项，由
  `tests/package-metadata.test.ts` 强制执行），且尚未进行过任何实时运行——
  那需要操作者在场并明确放行。

### 核心提取（`siwc-core`）

引擎现在是一个独立的 workspace 包 `packages/siwc-core`，**零宿主导入、零
`node:*` 导入**。宿主外壳**按引用**接入真实的平台机制，而不是由核心重新
实现它们。

- **导入边界测试**，核心白名单为空，宿主白名单具名且只许收缩
  （`tests/architecture.test.ts`、`tests/architecture-walker.ts`）。
- **Golden fixture** 钉住线上字节和流块——40 个 fixture，在整个提取过程中
  全部字节一致（`tests/golden-capture.test.ts`）。
- **语义请求 IR**（`core/ir.ts`）与 **Responses 线上协议构建器**
  （`core/wire/request.ts`、`buildResponsesRequest`）——套餐契约在一处用省略
  强制执行。
- **稳定的流事件模型**（`core/stream/events.ts`）与 **Responses SSE 翻译器**
  （`core/stream/translator.ts`）。
- **引擎客户端**（`core/engine/client.ts`、`SiwcClient`）与**账户会话**
  （`core/account/session.ts`）。
- **错误/i18n 闭包**（`errors.ts`、`i18n.ts`、`locales/errors.ts`）与
  **账户/store/oauth 契约类型**移出宿主外壳；宿主副本被删除，而不是留 shim。
- **可移植哈希器**（`hasher.ts`）：无依赖的纯 TS SHA-256，与 `node:crypto`
  字节一致，可通过 `setHasher` 注入（`tests/core-hasher.test.ts`）。
- **核心内的内联图片携带。**`SiwcInlineImage`（`{ mediaType, base64 }`）在其
  于文本和工具输出之间的确切位置渲染为 `input_image` 内容部件。拒绝守卫是
  *收窄*而不是消失：裸图片引用、文件部件、工具结果内的附件、以及 `tool` 项上
  的附件，仍全部以相同的码和消息拒绝。核心不做 I/O，也不持有 store
  （`tests/core-image-carriage.test.ts`，16 个测试）。**宿主映射器尚未填充
  这些字节，所以 2.1.0 在线上协议仍是纯文本。**

### 打包与发布

- **版本 2.1.0。**npm `latest` 是 2.0.2，更低的版本无法以 `latest` 发布。
- **`siwc-core` 被捆绑。**它是私有 workspace 包，不在 npm 上，所以
  `bundleDependencies: ["siwc-core"]` 把 `node_modules/siwc-core` 随 tarball
  一起发布；没有它，每次安装都会在导入时失败（由
  `tests/package-metadata.test.ts` 强制执行）。
- **只有插件本身可发布。**`packages/siwc-core/package.json` 现在标记为
  `private: true`，因此内部引擎绝不会作为第二个公开产品被发布。对外发布的
  产品仍是 `dsh-chatgpt-siwc`，只有一条 Cordis 行（`id`/`name` 为
  `dsh-chatgpt-siwc`，provider 为 `siwc-dsh-core`）和一个 `bin`。已验证捆绑
  私有 workspace 仍会打包全部 68 个 core 条目。
- **规范仓库 URL。**`homepage`、`repository`、`bugs` 现在指向
  `calisweetleaf/dsh-siwc-native`（此前指向拼错的 `dsh-chatgpt-swic`）。
  包名和 `bin` 不变。
- **发布边界由测试强制执行。**发布树里没有私有实验室路径、编辑日志、归档或
  补丁目录（`tests/release-artifact.test.ts`）。
- **`engines` 不变**：Node `^22.19.0 || >=24.0.0`，DSH
  `>=0.2.2-rc.1 <0.3.0`。

### 文档

- README、`docs/DETAIL*`、`docs/WIKI*` 和本更新日志均为英文/简体中文成对，
  章节结构一致。
- GitHub wiki（`dsh-siwc-native.wiki.git`）为 Home、Install、Sign-in、
  Models & Overrides、Caching、Troubleshooting、Changelog 提供成对页面。

### 已验证

分支 `release/2.1.0` 上的本地运行，Node 24.22.1，2026-12-02：

| 门禁 | 结果 |
| --- | --- |
| `npm ci` | 退出码 0 |
| `npm run typecheck` | 退出码 0（核心 + 服务端 + 客户端） |
| `npm test` | 604 / 604 通过，34 个文件 |
| 发现与 schema 检查（R4） | `npm run build` 退出码 0；`dsh-chatgpt-siwc discover --json` / `--lang zh` 退出码 0；DSH `assertSupportedJsonSchema` 与 `validateJsonSchemaValue` 通过；`tests/discovery.test.ts`（10 个测试）+ `tests/package-metadata.test.ts`（6 个测试）+ `tests/plugin.test.ts`（12 个测试）+ `tests/i18n.test.ts`（123 个测试）通过 |
| `npm pack` | 165 个文件（68 个在 `node_modules/siwc-core` 下，无探针）；打包后 `335.3 kB`，解包后 `1.3 MB` |
| 已安装 tarball 的导入 | 插件入口、浏览器 bundle、`dsh-chatgpt-siwc/discover` 和六个 `siwc-core` 子路径全部可导入；独立 `DSH_HOME` 验证通过 |
| `npm publish --dry-run` | 退出码 0 |

### 已知限制与待办

- **图片和文件输入在线上协议仍是纯文本。**核心能携带解析好的内联图片字节；
  宿主映射器尚未填充它们。
- **实时缓存探针尚未运行。**本插件的提示缓存命中率未测量；独立的 Kogen 基准
  证据引自 `docs/WIKI.md`，不是对本构建的测量。
- **实时 Ultra 推理尚未测试。**
- **包名仍带有 ChatGPT 标记**（`dsh-chatgpt-siwc`）。改名是一个单独的、由
  操作者把关的决定；此处不变。
- `store: false` 意味着每次请求都重新发送完整历史；缓存是让这件事负担得起的
  东西。

## 2.0.2 — 2026-11-11

- 2.0.x 标签上的缓存亲和性与推理修复。
- 回退了 2.0.0 的适配器新增：双语 `providerMessage()`、`stream()` /
  `streamRequest()` 拆分、响应头前准入截止，以及
  `SIWC_RESPONSE_HEADER_TIMEOUT` / `SIWC_RESPONSE_TRANSPORT` /
  `SIWC_RESPONSE_NO_BODY` 码及其六个 locale 键。
- 新增 `tests/prompt-cache.test.ts`、`tests/unsupported-content.test.ts`、
  `tests/bundle-identity.test.ts`、`tests/package-metadata.test.ts`。

## 2.0.1 — 2026-11-10

- 发布到 npm。不包含 rc.5 引擎线。

## 2.0.0 — 2026-11-10

- 发布到 npm。新增响应头前准入截止和双语提供方消息（两者都在 2.0.2 回退；
  截止在 2.1.0 被向前移植）。

## v0.2.1-rc.3 — 2026-11-09

- 详情面板打包修复（`meta.detail` 改为文件路径）。
- 原生选择器为 GPT-6.1 Terra 显示了 Ultra。实时 Ultra 推理未测试。

## v1.0.0 — 2026-11-08

- 正式公开版。