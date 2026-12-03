# 常见问题

[English](FAQ) | **简体中文**

本页用几行文字回答最常被问到的问题，并链接到包含细节的页面。

## 关于插件

本节回答插件是什么，以及它与其他项目的关系。

**这是 Codex 包装器吗？**
不是。它是独立实现的 Sign in with ChatGPT 客户端，通过 OpenAI 文档中的动态注册流程向 OpenAI 注册自己，并调用公共 Responses API。它从不运行 Codex CLI，从不读取 `~/.codex/auth.json`，也从不调用 Codex 后端。见[路由与合规](Route-and-compliance-zh-CN)。

**它是聊天应用吗？**
不是。它为 DeepSeek Harness 增加一个模型提供方。你使用的应用仍然是 DSH；这个插件只提供模型和登录。

**它是官方的吗？OpenAI 或 DeepSeek 为它背书吗？**
不是。这是一个独立的 MIT 许可项目。它使用 OpenAI 为开源、本地运行的应用公开的登录流程，并遵守 OpenAI 的 Sign in with ChatGPT 条款。

**需要 OpenAI API 密钥吗？**
不需要。模型调用通过 SIWC 令牌使用你的 ChatGPT 套餐，不读取也不发送任何 API 密钥。

## 账户与套餐

本节涵盖资格、限额和费用。

**哪些 ChatGPT 套餐可以用？**
由 OpenAI 决定。OpenAI 的文档列出的是符合条件的 Go、Plus、Pro 和 Business 订阅用户；Business 工作区需要管理员允许。如果你的账户不具备资格，模型调用会以 `AUTH` 失败，并附带相应说明。见[登录与账户](Sign-in-and-accounts-zh-CN#登录不等于套餐访问)。

**需要付费吗？**
插件免费。用量计入你现有的 ChatGPT 套餐限额；连接应用不会增加额度。

**能限制它使用多少套餐用量吗？**
可以，在 ChatGPT 端设置：在设置的“用量”（Usage）页面中，为该应用设置单应用上限，即套餐每周用量的百分比。卡片上的本地用量计显示的是本应用记录的消耗，不是你的剩余额度。

**多个人可以共用一个已登录的账户吗？**
不可以。插件没有池化或共享功能，OpenAI 的条款也禁止用一个用户的套餐处理另一个用户的请求。

**我已经登录了，但模型调用报 `AUTH`。**
很可能在授权确认页没有同意套餐使用。请重新登录并同意。见[故障排查](Troubleshooting-zh-CN)。

## 模型与功能

本节说明你可以对模型和请求路径抱有什么预期。

**为什么模型选择器里的模型和 ChatGPT 里的不一样？**
它显示的是你账户的目录为 API 使用返回的模型，并按目录中的可见性标记过滤。见[模型与目录](Models-and-catalog-zh-CN)。

**为什么有些模型没有推理力度选项？**
目录没有为它们列出推理力度，插件也不会自行编造。你可以用 `modelOverrides` 提供。

**可以发送图片或文件吗？**
暂时不行。DSH 附件会被替换为 DSH 的占位文本，对话仍能正常发送。引擎已经能编码内联图片；把它从 DSH 接通还是待完成的工作。

**快速层级会让响应更快吗？**
尚未证实。插件只对目录列出 `priority` 的模型发送 `service_tier: "priority"`，而目前唯一一次实时探针的完成结果是 `default`。见[提示缓存](Prompt-cache-zh-CN#快速层级探针)。

**支持网页搜索、代码解释器或其他托管工具吗？**
不支持。只发送你的 DSH 函数工具。

**支持 `ultra` 推理力度吗？**
对声明支持它的模型，它会出现在模型选择器中。以 `ultra` 进行的实际推理尚未经过实时测试。

## 提示缓存与切换的代价

本节回答第一次长会话之后常见的缓存问题。

**缓存效果如何？**
在唯一一次带明细的实时 DSH 会话记录中，17,641,483 个 token 里有 17,071,616 个命中缓存（96.8%），明细中有 78,448 个 token 的差额，没有任何说明。另一个会话记录的 98% 没有明细，无法核实。条件和局限见[提示缓存](Prompt-cache-zh-CN#实测结果)。

**为什么某一轮的缓存 token 降到了 0？**
在对话中途切换模型或 `serviceTier` 会改变请求，那一轮会从冷缓存开始。之后的轮次会重新变热。

**它比 Codex CLI 更省吗？**
没有做过对比，因此不作任何结论。

## 隐私

本节说明你的数据去了哪里。

**我的令牌在哪里？**
只在你 DSH 主目录下的 `chatgpt-siwc/accounts.json` 中，权限 `0600`。没有任何命令会打印它们。见[登录与账户](Sign-in-and-accounts-zh-CN#账户存放在哪里)。

**插件会把数据发给 OpenAI 以外的任何人吗？**
不会。请求只发往 `auth.openai.com` 和 `api.openai.com`，令牌对任何其他源一律拒绝（本地测试时允许本地回环主机）。

## 术语表

本节定义本 wiki 中使用的术语。

| 术语 | 含义 |
| --- | --- |
| SIWC | Sign in with ChatGPT：OpenAI 的 OAuth 流程，让用户的 ChatGPT 套餐为某个应用提供模型调用 |
| DSH | DeepSeek Harness，本插件运行的宿主 |
| Cordis | DSH 所基于的插件框架；本包是一个通过 `cordis.patch.yml` 注册的 Cordis 插件 |
| 提供方路由 | 插件在 DSH 中注册的 LLM 路由名（默认 `siwc-dsh-core`） |
| 套餐用量 | 登录时通过 `chatgpt.tokens.use.direct` 作用域授予的、允许应用使用你 ChatGPT 套餐的权限 |
| 动态注册 | 首次登录使用 `client_id=dynamic_agent_client`，之后 OpenAI 为本安装签发专属的 `oaiapp_…` client id |
| 模型目录 | 通过 `GET /v1/models` 获取的账户模型列表 |
| `prompt_cache_key` | 携带 DSH 会话 ID 的请求字段，用于提示缓存 |
| `session-id` 请求头 | 携带与 `prompt_cache_key` 相同值的请求头 |
| 冷缓存 | 前缀没有从缓存中复用的一轮（命中缓存 token 为 0） |
| 推理力度 | `low`、`high` 等推理级别，取自模型的目录条目 |
| 快速层级 | `service_tier: "priority"`，通过 `serviceTier: priority` 请求 |
| `siwc-core` | 插件的私有引擎包，打包在 npm tarball 内 |
| `doctor` | 不含令牌的诊断命令 |
