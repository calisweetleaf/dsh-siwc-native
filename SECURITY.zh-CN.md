# 安全策略

[English](SECURITY.md) | 简体中文

## 本插件如何处理凭据

- 登录使用官方的 Sign in with ChatGPT（SIWC）OAuth 流程，带 PKCE（S256）。
  不使用 client secret。
- 令牌只保存在本机，位于 Harness 主目录下仅所有者可读的文件
  （`chatgpt-siwc/accounts.json`，权限 `0600`，目录 `0700`）。写入是原子的，
  并带跨进程锁。
- 任何命令、日志行、错误信息、测试或诊断都绝不打印令牌。账户 remote 以及
  `status` / `doctor` CLI 只返回身份和套餐信息。
- 访问令牌只发送到 `api.openai.com`（或配置的回环主机）。本插件绝不接触
  Codex 端点，也绝不读取 `~/.codex/auth.json`。
- 套餐用量由已授予的 `chatgpt.tokens.use.direct` scope 决定，而不是身份。
  单应用上限由用户在 ChatGPT 设置中自行管理。

## 受支持的版本

安全修复面向最新发布的版本线。预发布（`rc`）构建按尽力而为的方式支持。

## 报告漏洞

请通过 GitHub 安全公告**私下**报告疑似漏洞：

https://github.com/calisweetleaf/dsh-siwc-native/security/advisories/new

不要为安全问题公开提 issue。请附上复现步骤和影响；我们会回应并协调修复与
披露。

## 范围

范围内：本插件自身的 OAuth、令牌存储和请求处理。范围外：OpenAI 的服务与
账户系统，以及 DeepSeek Harness 主机本身——请向各自的所有者报告。
