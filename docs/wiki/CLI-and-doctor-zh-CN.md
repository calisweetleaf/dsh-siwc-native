# CLI 与 doctor

[English](CLI-and-doctor) | **简体中文**

本页说明 `dsh-chatgpt-siwc` 命令和 `siwc_discover` 工具：每个命令做什么、有哪些参数、输出是什么意思。这里的所有功能都在模型调用路径之外运行，任何命令都不会打印令牌。

## 运行命令

本节说明命令从哪里来、如何调用。

这个包声明了一个可执行文件 `dsh-chatgpt-siwc`。通过 DSH 安装后，它位于 profile 的 `node_modules` 中，因此请在 profile 目录里用 `npx` 运行：

```bash
cd ~/.dsh/profiles/web          # 或 $DSH_HOME/profiles/<name>
npx dsh-chatgpt-siwc help
```

每个命令都接受 `--store <path>`（使用另一个账户文件）和 `--lang zh|en`（也可写作 `--lang=zh`，选择输出语言）。不传 `--lang` 时，语言依次跟随 `LC_ALL`、`LC_MESSAGES`、`LANG`；以 `zh` 开头的值选择简体中文，其他值选择英文。只有面向人的文字会被翻译。JSON、错误码、命令名、参数、模型 slug 和 URL 原样输出。

失败时，命令向标准错误输出 `<CODE>: <message>`，并以状态码 `1` 退出。未知命令或无效的 `--lang` 值会打印用法并以 `1` 退出。

## 命令

本节是命令参考。

| 命令 | 作用 |
| --- | --- |
| `login` | 交互式登录（见[登录与账户](Sign-in-and-accounts-zh-CN)）。默认重新连接活动账户的注册。打印账户的公开视图以及是否授予了套餐用量。 |
| `status` | 打印活动账户的公开视图（不含令牌）以及是否授予了套餐用量；未登录时输出 `未登录。请运行：dsh-chatgpt-siwc login`。 |
| `models` | 获取目录，按 slug 合并到已保存的目录并保存，然后每个可见模型打印一行：slug、显示名称和推理力度（逗号分隔，没有则为 `-`）。使用默认可见性规则。 |
| `logout` | 在 OpenAI 撤销刷新令牌，然后清除本地令牌，并说明撤销是否得到确认。 |
| `doctor` | 打印不含令牌的 JSON 诊断（见下文）。 |
| `discover` | 打印不含令牌的就绪摘要；加 `--json` 时打印完整 JSON 报告（见下文）。 |
| `help`、`-h`、`--help` | 打印用法。 |

各命令的参数：

| 参数 | 命令 | 含义 |
| --- | --- | --- |
| `--no-browser` | `login` | 只打印授权 URL，不打开浏览器 |
| `--new` | `login` | 注册一个新应用，而不是重新连接活动的注册 |
| `--name <agent name>` | `login` | 首次注册时显示的应用名称（默认 `DSH SIWC`） |
| `--client-id <oaiapp_…>` | `login` | 重新连接某个指定的已保存注册 |
| `--purge` | `logout` | 同时从账户文件中删除这条账户记录 |
| `--refresh` | `discover` | 先获取实时目录（仅在已登录且有套餐访问时） |
| `--json` | `discover` | 打印完整 JSON 报告 |
| `--store <path>` | 全部 | 使用这个账户文件 |
| `--lang zh\|en` | 全部 | 输出语言 |

## doctor

本节说明诊断报告的内容，以及应该关注什么。

每次安装或更新之后，第一件事就是运行 `doctor`。它的输出不含令牌、ID 令牌、邮箱或姓名，可以直接贴到 issue 里。输出中包含注册的 client id（`oaiapp_…`），它标识应用注册，但不是机密。

```bash
npx dsh-chatgpt-siwc doctor
```

| 字段 | 含义 |
| --- | --- |
| `loaded.version`、`loaded.root` | 实际运行的代码的版本和目录。如果与你安装的不一致，说明有另一个副本遮蔽了它。 |
| `node`、`platform` | Node 版本和 `platform-arch` |
| `dshHomeEnv` | `DSH_HOME` 的值，或 `null` |
| `store` | 账户文件路径、是否存在、权限模式，以及以秒计的文件年龄 |
| `lock` | `accounts.json.lock` 的同样信息。没有任何进程在运行时锁仍然存在，说明有写入方卡住了。 |
| `hostId` | `present` 或 `absent`（`host.json` 中稳定的安装 ID） |
| `registrations[]` | 每个注册的 `clientId`、`active`、`identityVerified`、`signedIn`、`planGranted`、`scopes`、`savedAt` |
| `callback` | `127.0.0.1`、路径 `/auth/callback`、首选端口 `1455`，以及该端口当前是否空闲 |

卡片的账户控制器通过 `diagnose` 调用提供同一份报告。

## discover 与 siwc_discover 工具

本节介绍人和 DSH 智能体都能读取的就绪报告。

```bash
npx dsh-chatgpt-siwc discover            # 摘要，加每个模型一行
npx dsh-chatgpt-siwc discover --refresh  # 先刷新目录
npx dsh-chatgpt-siwc discover --json     # 完整报告
```

JSON 报告分为六部分：

| 部分 | 内容 |
| --- | --- |
| `plugin` | 名称、版本、提供方路由、设置命名空间、应用名称、加载目录 |
| `auth` | 是否已登录、是否授予套餐用量、主机 ID 是否存在、账户文件路径、账户数量、活动 client id、作用域、保存时间。不含邮箱或姓名。 |
| `models` | `source`（`live`、`cache` 或 `none`）、数量、目录更新时间，以及每个模型的 slug、显示名称、上下文窗口、推理力度和 `imageInput` |
| `capabilities` | 请求路径当前的行为：`storeFalse`、`stream`、亲和性请求头名称（`session-id`）、`systemPromptUpdate`、加密推理重放，以及输入标志 `textOnlyInput: false`、`surfaceImageInput: true`、`fileInput: false`、`toolResultAttachmentInput: false` |
| `diagnostics` | 锁是否被持有、首选回调端口及其是否空闲、`DSH_HOME` |
| `summary` | 中英文各一行的摘要 |

输入标志由请求映射器支持的输入类型计算得出，所以接入图片输入后会自动变化。

在 DSH 中，同一份报告以工具 `siwc_discover` 的形式提供给智能体，在 DSH 提供工具服务时注册。参数为 `action`（`all`、`status` 或 `models`，默认 `all`）、`refresh`（默认 `false`）和 `lang`（`en` 或 `zh`）。不带 `refresh: true` 的调用只读取本地状态，并被标记为可以并发运行。以编程方式使用时，可以从 `dsh-chatgpt-siwc/discover` 导入 `discoverSiwc` 和 `createSiwcDiscoveryTool`。

CLI 的 `discover` 和该工具使用默认可见性规则；DSH 模型选择器还会遵循 `includeHiddenModels`（见[模型与目录](Models-and-catalog-zh-CN#模型选择器显示什么)）。
