# 登录与账户

[English](Sign-in-and-accounts) | **简体中文**

本页说明如何连接 ChatGPT 账户、登录的每一步做了什么、账户存放在哪里，以及如何断开连接。

## 登录

本节给出发起登录的两种方式，以及成功时你会看到什么。

**从卡片登录。** 在 DSH Web 客户端打开插件卡片。**ChatGPT 账户**面板显示 **未连接**；点击 **使用 ChatGPT 登录**。浏览器会在 OpenAI 的授权确认页打开一个标签页。同意授权这个应用，并同意套餐使用。标签页会一直保持打开，直到插件校验完结果，然后显示最终结果。面板随后变为 **已连接** 和 **套餐访问已就绪**。

**从终端登录。** 在安装了这个包的目录里运行命令行工具（通过 DSH 安装时，就是 profile 目录）：

```bash
npx dsh-chatgpt-siwc login
```

它会打印授权 URL，在浏览器中打开，等待回调，然后打印不含令牌的账户摘要，接着输出 `套餐用量：已授予——此账户可以服务模型调用。`（英文环境下为 `plan usage: granted — this account can serve model calls.`）。加上 `--no-browser` 则只打印 URL。其他参数见 [CLI 与 doctor](CLI-and-doctor-zh-CN)。

浏览器必须与 DSH 运行在同一台机器上：回调地址是 `http://127.0.0.1:<port>/auth/callback`。

## 登录不等于套餐访问

本节说明登录之后决定能否发起模型调用的那条规则。

登录只证明你是谁。模型调用还需要一件事：已授予的作用域（scope）中必须包含 `chatgpt.tokens.use.direct`。插件会同时请求身份作用域（`openid profile email`）和套餐作用域（`offline_access resource.invoke chatgpt.tokens.use.direct`）。如果在授权确认页没有同意套餐使用，账户虽然已登录，但每次模型调用都会在本地以 `AUTH` 错误被拒绝，不会发出任何请求。此时卡片显示 **套餐访问不可用**，CLI 输出 `套餐用量：未授予——仅完成了身份登录。`。请重新登录并同意套餐使用。

