# dsh-chatgpt-siwc

[English](Home) | **简体中文**

`dsh-chatgpt-siwc` 是一个 DeepSeek Harness（DSH）插件，用你自己的 ChatGPT 套餐来服务模型调用。它通过 Sign in with ChatGPT（SIWC）和 OpenAI 的动态注册完成登录，然后携带签发给本应用、属于你账户的令牌，调用位于 `https://api.openai.com/v1` 的公共 Responses API。它是独立实现的 SIWC 客户端：不包装 Codex CLI，不读取 Codex 凭据，也不代理任何聊天产品。

当前版本：npm 上的 **2.3.0**（`latest`），对应 `main` 分支标签 `v2.3.0`。MIT 许可。

## 从这里开始

本节把你引到能回答你第一个问题的页面。

| 你想要 | 阅读 |
| --- | --- |
| 把插件装进 DSH | [安装](Install-zh-CN) |
| 连接 ChatGPT 账户，并了解登录做了什么 | [登录与账户](Sign-in-and-accounts-zh-CN) |
| 修改提供方路由、推理力度、快速层级或上下文预算 | [配置](Configuration-zh-CN) |
| 了解模型选择器里出现哪些模型、为什么 | [模型与目录](Models-and-catalog-zh-CN) |
| 了解提示缓存的工作方式和实测数据 | [提示缓存](Prompt-cache-zh-CN) |
| 核对插件发送了什么、从不碰什么 | [路由与合规](Route-and-compliance-zh-CN) |
| 了解插件与 `siwc-core` 引擎如何组合 | [架构](Architecture-zh-CN) |
| 运行 `login`、`status`、`models`、`discover` 或 `doctor` | [CLI 与 doctor](CLI-and-doctor-zh-CN) |
| 排查某个错误码 | [故障排查](Troubleshooting-zh-CN) |
| 常见问题的简短回答 | [常见问题](FAQ-zh-CN) |
| 查看各版本的变化 | [更新日志](Changelog-zh-CN) |
| 构建、测试或提交修改 | [参与贡献](Contributing-zh-CN) |

## 它是什么，不是什么

本节用五行划清边界，方便你快速判断这是不是你要找的插件。

- 它**是** DSH 的一个 LLM 提供方路由（默认 `siwc-dsh-core`）、DSH Web 客户端里的一张设置卡片、一个发现工具（`siwc_discover`）和一个命令行工具（`dsh-chatgpt-siwc`）。
- 它**是**为 DSH 编写的 SIWC 客户端：基于本地回环回调的 OAuth + PKCE，然后以 `store: false`、`stream: true` 调用 `POST /v1/responses`。
- 它**不是** Codex 包装器。它从不调用 `chatgpt.com/backend-api/codex`，从不读取 `~/.codex/auth.json`，也从不使用 Codex CLI 的 client id。
- 它**不是**聊天前端，也不是 API 代理。请求只来自你本机上的 DSH，且只用于你登录的账户。
- 它与 OpenAI 和 DeepSeek **没有**隶属或背书关系。“ChatGPT” 是 OpenAI 的商标，这里仅作描述性使用。

## 基本要求

本节列出安装前必须满足的条件。

- Node `^22.19.0 || >=24.0.0`，DeepSeek Harness `>=0.2.2-rc.1 <0.3.0`。
- 允许在第三方应用中使用套餐的 ChatGPT 套餐，并在授权确认页同意套餐使用。
- 用于登录的浏览器必须与 DSH 在同一台机器上，因为登录回调监听在 `127.0.0.1`。
- 能访问 `auth.openai.com` 和 `api.openai.com`。

源码：[github.com/calisweetleaf/dsh-siwc-native](https://github.com/calisweetleaf/dsh-siwc-native) · npm 包：[npmjs.com/package/dsh-chatgpt-siwc](https://www.npmjs.com/package/dsh-chatgpt-siwc)
