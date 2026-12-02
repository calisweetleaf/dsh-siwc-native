# Security Policy

English | [简体中文](SECURITY.zh-CN.md)

## How this plugin handles credentials

- Sign-in uses the official Sign in with ChatGPT (SIWC) OAuth flow with PKCE
  (S256). There is no client secret.
- Tokens are stored only on the local machine, in an owner-only file
  (`chatgpt-siwc/accounts.json`, mode `0600`, directory `0700`) under the Harness
  home. Writes are atomic and cross-process locked.
- No command, log line, error message, test, or diagnostic ever prints a token.
  The account remote and the `status` / `doctor` CLI return identity and plan
  facts only.
- Access tokens are sent only to `api.openai.com` (or a configured loopback
  host). The plugin never contacts Codex endpoints and never reads
  `~/.codex/auth.json`.
- Plan usage is gated by the granted `chatgpt.tokens.use.direct` scope, not by
  identity. Per-app caps are managed by the user in ChatGPT settings.

## Supported versions

Security fixes target the latest published release line. Pre-release (`rc`)
builds are supported on a best-effort basis.

## Reporting a vulnerability

Please report suspected vulnerabilities **privately** through GitHub Security
Advisories:

https://github.com/calisweetleaf/dsh-siwc-native/security/advisories/new

Do not open a public issue for a security problem. Include reproduction steps
and impact; we will respond and coordinate a fix and disclosure.

## Scope

In scope: this plugin's own OAuth, token storage, and request handling. Out of
scope: OpenAI's service and account system, and the DeepSeek Harness host
itself — report those to their respective owners.