套餐限额由 OpenAI 决定，而不是插件。OpenAI 的文档写明，符合条件的 ChatGPT Go、Plus、Pro 和 Business 订阅用户可以在应用中使用套餐；Business 需要工作区管理员为该应用允许套餐使用。应用产生的用量计入你现有的套餐限额。你可以在 ChatGPT 设置的“用量”（Usage）页面（`https://chatgpt.com/settings/usage`，卡片上的链接为 **管理用量（ChatGPT 设置）**）中，把这个应用的单应用上限设为套餐每周用量的某个百分比。来源：[OpenAI，Sign in with ChatGPT](https://learn.chatgpt.com/docs/sign-in-with-chatgpt)。

## 登录过程中发生了什么

本节逐步说明登录流程，方便把失败信息对应到产生它的那一步。

登录失败时，卡片会写明停在哪一步；下表的阶段名称就是卡片上显示的名称。

| 步骤 | 卡片阶段 | 插件做了什么 |
| --- | --- | --- |
| 1 | 启动本地监听 | 读取 OpenAI 的发现文档（`https://auth.openai.com/.well-known/openid-configuration`），读不到时回退到文档中的固定端点。在 `127.0.0.1` 上打开本地回环监听，优先使用端口 `1455`，被占用时改用任意空闲端口。 |
| 2 | 等待 ChatGPT 授权 | 打开授权 URL，带上 PKCE（`S256`）、新生成的 `state` 和 `nonce`、`resource=https://api.openai.com/v1`，以及本安装稳定不变的 `ext_agent_host_id`。首次登录使用 `client_id=dynamic_agent_client`，并附带 `agent_name_hint`（默认 `DSH SIWC`），即授权确认页上显示的应用名称。 |
| 3 | 接收授权结果 | 只接受 `state` 与本次尝试一致的回调。回调必须在 120 秒内到达。 |
| 4 | 应用已注册 | 首次登录时，在交换授权码之前先保存签发的 `oaiapp_…` client id。这样即使后面的步骤失败，重试时也会重新连接同一个应用，而不会在你的 ChatGPT 账户上再注册一个。 |
| 5 | 用授权换取访问令牌 | 在令牌端点用 PKCE verifier 和 `resource` 交换一次性授权码。不使用 client secret。 |
| 6 | 验证身份 | 校验 ID 令牌：用 OpenAI 的 JWKS 验证 RS256 签名，issuer 为 `https://auth.openai.com`，audience 和 `azp` 等于签发的 client id，检查有效期，以及本次尝试的 `nonce`。 |
| 7 | 保存账户 | 在跨进程锁下写入账户；如果当前没有其他已登录的活动账户，就把它设为活动账户。 |

重新连接已有账户时会复用它的 client id。重新授权的 URL 可能带上已保存的 ID 令牌作为 `id_token_hint`；插件会把它从打印出来、以及交给浏览器的 URL 中删除，所以这份凭据不会出现在进程列表里。

## 令牌刷新

本节说明访问令牌如何在不重新登录的情况下保持有效。

访问令牌在距离过期不足五分钟时刷新。刷新在账户文件锁下进行，并先重新读取记录：如果另一个 DSH 或 CLI 进程已经轮换过令牌，就直接使用那个结果，而不会第二次消耗刷新令牌。刷新会遵守签发方的 `earliest_refresh_at`，并对新的 ID 令牌重新校验，确认仍是同一账户。

如果 OpenAI 拒绝刷新令牌，插件会清除已保存的令牌、保留应用注册，并提示你重新登录（`REAUTH_REQUIRED`）。如果 Responses API 对一个看起来仍然有效的令牌返回 `401`，插件会强制刷新一次，并把请求重试一次。

## 账户存放在哪里

本节告诉你哪些文件保存凭据，以及它们如何受到保护。

| 文件 | 内容 | 保护方式 |
| --- | --- | --- |
| `$DSH_HOME/chatgpt-siwc/accounts.json`（默认 `~/.dsh/chatgpt-siwc/accounts.json`） | 注册信息、令牌、已授予的作用域、缓存的模型目录、本地用量累计，以及最近一次观测到的用量窗口 | 文件权限 `0600`，目录 `0700`。在 Windows 以外的系统上，只要设置了任何组或其他用户权限位，插件就拒绝读取该文件，并提示你对它执行 `chmod 600`。 |
| `$DSH_HOME/chatgpt-siwc/host.json` | 本安装稳定不变的 `ext_agent_host_id`，不含机密 | 在同一把锁下原子写入 |
| `accounts.json.lock` | 仅在有写入方持有锁时存在 | 由写入方创建和删除 |

所有写入都是原子的。[配置](Configuration-zh-CN)中的 `storePath` 可以改变账户文件位置；CLI 的每个命令都接受 `--store <path>`。令牌只留在你的机器上；除了 OpenAI 的令牌端点和[路由与合规](Route-and-compliance-zh-CN)中描述的 API 源之外，插件不会把它们发往任何地方。

## 多个账户

本节说明一个安装里保存了多个注册时会发生什么。

每个注册以签发的 client id 为键，其中一个是活动账户。只有在当前没有已登录的活动账户时，第二次登录才会成为活动账户，所以第二次登录失败永远不会顶替第一个账户。`dsh-chatgpt-siwc login --new` 会注册一个新的应用，而不是重新连接当前活动的应用。一个 client id 只会与它自己账户的令牌一起发送。

## 断开连接

本节说明断开连接在本地和 OpenAI 端分别做了什么。

- **卡片上的 断开连接。** 先请求确认，然后在 OpenAI 发现文档指定的撤销端点撤销刷新令牌，并清除本地令牌。注册信息会保留，下一次登录会重新连接同一个应用。
- **CLI 的 `logout`。** 效果相同。加上 `--purge` 时，还会从 `accounts.json` 中删除这条账户记录。

撤销最多尝试三次。如果无法确认撤销成功，CLI 会说明只在本地退出了登录。你随时可以在 ChatGPT 设置的 **Security and login > Sign in with ChatGPT** 中断开这个应用。
