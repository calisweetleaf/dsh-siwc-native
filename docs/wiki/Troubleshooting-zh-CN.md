# 故障排查

[English](Troubleshooting) | **简体中文**

本页把插件实际会抛出的错误码对应到原因和解决方法。错误码在任何语言下都原样输出，所以你可以直接在本页搜索看到的错误码。

## 先做这几项检查

本节列出三项检查，大多数问题在查错误码之前就能靠它们解决。

1. 在 profile 目录运行 `npx dsh-chatgpt-siwc doctor`。确认 `loaded.version` 和 `loaded.root` 是你安装的构建，活动账户的 `registrations[].planGranted` 为 `true`，并且没有进程运行时 `lock.exists` 为 `false`。
2. 运行 `npx dsh-chatgpt-siwc discover --refresh`。它会说明你是否已登录、是否授予了套餐用量，以及能否获取实时目录。
3. 查看卡片。登录失败时会显示 **停在：**，以及停在哪一步和错误码；DSH 宿主日志中有同样的一行。

错误码出现在哪里：CLI 输出 `<CODE>: <message>`。卡片显示本地化的消息，登录失败时还会显示步骤和错误码。模型调用失败会以 DSH 自己的错误码呈现（见下文第二张表）。

## 安装与加载

本节涵盖在任何登录之前就出现的问题。

