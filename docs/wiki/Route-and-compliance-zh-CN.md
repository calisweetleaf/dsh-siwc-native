# 路由与合规

[English](Route-and-compliance) | **简体中文**

本页准确说明插件发送了什么、发给谁、从不碰什么，以及这些如何对应 OpenAI 的 Sign in with ChatGPT 条款。内容描述的是 2.3.0 版本的代码，不构成法律意见。

## 请求发往哪里

本节列出插件使用的每一个网络目的地。

| 目的地 | 用途 |
| --- | --- |
| `https://auth.openai.com/.well-known/openid-configuration` | 发现当前的 OAuth 端点 |
| 发现文档指定的授权、令牌、JWKS 和撤销端点（回退值：`https://auth.openai.com/api/accounts/authorize`、`https://auth.openai.com/api/accounts/oauth/token`、`https://auth.openai.com/.well-known/jwks.json`；撤销端点没有回退值） | 登录、令牌交换与刷新、ID 令牌校验、退出登录 |
| `https://api.openai.com/v1/models` | 你账户的模型目录 |
| `https://api.openai.com/v1/responses` | 模型调用 |
| `http://127.0.0.1:<port>/auth/callback` | 本地监听器，只在登录等待回调期间存在 |

套餐令牌只会附加到 `https://api.openai.com`，或用于本地测试的本地回环主机上。这一点在加载配置时检查，并在每次携带令牌的请求之前再次检查。每个携带令牌的请求都拒绝重定向，所以 `307` 或 `308` 无法把令牌或提示词带到其他源。

## 一次模型调用包含什么

本节列出完整的请求内容，让你看到没有夹带任何额外信息。

请求头：`authorization: Bearer <你的令牌>`、`content-type: application/json`、DSH 为自身请求设置的 `user-agent`，以及 DSH 提供会话 ID 时的 `session-id`。

请求体只可能包含以下键：

