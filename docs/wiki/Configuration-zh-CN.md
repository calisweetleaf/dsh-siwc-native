# 配置参考

[English](Configuration) | **简体中文**

本页列出插件接受的每一个配置键、各自改变什么，以及设置卡片如何编辑它们。所有键都在同一个设置命名空间 `dsh-chatgpt-siwc` 下。

## 设置的来源

本节说明一个值可能来自的两层，以及修改何时生效。

可以在两个地方设置值：

- DSH Web 客户端里的**设置卡片**。它写入 `dsh-chatgpt-siwc` 命名空间的用户层。
- **profile 补丁**（DSH profile 里的 `cordis.patch.yml`，或主目录级别的那一份）。它设置组合层。bundle 自带的补丁只设置 `provider` 和 `agentNameHint`。

卡片显示每个字段的生效值（用户层覆盖组合层），并在用户层带有该字段时标记 **已覆盖**。**重置** 会暂存一次清除，保存后该字段回到组合层的值。

每个键都是易变的（volatile）：提交的修改无需重启 DSH 即可生效。每个值都会在使用凭据或路由之前经过校验；无效的值会以 `INVALID_CONFIG` 被拒绝，原有配置继续生效。

## 配置键

本节是参考表。卡片标签是你在 Web 客户端里看到的名称；`—` 表示这个键没有卡片控件，只能在 profile 补丁中设置。

| 键 | 卡片标签 | 类型与默认值 | 作用 |
| --- | --- | --- | --- |
| `provider` | 提供方路由 | 字符串，`siwc-dsh-core` | DSH 用来选中这个提供方的 LLM 路由名。重命名时，路由和它的目录条目会一起切换；如果切换被拒绝，原路由继续服务，并记录错误。不能为空。 |
| `agentNameHint` | 注册时的应用名称 | 字符串，`DSH SIWC` | 首次注册时 OpenAI 授权确认页上显示的应用名称。不同安装请保持同一个名称。不能为空。 |
| `reasoningEffort` | 默认推理力度 | `none`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`、`ultra` 之一；未设置 | 调用没有指定推理力度时使用。如果所选模型的目录条目没有列出这个级别，就不发送，由模型使用自己的默认值。为某次调用显式选择的推理力度不会被放宽：不支持的级别会以 `UNSUPPORTED_REASONING_EFFORT` 失败。 |
| `serviceTier` | 服务层级 | `default` 或 `priority`；`default` | `default` 完全不发送 `service_tier` 字段。`priority` 请求快速层级，但只针对目录列出了 `priority`、且未被标记为不支持的模型。见[快速层级](#快速层级)。 |
| `contextBudget` | 上下文预算（tokens） | 正整数；未设置 | 报告给 DSH 的上下文窗口的全局上限。永远不会把模型抬高到超过其目录中的 `contextWindow`。 |
| `includeHiddenModels` | 包含隐藏的目录模型 | 布尔值；`false` | 同时列出目录中标记为 `visibility: "hide"` 的模型。工具类 slug `codex-auto-review` 和 `gpt-reserve` 仍然排除，除非它们出现在 `modelOverrides` 中。 |
| `modelOverrides` | 单模型覆盖配置（JSON） | 对象；未设置 | 按模型设置 `{ "contextWindow": number, "efforts": string[] }`。见[单模型覆盖配置](#单模型覆盖配置)。 |
| `apiBaseUrl` | API 基础 URL | URL；未设置（生产环境为 `https://api.openai.com/v1`） | 只接受默认端口上的 `https://api.openai.com`，或用于本地测试的 `127.0.0.1`、`[::1]`、`localhost` 上的 `http`/`https`。不能带凭据、查询串或片段。其他值一律拒绝，因为套餐令牌会附加到这个源上。 |
| `storePath` | 账户文件 | 路径；未设置（`$DSH_HOME/chatgpt-siwc/accounts.json`） | 改变账户文件的位置。 |
| `streamIdleTimeoutMs` | — | 正整数，毫秒；`300000` | Responses 流中两次收到字节之间允许的最长间隔，同时也是等待 HTTP 响应头的时间预算。 |

