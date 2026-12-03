# Frequently asked questions

**English** | [简体中文](FAQ-zh-CN)

This page answers the questions people ask most often, each in a few lines, with a link to the page that has the detail.

## About the plugin

This section answers what the plugin is and how it relates to other projects.

**Is this a Codex wrapper?**
No. It is its own Sign in with ChatGPT client. It registers itself with OpenAI through the documented dynamic-registration flow and calls the public Responses API. It never runs the Codex CLI, never reads `~/.codex/auth.json`, and never calls the Codex backend. See [Route and compliance](Route-and-compliance).

**Is it a chat app?**
No. It adds a model provider to DeepSeek Harness. DSH stays the app you use; this plugin only supplies the models and the sign-in.

**Is it official, or endorsed by OpenAI or DeepSeek?**
No. It is an independent MIT-licensed project. It uses the sign-in flow OpenAI publishes for open-source, locally run apps, under OpenAI's Sign in with ChatGPT Terms.

**Do I need an OpenAI API key?**
No. Model calls use your ChatGPT plan through the SIWC token. No API key is read or sent.

## Accounts and plans

This section covers eligibility, limits, and cost.

**Which ChatGPT plans work?**
OpenAI decides. Its documentation lists eligible Go, Plus, Pro, and Business subscribers for plan usage in apps; Business workspaces need an admin to allow it. If your account is not eligible, model calls fail with `AUTH` and a message saying so. See [Sign-in and accounts](Sign-in-and-accounts#signing-in-is-not-the-same-as-plan-access).

**Does it cost anything?**
The plugin is free. Usage counts toward your existing ChatGPT plan limits; connecting the app adds no allowance.

**Can I limit how much of my plan it uses?**
Yes, on the ChatGPT side: **Settings > Usage**, under app limits, as a weekly percentage of your plan. The card's local spend meter shows what this app recorded, but it is not your remaining budget.

**Can several people share one signed-in account?**
No. The plugin has no pooling or sharing, and OpenAI's terms forbid using one user's plan for another user's requests.

**I signed in but models fail with `AUTH`.**
Plan usage was probably not approved on the consent screen. Sign in again and approve it. See [Troubleshooting](Troubleshooting).

## Models and features

This section covers what you can expect from the models and the request path.

**Why does the picker show different models than ChatGPT?**
It shows what your account's catalog returns for API use, filtered by the catalog's visibility flags. See [Models and catalog](Models-and-catalog).

**Why is there no effort selector for some models?**
The catalog lists no efforts for them, and the plugin does not invent any. You can supply them with `modelOverrides`.

**Can I send images or files?**
Not yet. DSH attachments are replaced with DSH's placeholder text so the conversation still sends. The engine can already encode an inline image; wiring it through from DSH is open work.

**Does the Fast tier make responses faster?**
Unproven. The plugin sends `service_tier: "priority"` only for models whose catalog lists it, and the one live probe so far completed as `default`. See [Prompt cache](Prompt-cache#fast-tier-probe).

**Does it support web search, code interpreter, or other hosted tools?**
No. Only your DSH function tools are sent.

**Is `ultra` effort supported?**
It appears in the picker for models that advertise it. Inference at `ultra` has not been tested live.

## Prompt cache and cost of switching

This section covers the cache questions that come up after the first long session.

**How good is the cache?**
In the one recorded live DSH session with a breakdown, 17,071,616 of 17,641,483 tokens were cached (96.8%), with a 78,448-token gap in the breakdown that nothing explains. A second session's 98% has no breakdown and cannot be checked. Conditions and limits are on [Prompt cache](Prompt-cache#measured-results).

**Why did my cached tokens drop to zero for one turn?**
Changing the model or `serviceTier` mid-conversation changes the request, so that turn starts on a cold cache. Later turns warm up again.

**Is this cheaper than the Codex CLI?**
No comparison has been run, so none is claimed.

## Privacy

This section covers where your data goes.

**Where are my tokens?**
Only in `chatgpt-siwc/accounts.json` under your DSH home, mode `0600`. No command prints them. See [Sign-in and accounts](Sign-in-and-accounts#where-the-account-is-stored).

**Does the plugin send anything to anyone other than OpenAI?**
No. Requests go to `auth.openai.com` and `api.openai.com` only, and the token is refused for any other origin (a loopback host is allowed for local testing).

## Glossary

This section defines the terms used across this wiki.

| Term | Meaning |
| --- | --- |
| SIWC | Sign in with ChatGPT: OpenAI's OAuth flow that lets a user's ChatGPT plan power an app |
| DSH | DeepSeek Harness, the host this plugin runs in |
| Cordis | The plugin framework DSH is built on; this package is a Cordis plugin registered through `cordis.patch.yml` |
| Provider route | The LLM route name the plugin registers in DSH (`siwc-dsh-core` by default) |
| Plan usage | Permission, granted at sign-in through the `chatgpt.tokens.use.direct` scope, for an app to draw on your ChatGPT plan |
| Dynamic registration | First sign-in with `client_id=dynamic_agent_client`, after which OpenAI issues this installation its own `oaiapp_…` client id |
| Catalog | Your account's model list from `GET /v1/models` |
| `prompt_cache_key` | The request field carrying the DSH session id, used for prompt caching |
| `session-id` header | The request header carrying the same value as `prompt_cache_key` |
| Cold cache | A turn whose prefix is not reused from cache (cached tokens 0) |
| Effort | A reasoning effort level such as `low` or `high`, taken from the model's catalog entry |
| Fast tier | `service_tier: "priority"`, requested by `serviceTier: priority` |
| `siwc-core` | The plugin's private engine package, bundled inside the npm tarball |
| `doctor` | The token-free diagnostics command |
