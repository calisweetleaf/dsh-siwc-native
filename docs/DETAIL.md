## Sign in with ChatGPT

This plugin adds a **siwc-dsh-core** model provider (configurable via `provider`) that draws on your own ChatGPT plan through OpenAI's official Sign in with ChatGPT flow and the public Responses API.

1. Open this plugin's card and choose **Sign in with ChatGPT**.
2. Approve the app and **ChatGPT plan** access in the browser.
3. Return here: the card shows *Connected*, displays your cached model catalog and local cache hit rate, and the model picker lists ChatGPT models.

You can configure `serviceTier` (`default` omits `service_tier`; `priority` requests Fast tier when disclosed by the model and may consume plan usage faster), `contextBudget` (clamped to each model's catalog context window), `includeHiddenModels`, and per-model `modelOverrides` directly on the card.

Your sign-in stays on this computer (an owner-only file in the Harness home). Tokens are sent only to `api.openai.com`. Requests count toward your ChatGPT plan limits; review or disconnect the app any time in ChatGPT settings.

If sign-in stops, the card shows the step it stopped at. `dsh-chatgpt-siwc doctor` and `dsh-chatgpt-siwc discover` print token-free diagnostics (and when DSH's `tools` service is mounted, the `siwc_discover` tool exposes the same token-free status and model catalog).

Measured live DSH sessions reach a **96.8–98%** prompt-cache hit rate (98% at 10,353,568 tokens; 96.8% at 17,641,483 tokens, i.e. 17,071,616 cached of 17,641,483), while switching `serviceTier` or `model` mid-session incurs a cold cache on the switched turn. Surface user images are sent as `input_image` `data:` URLs to models whose catalog discloses image input (text placeholder otherwise); files and tool-result attachments remain text-projected. Live Ultra inference has not been tested. Not affiliated with or endorsed by OpenAI or DeepSeek.
