# 提示缓存：机制与实测

[English](Prompt-cache) | **简体中文**

本页说明插件如何在一段 DSH 对话中保持 OpenAI 提示缓存的命中、测到了什么，以及哪些还没有被证实。这一点很重要，因为套餐路线以 `store: false` 运行：每次请求都会重发完整对话，长会话是否可行取决于缓存。

## 机制

本节列出请求构建器为保持每轮请求前缀一致所做的五件事。

1. **稳定的缓存键。** `prompt_cache_key` 就是 DSH 会话 ID。超过 64 个字符的 ID 会替换为它的 SHA-256 十六进制摘要，而不是截断，因此键仍然稳定。
2. **同一个键也作为请求头发送。** 有会话 ID 时，请求还会带上 `session-id` 请求头，值与 `prompt_cache_key` 完全相同。没有会话 ID 时两者都不发送。代码把这个请求头视为亲和性提示；关于它已知和未知的部分，见[尚未证实的部分](#尚未证实的部分)。
3. **系统提示保持原位。** 只有对话最开头的系统消息会成为 `instructions`。后面出现的系统消息会在原位置成为 `developer` 输入项。适配器向 DSH 声明 `systemPromptUpdate: 'in-history'`，所以系统提示变化时，DSH 会把变化追加到历史中，而不是重写第一条消息；重写第一条消息会让整个已缓存的前缀失效。
4. **推理被重放，而不是重做。** 当生效的推理力度不是 `none` 时，请求会要求返回 `reasoning.encrypted_content`。每个完成的推理项都保存在 DSH 消息上，并在后续轮次中放在对应工具调用之前发回。只有当重放键与当前账户和模型一致时才会重放：`sha256(JSON [client_id, subject, model])` 的前 32 个十六进制字符。这个键不含令牌或邮箱。没有设置推理力度时，不会请求加密推理，也不会重放任何内容。
5. **其他内容一律不进入请求体。** 目录元数据、`serviceTier`（解析为 `default` 时）、`contextBudget`、`modelOverrides`、`includeHiddenModels` 和用量遥测，都不会改变 `instructions` 或 `input`。有一个测试在上述所有变化下构建同一段对话，并要求请求体逐字节一致；唯一允许不同的字段是 `service_tier: "priority"`。40 个黄金夹具固定了确切的请求字节和流分块。

```text
prompt_cache_key  = sessionId                        (sha256 hex when longer than 64 chars)
session-id header = prompt_cache_key
replay key        = sha256(JSON [client_id, subject, model]).slice(0, 32)
instructions      = leading system messages only; later ones become developer items in place
```

## 查看你自己的命中率

本节说明在哪里看到缓存在你的账户上起作用。

卡片的账户面板上有 **本地用量计**：OpenAI 报告给本插件、并在本地记录的请求数、输入、缓存读取和输出 token。它按下式显示 **缓存命中率**：

```text
cache hit % = cacheReadTokens / (inputTokens + cacheReadTokens)
```

这里的 `inputTokens` 是未命中缓存的部分：插件在把用量报告给 DSH 之前，会从原始输入数中减去缓存 token。用量计是本应用消耗的本地记录，不是你的套餐剩余额度；剩余额度请通过卡片上的 **管理用量** 链接查看。

## 实测结果

本节记录本插件现有的每一项测量，以及测量条件、日期和来源。

**实时 DSH 会话**（由维护者于 2026-12-02 记录在 2.2.0 更新日志和仓库的 `CONTEXT.md` 中；会话日志本身没有公开）：

| 会话 | 总 token | 命中缓存 | 未命中 | 缓存占比 |
| --- | --- | --- | --- | --- |
| A | 10,353,568 | 未记录 | 未记录 | 无法核实：记录只给出 98% 的比率，没有命中与未命中的明细 |
| B | 17,641,483 | 17,071,616 | 491,419 | 96.8%（17,641,483 中的 17,071,616） |

会话 B 中，命中与未命中之和为 17,563,035，比记录的总数少 78,448。记录中没有任何内容解释这个差额，因此明细并不完整，96.8% 是相对记录的总数计算的。更新日志把这个会话四舍五入为 97%，把会话 A 写作 98%；两者都没有完整明细支撑。

**会话中途切换探针**（`scripts/probe-v220.mjs`，不随 npm 包发布；运行于 2026-12-02 23:43 UTC）。同一段对话使用固定的 `session-id` 和 `prompt_cache_key`，静态前缀 23,546 个字符（系统 10,661，用户 12,885），每轮间隔 10 秒：

| 轮次 | 模型 | 发送的层级 | 输入 token | 命中缓存 | 命中 | 延迟 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `gpt-6.2-astra` | default | 4,135 | 0 | 冷启动 | 2,075 ms |
| 2 | `gpt-6.2-astra` | default | 4,159 | 2,176 | 52.32% | 1,458 ms |
| 3 | `gpt-6.2-astra` | priority | 4,183 | 0 | 冷缓存 | 1,842 ms |
| 4 | `gpt-6.2-sol` | default | 4,207 | 0 | 冷缓存 | 1,212 ms |

解读：第二轮前缀相同，命中了缓存；切换 `service_tier` 或模型的那一轮落在冷缓存上。第 3 轮的完成结果同样是 `default`（见下文）。探针会在运行它的机器上把脱敏后的 JSON 报告写到 `/tmp/siwc-v220-probe-report.json`；这份报告不在仓库里。

**独立基准测试。** Kogen Bench 的 `chatgpt-session-cache-1` 轮次（2026-10-25，另一个客户端，走同一条 `api.openai.com/v1/responses` 套餐路线）用多种请求形态发送了一段 8 轮的合成对话。只在请求体中放键时，6 次运行的缓存占比中位数都是 0.00；带上 `session_id` 请求头时，在两个模型上的 6 次运行均为 0.91 到 0.98。来源：[bench.kogen.dev/rounds/chatgpt-session-cache-1](https://bench.kogen.dev/rounds/chatgpt-session-cache-1/)。该轮次使用的请求头拼写是 `session_id`；本插件发送的是 `session-id`。

**离线测试。** `tests/prompt-cache.test.ts` 检查缓存键、请求头、原位系统提示、`in-history` 声明、加密推理经由 DSH 自己的消息组装器往返，以及配置变化时请求体逐字节一致。

## 快速层级探针

本节记录对 `service_tier: "priority"` 的唯一一次实时测试，因为结果尚未显示该层级真正生效。

2026-12-02 23:43 UTC，对 `gpt-6.2-astra`（其目录列出了 `priority`）发送了一次带 `service_tier: "priority"` 的请求，在 1,391 ms 内返回 HTTP `200`，输入 11、命中缓存 0、输出 5 个 token。`response.created` 事件报告 `service_tier: "auto"`，`response.completed` 报告 `service_tier: "default"`。响应带有 `x-codex-safety-buffering-enabled: true` 和 `x-codex-safety-buffering-faster-model: gpt-6-luna`。

也就是说，请求按设计发送并被接受，但这次运行没有显示套餐实际采用了快速层级。

## 尚未证实的部分

本节直接列出未决问题，避免把上面的数字理解得超出其含义。

- **快速层级。** 唯一一次实时探针以 `default` 完成。套餐路线是否会真正采用 priority，尚未确认。
- **请求头拼写。** 插件的实时会话在使用 `session-id` 请求头时缓存占比很高。独立基准测试测的是 `session_id`。OpenAI 是否对两种拼写一视同仁，尚未单独测试。
- **因果关系。** 没有通过本插件做过带请求头与不带请求头的对比。实时会话体现的是五项机制的综合效果。
- **会话 A 的明细。** 只记录了总数和比率，所以它的 98% 无法核实。
- **会话 B 的差额。** 命中与未命中之和比记录的总数少 78,448 个 token，原因没有任何说明。
- **与 Codex CLI 的对比。** 尚未做同任务的 A/B 对比，因此不作任何比较。
- **套餐计量。** 套餐用量计如何计算缓存 token，这里没有测量。独立基准测试对此的尝试没有得出结论。
