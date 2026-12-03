# dsh-chatgpt-siwc

**English** | [简体中文](Home-zh-CN)

`dsh-chatgpt-siwc` is a DeepSeek Harness (DSH) plugin that serves model calls from your own ChatGPT plan. It signs you in through Sign in with ChatGPT (SIWC) with OpenAI's dynamic registration, then calls the public Responses API at `https://api.openai.com/v1` with the token issued to this app for your account. It is its own SIWC client: it does not wrap the Codex CLI, read Codex credentials, or proxy a chat product.

Current release: **2.3.0** on npm (`latest`), `main` branch (`v2.3.0`). MIT licensed.

## Start here

This section routes you to the page that answers your first question.

| You want to | Read |
| --- | --- |
| Install the plugin into DSH | [Install](Install) |
| Connect your ChatGPT account and see what sign-in does | [Sign-in and accounts](Sign-in-and-accounts) |
| Change the provider route, effort, Fast tier, or context budget | [Configuration](Configuration) |
| Understand which models appear in the picker and why | [Models and catalog](Models-and-catalog) |
| See how the prompt cache works and what was measured | [Prompt cache](Prompt-cache) |
| Check what the plugin sends, and what it never touches | [Route and compliance](Route-and-compliance) |
| Read how the plugin and its `siwc-core` engine fit together | [Architecture](Architecture) |
| Run `login`, `status`, `models`, `discover`, or `doctor` | [CLI and doctor](CLI-and-doctor) |
| Fix an error code | [Troubleshooting](Troubleshooting) |
| Short answers to common questions | [FAQ](FAQ) |
| See what changed between releases | [Changelog](Changelog) |
| Build, test, or send a change | [Contributing](Contributing) |

## What it is and is not

This section sets the boundary in five lines, so you can tell quickly whether this plugin is the one you want.

- It **is** one LLM provider route for DSH (`siwc-dsh-core` by default), one settings card in the DSH web client, one discovery tool (`siwc_discover`), and one command-line tool (`dsh-chatgpt-siwc`).
- It **is** a SIWC client written for DSH: OAuth with PKCE against a loopback callback, then `POST /v1/responses` with `store: false` and `stream: true`.
- It **is not** a Codex wrapper. It never calls `chatgpt.com/backend-api/codex`, never reads `~/.codex/auth.json`, and never uses the Codex CLI's client id.
- It **is not** a chat front end or an API proxy. Requests come only from DSH on your machine, for your signed-in account.
- It **is not** affiliated with or endorsed by OpenAI or DeepSeek. "ChatGPT" is a mark of OpenAI and is used here descriptively.

## Requirements at a glance

This section lists what has to be true before installing.

- Node `^22.19.0 || >=24.0.0` and DeepSeek Harness `>=0.2.2-rc.1 <0.3.0`.
- A ChatGPT plan that allows plan usage in third-party apps, and approval of plan usage on the consent screen.
- The browser you sign in with must run on the same machine as DSH, because the sign-in callback listens on `127.0.0.1`.
- Network access to `auth.openai.com` and `api.openai.com`.

Source: [github.com/calisweetleaf/dsh-siwc-native](https://github.com/calisweetleaf/dsh-siwc-native) · Package: [npmjs.com/package/dsh-chatgpt-siwc](https://www.npmjs.com/package/dsh-chatgpt-siwc)