语言不是配置键。卡片跟随 DSH 宿主的语言设置；CLI 使用 `--lang zh|en`（见 [CLI 与 doctor](CLI-and-doctor-zh-CN)）。

## 上下文窗口的计算

本节说明 DSH 看到的上下文窗口是如何算出来的，因为有三个键会影响它。

对每个模型，插件取第一个已设置的值，然后钳制：

```text
candidate = modelOverrides[model].contextWindow  ?? contextBudget  ?? catalog contextWindow
reported  = min(candidate, catalog contextWindow)   when the catalog discloses a window
reported  = candidate                                when it does not
```

目录中的 `max_context_window` 会作为记录值保存，并显示在卡片的目录表里，但从不用来抬高窗口。如果目录和你的设置都没有给出窗口，插件就不报告窗口，而不是去猜一个。

## 单模型覆盖配置

本节说明这个 JSON 字段及其限制。

卡片接受一个以模型 ID 为键的 JSON 对象：

```json
{
  "gpt-6.2-astra": { "contextWindow": 200000 },
  "codex-auto-review": { "efforts": ["low", "medium"] }
}
```

卡片和插件会强制以下规则：

- 每个条目里只接受 `contextWindow` 和 `efforts`；出现其他键时，草稿无效并阻止保存。
- `contextWindow` 必须是正整数，并且仍会被钳制到目录窗口。
- `efforts` 中的每一项都必须是上表列出的推理力度名称之一。只有当目录条目自己没有列出任何推理力度时，才会使用覆盖配置里的推理力度；目录有列出时以目录为准。
- 把工具类 slug 写在这里，`includeHiddenModels` 才会显示它。
- 留空即清除该字段。

## 快速层级

本节说明 `service_tier: "priority"` 何时真正发送，以及 OpenAI 拒绝时会发生什么。

设置 `serviceTier: "priority"` 后，只有三个条件同时满足时，请求才会带上 `service_tier: "priority"`：设置为 `priority`；该模型缓存的目录条目列出了 `priority` 服务层级；插件没有为该模型记录 `priority` 不受支持。否则省略这个字段，请求体与 `default` 时逐字节相同。

如果 OpenAI 返回 `400` 且错误指明 `service_tier`，插件会丢弃该响应，在账户文件中为该模型记录 `priority` 不受支持，去掉这个字段，并把请求重试一次。这条记录在目录刷新后依然保留。`401` 会先被处理（强制刷新一次令牌），所以顺序是先处理 `401` 刷新，再处理 `400` 层级回退。第二次 `400` 不会再重试。

卡片把快速层级描述为“2 倍速度”，并提示它可能更快消耗套餐用量。这些是卡片上的说法；[提示缓存](Prompt-cache-zh-CN#快速层级探针)中记录的实时探针尚未显示该层级真正生效。

在对话中途切换 `serviceTier` 会改变请求，因此使用新设置发出的第一轮会落在冷缓存上。

## 卡片的保存行为

本节说明表单如何保存，避免把被拒绝的保存误认为丢失。

- 修改先暂存；点击 **保存** 之前不会写入任何内容。不是有效值的草稿会阻止保存，并保留你输入的文字。
- 清空文字即清除该字段（对于下拉选择字段，留空表示“使用默认值”）。
- 保存后，卡片会读回 DSH 实际接受的值。如果某项写入没有生效，卡片会提示，并保留草稿。
- 如果 DSH 以只读方式保存设置，卡片会提示，你需要改为编辑 profile 配置。
- `streamIdleTimeoutMs` 没有卡片控件；请在 profile 补丁中设置。

不通过卡片设置某个键时，在 profile 的 `cordis.patch.yml` 中为条目 ID `dsh-chatgpt-siwc` 添加一行；补丁语法见 DSH 的 profile 文档。DSH 会整体替换被指定行的 `config` 值，而不是合并键，所以补丁行要写全你想保留的每一个键。
