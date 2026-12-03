# 参与贡献

[English](Contributing) | **简体中文**

本页说明如何构建和测试插件、修改必须遵守哪些规则，以及如何提交。完整指南见仓库中的 [CONTRIBUTING.zh-CN.md](https://github.com/calisweetleaf/dsh-siwc-native/blob/main/CONTRIBUTING.zh-CN.md)。

## 构建与测试

本节给出每个修改都必须通过的命令，与 CI 运行的完全相同。

```bash
git clone https://github.com/calisweetleaf/dsh-siwc-native.git
cd dsh-siwc-native
npm ci
npm run typecheck     # core、服务端和客户端项目
npm test              # 先构建，再运行 vitest
npm pack --dry-run    # 确认包内容
```

CI（`.github/workflows/ci.yml`）对每个拉取请求和每次推送到 `main`，都在 Node 22 和 24 上运行这四个步骤。`lib/` 由构建从 `src/` 生成；请修改 `src/` 后重新构建，永远不要手动修改 `lib/`。

要在 DSH 中试用修改，请打包并把 tarball 安装到某个 profile，方法见[安装](Install-zh-CN#从克隆的源码构建本地-dsh-开发)。

## 修改必须遵守的规则

本节列出在拉取请求中不可商量的边界。

- **只走 SIWC。** 不使用 Codex 凭据、Codex 端点、Codex client id，不使用令牌池或中转。见[路由与合规](Route-and-compliance-zh-CN)。
- **套餐用量是一项授权。** 模型调用需要 `chatgpt.tokens.use.direct` 作用域；仅登录不会启用任何功能。
- **以省略为约定。** 不要添加套餐路线拒绝的字段。黄金夹具固定了请求字节和流分块；改变模型所见内容的修改，必须在同一次修改中更新黄金夹具并说明原因。
- **引擎保持可移植。** `packages/siwc-core` 不导入任何宿主模块，也不导入任何 `node:*` 模块；`tests/architecture.test.ts` 强制这一点。
- **任何地方都不出现机密。** 令牌、ID 令牌、原始目录条目、`base_instructions` 和私人主目录路径，不得出现在日志、CLI 输出、远程调用投影、测试、文档和提交中。永远不要把真实登录或撤销当作测试来运行。
- **测试只增不减。** 不得为了让修改通过而删除或削弱测试。测试不得使用真实端点或真实账户。

## 语言

本节说明测试强制要求的英文与简体中文一致性。

面向用户的文字分布在六个词典文件中：`packages/siwc-core/src/locales/errors.ts`、`src/locales/cli.ts`、`src/locales/pages.ts`、`src/client/locales.ts`、`locale/en.json` 和 `locale/zh.json`。`tests/i18n.test.ts` 要求两种语言的键和占位符名称完全一致、中文字符串中含有 CJK 文字，并检查用词 `你` 和 `账户`（不用 `您` 或 `帐户`）。README 的中英文版本会检查章节和代码块是否对应。

## 翻译术语表

本节是项目中所有简体中文文字都遵循的术语和格式规则，适用于卡片、CLI、错误消息、README 和本 wiki。

中文是一等语言，而不是最后才补的翻译：说中文的 DSH 用户应当不读英文也能完成安装、登录、选择模型和排查错误。术语与现有卡片文案一致。

| English | 简体中文 | 规则 |
| --- | --- | --- |
| Sign in with ChatGPT（产品名） | Sign in with ChatGPT | 正文中作为专有名词保留 |
| Sign in with ChatGPT（按钮） | 使用 ChatGPT 登录 | 操作标签 |
| ChatGPT、OpenAI、DeepSeek Harness、Cordis、SIWC、OAuth | 不变 | 品牌名和协议名一律不翻译 |
| plan / plan usage | 套餐 / 套餐用量 | |
| account | 账户 | 不用“帐户” |
| connected / not connected | 已连接 / 未连接 | |
| disconnect | 断开连接 | |
| reasoning effort | 推理力度 | |
| provider route | 提供方路由 | |
| access token | 访问令牌 | |
| Manage usage | 管理用量 | |
| model picker | 模型选择器 | |
| sign out | 退出登录 | 用于 CLI 和页面正文；卡片按钮仍为“断开连接” |
| consent screen | 授权确认页 | |
| per-app cap | 单应用上限 | |
| loopback (listener) | 本地回环（监听器） | |
| refresh token / ID token | 刷新令牌 / ID 令牌 | |
| provider (upstream) | 提供方 | |
| Usage（ChatGPT 设置页） | “用量”（Usage） | 首次出现时在括号中保留英文页面名 |

本 wiki 另外使用以下术语，凡卡片中已有的均取自卡片文案：

| English | 简体中文 |
| --- | --- |
| model catalog / Refresh Catalog | 模型目录 / 刷新目录 |
| service tier / Fast | 服务层级 / 快速 |
| context window / context budget | 上下文窗口 / 上下文预算 |
| prompt cache / cache hit rate / cold cache | 提示缓存 / 缓存命中率 / 冷缓存 |
| revoke | 撤销 |
| scope (OAuth) | 作用域 |
| settings card | 设置卡片 |
| clamp (a value) | 钳制 |

格式规则：

- 中文句子使用全角标点（，。：；（）“”——）；代码、路径、命令和 URL 中使用半角标点。
- 中文与英文单词或数字之间留一个空格（`你的 ChatGPT Plus/Pro 套餐`），全角标点旁边不留空格。
- 称呼读者用“你”，不用“您”。
- 占位符写作 `{name}`，两种语言完全相同。错误码、JSON 键、模型 slug、命令和 URL 一律不翻译。
- 语言 ID 为 `zh` 和 `en`，一起注册，回退语言为 `en`。插件提供的任何 HTML 在 `zh` 生效时都设置 `<html lang="zh-CN">`。繁体请求（`zh-TW`、`zh-HK`、`zh-MO`、`zh-Hant`）解析为简体文案，因为目前还没有繁体词典。

## 提交修改

本节说明如何提交你的工作。

向 [calisweetleaf/dsh-siwc-native](https://github.com/calisweetleaf/dsh-siwc-native) 提交拉取请求，写明行为变化和测试证据，不要夹带无关改动。贡献内容以 MIT 许可授权。安全问题请按 [SECURITY.zh-CN.md](https://github.com/calisweetleaf/dsh-siwc-native/blob/main/SECURITY.zh-CN.md) 中的私下报告流程处理，不要提交公开 issue。

提问和想法请发到仓库的 [Discussions](https://github.com/calisweetleaf/dsh-siwc-native/discussions)。