| 键 | 取值 |
| --- | --- |
| `model` | 你选择的模型 |
| `instructions` | 开头的系统提示（如有） |
| `input` | 对话内容：`user`、`assistant` 和 `developer` 消息，函数调用及其输出，以及重放的推理项 |
| `tools`、`tool_choice` | 你的 DSH 函数工具，类型为 `type: "function"`，并带 `tool_choice: "auto"`；没有工具时省略 |
| `reasoning` | `{ effort }`；除非推理力度为 `none` 或模型不支持摘要，否则附带 `summary: "auto"`；没有适用的推理力度时省略 |
| `include` | 推理力度不是 `none` 时为 `["reasoning.encrypted_content"]` |
| `prompt_cache_key` | DSH 会话 ID（超过 64 个字符时取哈希） |
| `service_tier` | 只可能是 `"priority"`，且只在[配置](Configuration-zh-CN#快速层级)所述条件下出现；否则不存在 |
| `store` | 始终为 `false` |
| `stream` | 始终为 `true` |

请求类型没有其他字段，因此以下字段永远不会发送：`max_output_tokens`、`temperature`、`top_p`、`prompt_cache_retention`、`truncation`、`metadata`、`user`、`previous_response_id`、`background`、`conversation`。系统消息永远不会作为 `role: "system"` 输入项发送；后出现的系统提示以 `developer` 项发送。

## 插件从不碰的东西

本节列出代码不做的事；其他面向 DSH 的 ChatGPT 插件以各种形式做过其中某些事。

- 从不调用 `chatgpt.com/backend-api/codex` 或任何其他 Codex 后端端点。
- 从不读写 `~/.codex/auth.json` 或任何其他 Codex CLI 状态，也从不使用 Codex CLI 的 `app_EMoam…` client id。
- 从不经过 sub2api 之类的中转、共享账户或令牌池转发请求。
- 从不把一个账户的 client id 与另一个账户的令牌一起发送，也没有为绕过限额而轮换账户的逻辑。
- 不为其他程序开放 HTTP 端点。唯一的监听器是登录用的本地回环回调，登录结束即关闭。
- 不提供托管工具（图像生成、文件搜索、代码解释器、托管 MCP）。只发送你的 DSH 函数工具。

插件会读取一些名称以 `x-codex-primary-`、`x-codex-secondary-` 和 `x-ratelimit-` 开头的响应头。它们是 `api.openai.com` 在普通 Responses 调用中返回的；插件把其中不涉密的部分保存为卡片上显示的 **观测到的用量窗口**。看起来像凭据的值会被跳过，`x-codex-turn-state` 永远不保存。插件不发送任何 Codex 请求头。

## 令牌只留在本地

本节说明凭据存放在哪里，以及永远不会出现在哪里。

- 令牌只保存在本地账户文件中（`0600`，目录 `0700`），见[登录与账户](Sign-in-and-accounts-zh-CN#账户存放在哪里)。
- 没有任何 CLI 命令会打印令牌。`doctor` 和 `discover` 的输出不含令牌，可以直接贴到 issue 中；`discover` 还会省略邮箱和姓名。
- 卡片的账户视图通过严格的 schema 跨越 DSH 的远程调用边界。目录条目经白名单投影，所以原始目录条目和任何 `base_instructions` 都不会到达浏览器。
- 重新授权时，已保存的 ID 令牌会从打印出来、以及交给浏览器的 URL 中删除。

## 逐条对照 SIWC 条款

本节把 OpenAI [Sign in with ChatGPT 条款](https://openai.com/policies/sign-in-with-chatgpt-terms/)（2026 年 11 月 4 日生效；于 2026-12-03 阅读）中与套餐用量客户端相关的部分，对应到代码的实际行为。引文保留英文原文。

| 条款原文 | 插件的做法 |
| --- | --- |
| "Use your app's own name during sign-in and activation. Do not impersonate OpenAI, another application or entity, or another open-source project."（§1） | 默认以 `DSH SIWC`（`agentNameHint`）注册。名称可以修改；不要改成其他产品的名称。 |
| "Obtain and use SIWC access and refresh tokens … only through OpenAI's supported sign-in flow"（§1） | 使用文档中的开源流程：`client_id=dynamic_agent_client`、PKCE、不使用 client secret、`resource=https://api.openai.com/v1`。 |
| "Any persistent storage of Authentication Tokens must be local and under the user's control"（§1） | 令牌只保存在你机器上的本地账户文件中。 |
| 不得 "pooling, transferring, reselling, gifting, or sharing ChatGPT plan usage or Authentication Tokens"；不得 "rotating accounts"（§3.1） | 一个账户的令牌只用于该账户的请求；没有池化、共享或轮换的代码。 |
| "Requests must originate from the user's local runtime or a remote runtime only that user controls."（§3.1） | 请求来自你运行的 DSH 进程，且只用于你登录的账户。 |
| "Use the user's plan only for the application they connected. Do not provide general-purpose API access for other tools"（§3.1） | 套餐只被这条 DSH 提供方路由使用；没有代理端点。 |
| "Users must be able to use their ChatGPT plan through SIWC without paying you"（§3.1） | MIT 许可，免费，没有付费层。 |
| "Do not imply OpenAI sponsorship or endorsement"（§5） | 仓库和本 wiki 都写明本项目与 OpenAI 没有隶属或背书关系。 |
| OpenAI "may suspend or disable your application's access to SIWC if it violates these Terms or presents a security, safety, or abuse risk."（§7） | 插件无法阻止这一点。套餐资格和套餐限额由 OpenAI 决定。 |

OpenAI 关于套餐用量的[预览限制](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)要求 `store: false` 和 `stream: true`，拒绝 `role: "system"` 输入项，并列出了不支持的字段；上面的请求遵守这些规则。

## 与 OpenAI 文档尚不一致之处

本节列出插件与 OpenAI 当前套餐用量文档还没有对齐的地方。

- **文件与工具结果内附件。** OpenAI 的预览页面说明，模型支持时可以输入文本、图片和文件。2.3.0 起插件会对目录条目声明支持 `image` 输入的模型把用户消息中的表面图片作为 `input_image` `data:` URL 发送，而文件和工具结果中的附件仍替换为 DSH 的占位文本；见[模型与目录](Models-and-catalog-zh-CN#推理力度上下文与输入类型)。
- **工具组织方式。** 预览页面描述的是把函数工具分组到命名空间中，或作为 `additional_tools` 输入项提供。插件发送的是顶层 `tools`，类型为 `type: "function"`。这一点尚未与该文档表述对齐核实。
