<div align="center">

[English](README.md) | 简体中文

<h1>dsh-chatgpt-siwc</h1>
<h3>在 DeepSeek Harness 里用你自己的 ChatGPT 套餐，走官方 Sign in with ChatGPT 路线</h3>

[![npm 版本](https://img.shields.io/npm/v/dsh-chatgpt-siwc?style=for-the-badge)](https://www.npmjs.com/package/dsh-chatgpt-siwc)
[![许可](https://img.shields.io/npm/l/dsh-chatgpt-siwc?style=for-the-badge)](LICENSE)
[![Node](https://img.shields.io/badge/node-%5E22.19.0%20%7C%7C%20%3E%3D24.0.0-339933?style=for-the-badge&logo=node.js&logoColor=white)](package.json)
[![DSH](https://img.shields.io/badge/DSH-%3E%3D0.2.2--rc.1%20%3C0.3.0-4D6BFE?style=for-the-badge)](package.json)
[![测试](https://img.shields.io/badge/测试-672%20通过-2EA043?style=for-the-badge)](tests)
[![提示缓存](https://img.shields.io/badge/提示缓存-96.8%25%20实测-555555?style=for-the-badge)](#缓存实测)

[![Wiki](https://img.shields.io/badge/文档-Wiki-0969DA)](https://github.com/calisweetleaf/dsh-siwc-native/wiki/Home-zh-CN) [![GitHub 仓库](https://img.shields.io/badge/source-GitHub-181717?logo=github)](https://github.com/calisweetleaf/dsh-siwc-native) [![XERJ 语料库贡献者](https://img.shields.io/badge/XERJ语料库-贡献者-8A2BE2)](https://hub.xerj.org/contributors/calisweetleaf)

</div>

## 为什么走这条路线

本节说明这个插件是什么，以及它所走的路线为什么重要。`dsh-chatgpt-siwc` 让 DeepSeek Harness（DSH）用你自己的 ChatGPT Plus/Pro 套餐来服务模型调用，而且走的是 OpenAI 文档化的方式：通过 Sign in with ChatGPT（SIWC）进行动态 OAuth 注册，然后携带签发给本应用、属于你自己的 SIWC 令牌，调用位于 `https://api.openai.com/v1` 的公共 Responses API。

这不是 ChatGPT 套壳，也不是 Codex API 的鉴权调用。它是官方 Sign in with ChatGPT 路线，从头到尾都是：动态 OAuth 注册，然后用签发给本应用的令牌调用公共 Responses API。它不替代 Codex，也不替代 ChatGPT。它是全新的东西——你自己的套餐，不经过任何中间方。按设计去中心化：没有中转，没有账户池，没有集中凭据。每个用户都用自己的账户登录，该账户的令牌只会与该账户自己的请求一起使用。

就我对 awesome-deepseek-harness 所列插件的了解，这是唯一一个走这条官方路线的 DSH 插件。那里其他的订阅类与 OAuth 类插件，要么经由 Codex 后端，要么读取本机的 Codex 凭据。本插件两者都不做：

- 从不调用 `chatgpt.com/backend-api/codex`。
- 从不读写 `~/.codex/auth.json`，也从不使用 Codex CLI 的 `app_EMoam…` 客户端。
- 从不经过 sub2api 中转或账户池。请求由适配器携带已登录账户自己的令牌，直接发往公共 API。

它刻意保持很小：一个 LLM 提供方路由（`siwc-dsh-core`）、一张设置卡片、一个发现工具（`siwc_discover`）和一个 CLI。DSH 始终是宿主，这里没有任何东西去包装、分叉或启动它。

## 缓存实测

由于套餐路线以 `store: false` 运行，每次请求都会重发完整对话，所以提示缓存决定了长会话是否可行。下面是我在真实 DSH 会话中测得的数据，记录于 [2.2.0 变更日志](CHANGELOG.zh-CN.md)和 [Wiki](docs/WIKI.zh-CN.md)：

```text
dsh-chatgpt-siwc 2.2.0  live DSH sessions, api.openai.com/v1/responses

session   tokens        cached        uncached   cache hit
A         10,353,568    -             -          98%
B         17,641,483    17,071,616    491,419*   96.8%

2.2.0 mid-session switch probe (scripts/probe-v220.mjs, gpt-6.2-astra / gpt-6.2-sol)
turn 1    default                      4,135 in        0 cached   cold start
turn 2    default                      4,159 in    2,176 cached   52.32% warm
turn 3    serviceTier -> priority      4,183 in        0 cached   cold
turn 4    model -> gpt-6.2-sol         4,207 in        0 cached   cold
```

会话 A：`10,353,568` 个 token，命中率 98%。会话 B：`17,641,483` 个 token，其中 `17,071,616` 命中缓存，命中率 96.8%。\* 96.8% 即 17,641,483 个输入 token 总量中有 17,071,616 个命中缓存，以此为准。记录的未命中数 491,419 对不上：命中 + 未命中 = 17,563,035，比总量少 78,448。这一差额原因不明；仓库中没有逐请求日志，无法追溯。会话 A 没有记录命中/未命中明细。探针第 2 轮热缓存命中 52.32%（`2,176 / 4,159`）；第 3 轮切换 `serviceTier`、第 4 轮切换模型时均为冷缓存（`0` 命中）。

线路构建器（`siwc-core`）里有四件事让命中得以成立：

1. **同一个缓存键，发送两次。** `session-id` 请求头与请求体中的 `prompt_cache_key` 取值相同，路由亲和与缓存键保持一致。
2. **系统提示留在历史中。** 在 `systemPromptUpdate: 'in-history'` 下，变更后的系统提示以 `developer` 条目原位追加，而不是改写前缀。
3. **加密推理按账户和模型回放**，让之前的轮次保持缓存见过的确切字节。
4. **每个请求都是 `store: false`。** 服务端不保存任何内容，稳定的前缀就是全部机制。

目录元数据、`serviceTier`、`contextBudget`、`modelOverrides` 以及用量遥测，都不会写入 `instructions` 或 `input`。探针同样显示了中途改变的代价：会话中途切换 `model` 或 `serviceTier`，该轮会从冷缓存开始。卡片上的 **Cache Hit %** 计算方式为 `cacheReadTokens / (inputTokens + cacheReadTokens)`，你可以盯着自己的数字看。与 Codex CLI 的同任务 A/B 对比尚未进行，所以我不做比较。

## 安装

本节把插件装进 DSH。你需要 Node `^22.19.0 || >=24.0.0` 和 DeepSeek Harness `>=0.2.2-rc.1 <0.3.0`。

**从 Web 客户端：** 进入插件页，按包名、Git URL、tarball 或本地路径安装，按 DSH 提示重启，打开插件卡片，然后点击 **Sign in with ChatGPT**。

**从终端**（profile 必须写在 pnpm 参数之前）：

```bash
dsh plugin --profile web add dsh-chatgpt-siwc              # 从 npm 安装
dsh plugin --profile web add ./dsh-chatgpt-siwc-2.3.0.tgz  # 从打包好的 tarball 安装
dsh plugin --profile web why dsh-chatgpt-siwc              # 查看链接关系与解析到的版本
dsh web --dump-config                                      # 确认 siwc-dsh-core 路由配置
```

请安装 npm 包或打包好的 tarball，而不是源码目录：发布的 `lib/` 在宿主上无需构建，私有的 `siwc-core` 引擎通过 `bundleDependencies` 随 tarball 一起分发。`dsh plugin` 会调用 `pnpm`，如果报 `spawn pnpm ENOENT`，用 `corepack enable pnpm` 启用即可。Node 模块路径上其他位置残留的旧副本可能遮蔽新安装的这一份；插件启动时会记录 `dsh-chatgpt-siwc <version> loaded from <path>`，`dsh-chatgpt-siwc doctor` 也会打印同样的信息，每次安装后都请核对。

<details>
<summary>Bundle 补丁与开发安装</summary>

Bundle 补丁（`cordis.patch.yml`，在 `package.json` 中以 `dsh.bundle.patch` 引用）插入一行：

```yaml
- insert:
    - id: dsh-chatgpt-siwc
      name: dsh-chatgpt-siwc
      config:
        provider: siwc-dsh-core
        agentNameHint: DSH SIWC
```

从源码开发：

```bash
git clone https://github.com/calisweetleaf/dsh-siwc-native.git
cd dsh-siwc-native
npm ci
npm run typecheck
npm test                 # 先构建，再运行 vitest
```

</details>

## 登录

本节说明当你点击 **Sign in with ChatGPT** 或运行 `dsh-chatgpt-siwc login` 时发生了什么。仅登录不会启用任何功能：模型调用要求账户已授予的 scope 中包含套餐用量 scope `chatgpt.tokens.use.direct`，单应用上限由你在 [ChatGPT 设置](https://chatgpt.com/settings/usage)中自行管理。

1. **动态注册。** 首次登录以 `client_id=dynamic_agent_client`、本主机稳定的 `ext_agent_host_id` 和 `agent_name_hint` 发起。回调返回 `oaiapp_…` client id，它会在一次性授权码交换之前随账户保存，因此重试时会重新连接同一个应用，而不是再注册一个。
2. **授权码 + PKCE（S256）**，回调到 `http://127.0.0.1:<port>/auth/callback` 上的回环监听器，每次尝试都使用新的 `state` 和 `nonce`。
3. **授权码交换**，携带 `resource=https://api.openai.com/v1`，不使用 client secret。
4. **ID 令牌校验**：JWKS、issuer、audience 与 nonce。决定是否开启套餐用量的是已授予的 scope，而不是身份。
5. **刷新**是标准 OAuth，按账户串行化，轮换的令牌以原子方式替换。**登出**会先在发现文档指定的吊销端点吊销，再清除本地令牌。

<details>
<summary>网络、存储与失败提示</summary>

端点取自 OIDC 发现文档（`https://auth.openai.com/.well-known/openid-configuration`），并以文档中的生产值作为回退。运行插件的机器必须能访问 `auth.openai.com`（发现、令牌、JWKS，以及发现文档指定的吊销端点），以及 `api.openai.com` 或所配置的 `apiBaseUrl`（模型与 Responses）。用于登录的浏览器必须与 DSH 运行在同一台机器上，因为回调位于 `127.0.0.1`。

每一次控制面请求都有超时上限，保持打开的回环页面也有自己的截止时间，所以任何登录都不会让标签页挂起。标签页会一直保持到流程校验完成，并直接停在结果页。如果登录中断，卡片会写明停在哪一步（例如 *exchanging the approval for access*）并附带机器错误码，宿主日志中也有同一行。

账户保存在 Harness home 下的 `chatgpt-siwc/accounts.json`（`0600`，目录 `0700`），旁边是保存稳定主机 id 的非机密文件 `host.json`。写入是原子的并带跨进程锁，轮换的刷新令牌不会被两个进程重复使用。

</details>

## 配置

本节列出可以在卡片或 bundle 配置中修改的键。配置字段是易变的：提交的更改无需重启即可生效，重命名 `provider` 会原子地重新注册路由。

| 键 | 默认值 | 作用 |
| --- | --- | --- |
| `serviceTier` | `'default'` | `'default'` 完全省略 `service_tier`。`'priority'` 请求 Fast 档（当模型目录披露时为 2 倍速度），可能更快消耗 ChatGPT 套餐用量。仅当目录列出 `priority` 且该模型未被标记为不支持时才发送；遇到一次指明 `service_tier` 的 `400` 会去掉它并重试一次。 |
| `contextBudget` | 未设置 | 全局正整数 token 上限，被钳制为不超过模型目录中的 `contextWindow`。 |
| `includeHiddenModels` | `false` | 显示 `visibility: 'hide'` 的聊天模型。工具类 slug `codex-auto-review` 与 `gpt-reserve` 除非列入 `modelOverrides`，否则仍然隐藏。 |
| `modelOverrides` | 未设置 | 按模型设置 `{ contextWindow?, efforts? }`。优先于 `contextBudget`，仍被钳制到目录 `contextWindow`。 |
| `reasoningEffort` | 未设置 | 调用未指定时使用的默认推理强度。不受支持的默认值会被省略；单次请求显式指定的强度保持严格。 |
| `apiBaseUrl` | `https://api.openai.com` | 只接受 `https://api.openai.com` 或回环主机。 |
| `streamIdleTimeoutMs` | `300000` | 流的字节空闲看门狗，同时也是等待 HTTP 响应头的时间预算。 |
| `storePath` | Harness home 下的 `chatgpt-siwc/accounts.json` | 覆盖账户文件路径。 |

推理强度及其说明来自所选模型的目录条目；端点未返回强度元数据时，选择器不会凭空编造选项。

## CLI

本节介绍随包附带的命令行，它负责模型调用路径之外的一切。没有任何命令会打印令牌。

```bash
dsh-chatgpt-siwc login [--no-browser] [--new]   # 除非 --new，否则复用本主机的注册
dsh-chatgpt-siwc doctor          # 不含令牌的 JSON：已加载构建、账户文件、注册、锁、端口
dsh-chatgpt-siwc discover [--refresh] [--json]  # 不含令牌的摘要或 JSON：插件、就绪状态、模型
dsh-chatgpt-siwc status          # 账户的公开视图（不含令牌）
dsh-chatgpt-siwc models          # 重建并合并账户索引；打印可见模型与推理强度
dsh-chatgpt-siwc logout [--purge]
dsh-chatgpt-siwc help
```

每次安装后先运行 `doctor`，它会告诉你实际加载的是哪个构建、来自哪里。`models`、卡片上的 **Refresh Catalog** 和 `discover --refresh` 都按 slug 合并条目，精简的刷新不会抹掉已知能力。面向人的输出支持英文与简体中文：传入 `--lang zh` 或 `--lang en`，或依次跟随 `LC_ALL`、`LC_MESSAGES`、`LANG`。JSON、错误码、模型 slug 和 URL 从不翻译。

## 边界

本节是代码所遵守的约定，以及守住它的测试。

- **不是 Codex 登录。** 不使用 Codex 客户端，不访问 Codex 端点，不读取 `~/.codex/auth.json`，不接触任何 Codex harness 状态。本插件唯一接触的令牌，是签发给本应用、属于你的 SIWC 令牌。
- **没有账户池。** 一个账户的 client id 只会与该账户自己的令牌一起使用。
- **套餐用量是一项授权，而不是身份。** 没有 `chatgpt.tokens.use.direct`，就不会发出任何模型调用。
- **以省略为约定。** 每个请求都发送 `store: false` 与 `stream: true`。从不发送：`max_output_tokens`、`temperature`、`top_p`、`prompt_cache_retention`、`truncation`、`metadata`、`user`。除非解析为 `'priority'`，否则省略 `service_tier`。
- **只支持函数工具。** 套餐路线上不提供托管工具。
- **私有内容不会越过卡片的 RPC。** `CatalogModel.raw` 与 `base_instructions` 会被 `toSafeCatalogModel` 剥离。
- **无隶属关系。** 本项目与 OpenAI 或 DeepSeek 没有隶属或背书关系。“ChatGPT” 是 OpenAI 的商标，包名仅作描述性使用。

<details>
<summary>各部分如何组合</summary>

仓库是一个包含两个包的 npm workspace。`dsh-chatgpt-siwc`（根目录）是 DSH 集成外壳：Cordis 插件入口、`siwc-dsh-core` 适配器、设置卡片与浏览器 bundle、不依赖宿主的 `src/discover.ts`、OAuth 与账户存储，以及 CLI。`siwc-core`（`packages/siwc-core`）是可移植引擎：请求 IR、流事件模型与 Responses SSE 翻译器、目录合并与预算工具，以及 Responses 线路构建器。它没有任何宿主导入，也没有任何 `node:*` 导入，由 `tests/architecture.test.ts` 强制保证；其纯 TS 实现的 SHA-256 与 `node:crypto` 逐字节一致，因此 `prompt_cache_key` 在各运行时之间保持稳定。黄金夹具固定了线路字节与流分块。

测试覆盖所有无需账户即可验证的内容，使用注入的假实现而非真实端点：线路约定、前缀不变的字节、目录合并、`service_tier` 回退、SSE 翻译、ID 令牌校验、针对真实回环监听器的端到端 OAuth、插件注册、设置卡片，以及中英文一致性。真实登录是操作者步骤，从不作为自动化测试。

</details>

## 状态

本节说明目前哪些可用、哪些还不行。2.3.0 版本是当前 npm `latest` 上的正式发布版本（`v2.3.0`），上方的 npm 徽章显示的是实际已发布的版本。

可用：SIWC 登录、按 slug 合并的模型发现（离线时回退到缓存目录）、按模型门控的表面图片输入（`input_image` `data:` URL）、按模型的推理力度、`contextBudget` 与 `modelOverrides` 钳制、带 **Cache Hit %**、缓存目录表和被动用量窗口读数的设置卡片，以及上文实测的提示缓存。

未完成事项，直说如下：

- **图片输入按模型生效；文件仍为文本。** 自 2.3.0 起，用户消息中的图片仅会发给目录声明支持图片输入的模型，作为 `input_image`（`data:` URL，支持 PNG/JPEG/WEBP/GIF，单张不超过 20 MiB，单次请求 base64 合计不超过 64 MiB）；其他模型收到宿主的文本占位符。文件和工具结果内的图片仍以文本发送。尚未在线上 API 实测。
- **Fast 档尚未被证实生效。** 实时 `priority` 探针返回 HTTP `200`，但 `response.created` 报告 `service_tier: 'auto'`，`response.completed` 报告 `service_tier: 'default'`。请求本身发送正确；套餐是否真正采用了它尚未确认。
- **Ultra 实际推理尚未测试。** 对于声明支持 Ultra 的模型，它会出现在选择器中。
- **尚无 Codex CLI A/B。** 与 Codex CLI 的同任务缓存对比尚未进行。
- **孤立锁。** 持有 `accounts.json.lock` 时被杀掉的进程会留下一个锁，在被移除之前会阻塞写入。

## 文档与许可

本节指向其余文档。

- [GitHub Wiki](https://github.com/calisweetleaf/dsh-siwc-native/wiki/Home-zh-CN)：完整的工程参考与证据表（随包副本：[docs/WIKI.zh-CN.md](docs/WIKI.zh-CN.md)）。
- [CHANGELOG.zh-CN.md](CHANGELOG.zh-CN.md)：每个版本的变更，附源码指针。
- [SECURITY.zh-CN.md](SECURITY.zh-CN.md)：如何报告漏洞，以及令牌如何处理。
- [CONTRIBUTING.zh-CN.md](CONTRIBUTING.zh-CN.md)：如何构建、测试和提交更改。
- [LICENSE](LICENSE)：MIT。
