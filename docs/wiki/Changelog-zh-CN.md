# 更新日志

[English](Changelog) | **简体中文**

本页指向权威的变更历史，并用一行概括每个版本。完整条目（附源码指针）在仓库的更新日志中。

## 历史记录在哪里

本节列出持续更新的来源。

- [CHANGELOG.md](https://github.com/calisweetleaf/dsh-siwc-native/blob/main/CHANGELOG.md)（英文）和 [CHANGELOG.zh-CN.md](https://github.com/calisweetleaf/dsh-siwc-native/blob/main/CHANGELOG.zh-CN.md)（简体中文），按版本和改动涉及的部分分组。
- [GitHub 发布与标签](https://github.com/calisweetleaf/dsh-siwc-native/releases)。
- [npm 版本列表](https://www.npmjs.com/package/dsh-chatgpt-siwc?activeTab=versions)，即实际可以安装的版本。

wiki 不重复发布说明。本页与更新日志不一致时，以更新日志为准。

## 版本一览

本节列出已发布的版本，以及每个版本中最重要的变化。

| 版本 | npm 发布时间（UTC） | 概要 |
| --- | --- | --- |
| 2.3.0 | 2026-12-03 | 按模型目录门控的表面图片输入（`input_image` `data:` URL、PNG/JPEG/WEBP/GIF 魔数校验、单张 20 MiB 与单次请求 64 MiB base64 预算及 `IMAGE_OFFLOAD_REQUIRED`）；恢复本地化的 `CATALOG_ACCOUNT_CHANGED` 及用量记录账户变更拒绝错误；修复 pnpm DSH profile 下独立 CLI 模块边界；修正 96.8% 缓存算术说明。 |
| 2.2.0 | 2026-12-03 08:15 | 快速层级（`serviceTier`）受目录约束，并带一次性 `400` 回退；所有写入路径都按 slug 合并目录；`contextBudget` 与 `modelOverrides` 钳制；`includeHiddenModels`；用量窗口采集；卡片上的目录面板与缓存命中率；记录了实时缓存实测数据。 |
| 2.1.0 | 2026-12-02 19:08 | 完整引擎线首次发布：提示缓存亲和性请求头、原位系统提示、加密推理重放、可靠性与认证加固、打包在内的 `siwc-core` 引擎、响应头之前的准入截止时间、`siwc_discover` 工具，以及 CLI 中的 `discover`。 |
| 2.0.2 | 2026-11-11 07:24 | 缓存亲和性与推理修复；撤回了 2.0.0 的适配器改动。 |
| 2.0.1 | 2026-11-10 11:02 | 发布到 npm，但不含引擎线。 |
| 2.0.0 | 2026-11-10 09:41 | 首次发布到 npm；其准入截止时间在 2.0.2 中被撤回，在 2.1.0 中恢复。 |

更早的版本（`v1.0.0`、`v0.2.1-rc.3`）在仓库中有标签，但从未发布到 npm。

## 升级

本节说明升级到新版本时要做什么。

```bash
dsh plugin --profile web update dsh-chatgpt-siwc
```

重启 profile，然后在 profile 目录运行 `npx dsh-chatgpt-siwc doctor`，确认 `loaded.version`。账户文件和已保存的目录会保留。从 2.1.0 或 2.2.0 升级到 2.3.0 无需修改任何设置：`serviceTier` 为 `default` 且未附加图片时，文本请求字节不变。
