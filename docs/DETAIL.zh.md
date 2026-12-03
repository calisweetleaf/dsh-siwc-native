## 通过 ChatGPT 登录

此插件添加一个 **siwc-dsh-core** 模型提供方（可通过 `provider` 配置），通过 OpenAI 官方的 Sign in with ChatGPT 流程和公共 Responses API 使用你自己的 ChatGPT 套餐。

1. 打开此插件的卡片，选择 **使用 ChatGPT 登录**。
2. 在浏览器中同意此应用及 **ChatGPT 套餐** 访问。
3. 回到这里：卡片显示 *已连接*，展示缓存的模型目录与本地缓存命中率，模型选择器中会列出 ChatGPT 模型。

你可以在卡片中直接配置 `serviceTier`（`default` 省略 `service_tier`；`priority` 在模型声明支持时请求快速层级，但可能会更快消耗套餐额度）、`contextBudget`（钳位至不超过各模型目录的上下文窗口）、`includeHiddenModels` 以及单模型 `modelOverrides`。

登录信息只保存在本机（Harness 主目录中仅所有者可读的文件）。令牌只发送到 `api.openai.com`。请求计入你的 ChatGPT 套餐额度；可随时在 ChatGPT 设置中查看或断开此应用。

如果登录中断，卡片会显示停在哪一步。`dsh-chatgpt-siwc doctor` 与 `dsh-chatgpt-siwc discover` 会输出不含令牌的诊断报告（当 DSH 挂载了 `tools` 服务时，`siwc_discover` 工具也提供相同的不含令牌状态与模型目录）。

实时 DSH 会话实测提示缓存命中率达到 **96.8–98%**（10,353,568 tokens 时为 98%；17,641,483 tokens 时为 96.8%，即 17,641,483 中 17,071,616 命中缓存），在会话中途切换 `serviceTier` 或模型会在切换轮落在冷缓存上。用户消息中的表面图片会以 `input_image` `data:` URL 发给目录声明支持图片输入的模型（否则为文本占位符）；文件与工具结果内附件仍投影为文本。实时 Ultra 推理尚未测试。与 OpenAI 或 DeepSeek 无隶属或背书关系。