| 现象 | 原因 | 解决方法 |
| --- | --- | --- |
| `dsh plugin` 报 `spawn pnpm ENOENT` | `dsh plugin` 会转交给 pnpm，而 `PATH` 中没有 pnpm | 运行 `corepack enable pnpm`，然后重新安装 |
| 安装后看不到插件卡片或路由 | 正在运行的 profile 保持启动时的 bundle 集合 | 重启 profile；用 `dsh web --dump-config` 检查是否有 `dsh-chatgpt-siwc` 这一行 |
| `doctor` 或启动日志显示旧版本或意外的路径 | Node 模块路径上其他位置的另一个副本（例如上层 `node_modules` 中的旧链接）遮蔽了已安装的副本 | 删除多余的副本，重启，再检查 `loaded.root` |
| 出现提到 `siwc-core` 的导入错误 | 安装的是源码目录，而不是 npm 包或打包好的 tarball；`siwc-core` 只随 tarball 一起发布 | 从 npm 安装，或运行 `npm pack` 后安装 `.tgz`（见[安装](Install-zh-CN#从克隆的源码构建本地-dsh-开发)） |
| `credential store … is readable by other users; run chmod 600 on it` | 账户文件带有组或其他用户权限 | 对消息中指出的文件执行 `chmod 600` |
| `credential store at … is not a JSON object` | 账户文件已损坏 | 从备份恢复，或把它移到别处后重新登录 |

## 登录与账户错误码

本节列出登录、刷新和退出登录过程中的错误码。

| 错误码 | 含义 | 解决方法 |
| --- | --- | --- |
| `LOGIN_IN_PROGRESS` | 卡片上已有一次登录正在进行 | 在浏览器中完成它，或点击 **取消登录** |
| `SIGN_OUT_IN_PROGRESS` | 断开连接仍在进行 | 等它完成后重试 |
| `LOGIN_START_FAILED` | 登录无法开始（消息中带有原因） | 检查能否访问 `auth.openai.com`，以及能否打开本地回环端口 |
| `LISTENER_FAILED` | 本地回环监听器没有拿到端口 | 释放一个本地端口；`doctor` 会显示 `1455` 是否空闲（任何空闲端口都可以） |
| `CALLBACK_TIMEOUT` | 浏览器没有在 120 秒内回到回调地址 | 重新登录并尽快授权。浏览器必须与 DSH 在同一台机器上。 |
| `AUTHORIZATION_FAILED` | OpenAI 向回调返回了错误，例如请求被拒绝 | 重新登录，并同意授权应用和套餐使用 |
| `REGISTRATION_INCOMPLETE` | 首次注册的回调没有带回签发的 client id，或格式不正确 | 重新登录 |
| `CLIENT_ID_MISMATCH` | 重新连接时返回的 client id 与所选账户不同 | 重新登录；如果你本来就想要一个独立的应用，请使用 `login --new` |
| `IDENTITY_MISMATCH` | 登录的 ChatGPT 用户不是所选账户的用户 | 用同一个 ChatGPT 用户登录，或使用 `login --new` |
| `UNKNOWN_ACCOUNT` | `login --client-id` 指定的注册没有保存在本地 | 在 `doctor` 中查看已保存的 client id |
| `TOKEN_EXCHANGE_FAILED` | 令牌响应中没有访问令牌，或没有可供校验的 ID 令牌 | 重新登录；如果反复出现，说明 OpenAI 的令牌端点在拒绝这个应用 |
| OAuth 错误（如 `invalid_grant`）或 `HTTP_<status>` | 令牌端点拒绝了登录授权码；错误码是 OpenAI 自己的。（刷新令牌被拒绝时，会改为显示 `REAUTH_REQUIRED`。） | 再登录一次；如果返回同样的错误码，请报告它 |
| `INVALID_ID_TOKEN` | ID 令牌校验失败（签名、issuer、audience、`azp`、过期、尚未生效、nonce 或缺少 subject；消息会写明是哪一项） | 先检查系统时钟；插件最多容忍 30 秒的时间差。然后重新登录。 |
| `JWKS_FETCH_FAILED` | 无法获取 OpenAI 的签名密钥 | 检查能否访问 `auth.openai.com`，然后重试 |
| `NETWORK_TIMEOUT` | OAuth 或目录请求超过 20 秒；已保存的账户没有改变 | 检查网络后重试 |
| `REAUTH_REQUIRED` | 本地没有保存刷新令牌，或 OpenAI 不再接受它；令牌已清除，注册保留 | 重新登录（卡片或 `login`） |
| `REFRESH_NOT_READY` | 访问令牌已过期，但还没到 OpenAI 的 `earliest_refresh_at` | 稍后重试；这是节奏控制，不是失败 |
| `PLAN_NOT_GRANTED` | 已登录，但没有为这个应用授予套餐用量 | 重新登录并同意套餐使用；在 **管理用量** 中检查该应用的访问权限和单应用上限 |
| `MISSING_CREDENTIAL` | 未登录 | 运行 `dsh-chatgpt-siwc login`，或从卡片登录 |
| `STORE_LOCKED` | 另一个写入方持有账户文件锁，超过了 50 秒的等待时间 | 见[锁未释放](#锁未释放) |

## 登录停在某一步

本节根据登录中断时卡片显示的步骤，告诉你下一步该做什么。

登录失败时，卡片显示 `停在：<步骤> · <CODE>`，DSH 宿主日志中有同样的一行。重试之前，请使用与正在运行的 DSH 相同的 `DSH_HOME` 运行 `npx dsh-chatgpt-siwc doctor`，确保它读取的是同一个账户文件（输出中的 `dshHomeEnv` 会显示它用的是哪个）。

| 停在 | 含义 | 下一步 |
| --- | --- | --- |
| 等待 ChatGPT 授权 | 标签页被关闭，或回调没有到达 `127.0.0.1` | 确认浏览器与 DSH 在同一台机器上。`doctor` 会显示端口 `1455` 是否空闲；端口被占用时监听器会改用其他空闲端口，所以端口被占用本身不是原因。然后重新登录。 |
| 接收授权结果，或应用已注册 | 回调已到达；首次登录时，签发的注册已经保存 | 重新登录。重试会重新连接同一个应用，而不会再注册一个新应用。 |
| 用授权换取访问令牌 | 令牌端点拒绝了授权码；显示的错误码是 OpenAI 自己的，例如 `invalid_grant` | 重试一次。如果返回同样的错误码，请报告它（见下文）。 |
| 验证身份 | ID 令牌被拒绝（`INVALID_ID_TOKEN`；消息会写明是哪一项检查） | 先检查系统时钟，例如在 Linux 上运行 `timedatectl`。插件最多容忍 30 秒的时间差；超过这个范围，新签发的令牌会被判为尚未生效或签发时间在未来。然后重新登录。 |
| 保存账户 | 无法写入账户文件（`STORE_LOCKED` 或文件权限） | `doctor` 会显示锁的存在时间和文件的权限模式。见[锁未释放](#锁未释放)，或对该文件执行 `chmod 600`。 |

**旧版本的遗留问题。** 如果你是从 0.2.1 之前的版本升级上来的：

- `dsh web --dump-config` 中应当只有一行属于这个包，ID 为 `dsh-chatgpt-siwc`。如果 profile 补丁中还留有 ID 为 `chatgpt-siwc` 的旧行，请删除它。
- 上层 `node_modules`（例如你的主目录中）里的旧副本或指向它的符号链接，可能遮蔽已安装的副本；`doctor` 会显示实际加载的版本和路径。只删除那个多余的链接或副本。

**重复的应用注册。** 早期版本每次失败重试都会注册一个新应用。如果 ChatGPT 中列出了这个插件的多个注册，保留 `doctor` 报告为 `active` 的那个（看它的 `clientId`），并在 ChatGPT 设置的 **Security and login > Sign in with ChatGPT** 中断开其他注册。

## DSH 中的模型调用错误

本节列出模型调用失败时 DSH 显示的错误码，以及它们对这个提供方意味着什么。

| DSH 错误码 | 原因 | 解决方法 |
| --- | --- | --- |
| `AUTH` | 未登录、登录已失效、未授予套餐用量、强制刷新一次后令牌仍被拒绝（`401`），或 OpenAI 拒绝了套餐用量（`subscription_sharing_not_entitled`、`subscription_sharing_plan_not_granted`、`subscription_sharing_usage_unavailable`） | 重新登录并同意套餐使用。“不具备资格”表示你的套餐不允许在第三方应用中使用；仅完成身份登录并不会授予套餐用量。 |
| `QUOTA` | `subscription_sharing_usage_limit_exceeded`：已达到你的套餐限额或这个应用的单应用上限；或 OpenAI 报告配额耗尽 | 在 **管理用量**（`https://chatgpt.com/settings/usage`）中查看限额 |
| `CONTEXT_WINDOW_EXCEEDED` | 对话超出了模型的上下文窗口 | 在 DSH 中压缩对话；检查 `contextBudget` 和 `modelOverrides` 没有设得超过实际需要 |
| `UNSUPPORTED_REASONING_EFFORT` | 本次调用选择的推理力度不在模型的目录列表中 | 选择模型提供的推理力度。设置中的默认推理力度不会导致这个错误，它会被直接丢弃。 |
| `RATE_LIMIT` | OpenAI 返回 `429` 或报告 `rate_limit_exceeded`；`Retry-After` 的值会传给 DSH | 等待；按 DSH 的重试策略处理 |
| `SERVER` | OpenAI 返回 `5xx` 或 `408`，或报告 `server_error` | 稍后重试 |
| `HTTP_<status>` | 其他任何非成功状态 | 消息中带有 OpenAI 的详细信息 |
| `TIMEOUT` | 在 `streamIdleTimeoutMs`（默认 300000 ms）内没有收到响应头或流字节。收到响应头之前不会重试，因为请求可能已经消耗了套餐用量。 | 重试这一轮；只有确实会出现长时间沉默时才调大 `streamIdleTimeoutMs` |
| `TRANSPORT` | 在收到响应头之前连接失败、读取流失败，或流在没有终止事件的情况下结束 | 检查网络后重试 |
| `MALFORMED_RESPONSE` | 没有响应体，或函数调用缺少 ID 或名称 | 重试；如果反复出现请报告 |
| `EMPTY_RESPONSE` | 响应完成但没有任何内容 | 重试 |
| `INVALID_CONFIG` | 某项设置未通过校验（见下文） | 修正该值 |
| `INVALID_CREDENTIAL` | 刷新返回的 ID 令牌校验失败，或指向另一个用户 | 重新登录 |
| `INVALID_CATALOG` | 解析模型时无法读取目录响应 | 见[目录错误码](#目录错误码) |
| `ABORTED` | 你或 DSH 取消了调用 | 无需处理 |

指明 `service_tier` 的 `400` 第一次不会传到 DSH：插件会把该层级标记为该模型不支持，并去掉它重试一次（见[配置](Configuration-zh-CN#快速层级)）。

## 配置错误码

本节列出设置校验的错误消息。

| 错误码 | 消息 | 解决方法 |
| --- | --- | --- |
| `INVALID_CONFIG` | `provider route name must not be empty` / `app name must not be empty` | 填入一个值，或重置该字段 |
| `INVALID_CONFIG` | `unsupported reasoning effort "<x>"` | 使用 `none`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`、`ultra` 之一 |
| `INVALID_CONFIG` | `unsupported service tier "<x>"` | `default` 或 `priority` |
| `INVALID_CONFIG` | `context budget must be a positive integer` / `stream idle timeout must be a positive integer in milliseconds` | 只接受正整数 |
| `INVALID_CONFIG` | `model override contextWindow for "<model>" must be a positive integer` / `model override id must not be empty` | 修正 JSON 条目 |
| `INVALID_CONFIG` | `API base URL …`（不被允许、格式错误，或带有凭据、查询串或片段） | 让 `apiBaseUrl` 留空，或使用 `https://api.openai.com/v1` 或本地回环 URL |
| `REGISTRATION_ROLLBACK_FAILED` | 重命名提供方路由失败，恢复旧名称也失败；该路由已被移除 | 保存一个有效的提供方路由名以恢复它 |

表中消息保留英文原文，方便与日志对照。

## 目录错误码

本节涵盖与模型列表相关的问题。

| 错误码 | 含义 | 解决方法 |
| --- | --- | --- |
| 来自目录请求的 `HTTP_<status>` | `GET /v1/models` 被拒绝 | `401`：重新登录。其他状态：稍后重试；模型选择器会回退到已保存的目录。 |
| `INVALID_MODEL_CATALOG` | 目录响应不是对象，或既没有 `models` 也没有 `data` | 稍后重试；已保存的目录继续使用。如果持续出现请报告，因为 OpenAI 可能修改了格式。 |
| 某个模型没有出现在模型选择器中 | 它的 `visibility` 为 `hide`，或它是工具类 slug | 见[模型与目录](Models-and-catalog-zh-CN#模型选择器显示什么) |
| 模型选择器没有推理力度选项 | 目录没有为该模型列出推理力度，`modelOverrides` 也没有设置 | 这是预期行为；插件不会自行编造推理力度 |

## 锁未释放

本节说明 `STORE_LOCKED`，以及如何安全地清除它。

写入账户文件的进程会获取 `accounts.json.lock`，锁中记录持有者的进程 ID。写入方最多等待 50 秒。如果记录的进程已经不存在，下一个写入方会自行删除这把锁并继续。以下情况锁会保留：记录的进程 ID 已被某个存活进程复用、持有者以其他用户身份运行，或锁记录不完整。

手动清除：停止所有 DSH 和 `dsh-chatgpt-siwc` 进程，确认锁文件中的进程 ID 没有在运行，然后只删除 `accounts.json` 旁边的 `.lock` 文件。永远不要删除或分享 `accounts.json` 本身。

## 报告问题

本节说明报告中应包含什么才能被处理，以及什么绝对不要发送。

在 [github.com/calisweetleaf/dsh-siwc-native/issues](https://github.com/calisweetleaf/dsh-siwc-native/issues) 提交 issue，并附上：

- `doctor` 的输出（不含令牌），包括其中显示的版本和加载路径；
- 确切的错误码和消息；如果是登录失败，还有卡片显示的停止步骤；
- 如果问题与模型有关，附上 `discover --json` 的输出；
- 你的 DSH 和 Node 版本。

永远不要附上令牌、`authorization` 请求头或你的 `accounts.json` 文件，也不要附上显示了这些内容的截图。安全问题请按 [SECURITY.md](https://github.com/calisweetleaf/dsh-siwc-native/blob/main/SECURITY.md) 中的私下报告流程处理，不要提交公开 issue。
