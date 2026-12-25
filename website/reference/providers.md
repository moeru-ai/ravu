# Model providers

A provider is a service that supplies one or more of a chat model, search, speech to text, text to speech and image generation. RAVU knows a set of providers by name. It also reaches any other server whose base URL and request format you give it.

`ravu connect` writes the credentials of one provider to `secrets.env` in the config directory. `ravu model` then lists only the models that RAVU can reach with the keys it has.

## Built-in providers

| Provider | Parts | Chat format | Environment variable | Default model |
| --- | --- | --- | --- | --- |
| `openai` | chat, search, speech to text, text to speech, images | `responses` | `OPENAI_API_KEY` | `gpt-6-luna` |
| `anthropic` | chat, search | `messages` | `ANTHROPIC_API_KEY` | `claude-haiku-5-5` |
| `deepseek` | chat, search, speech to text, text to speech | `messages` | `DEEPSEEK_API_KEY` | `deepseek-flash` |
| `openrouter` | chat, search | `responses` | `OPENROUTER_API_KEY` | `openai/gpt-4.1-mini` |
| `opencode-go` | chat | `responses` | `OPENCODE_API_KEY` | `gpt-6-luna` |
| `codex` | chat | Codex | a Codex sign-in | `gpt-6-luna` |
| `tavily` | search | none | `TAVILY_API_KEY` | none |
| `edge` | text to speech | none | none | none |

The default model is what RAVU suggests for that provider. You can use any model ID that the provider serves.

### openai

Base URL `https://api.openai.com/v1/` for both `responses` and `chat`. RAVU uses `responses`. Server-side search is the `web_search` tool. The embedding model is `text-embedding-3-small`.

### anthropic

Base URL `https://api.anthropic.com/v1/`, format `messages`. Server-side search is the `web_search_20250305` tool.

### deepseek

Base URL `https://api.deepseek.com/` for `chat`, and `https://api.deepseek.com/anthropic/v1/` for `messages`. RAVU uses `messages`. It offers no server-side search.

### openrouter

One base URL, `https://openrouter.ai/api/v1/`, for all three formats. RAVU uses `responses`. Server-side search is the `openrouter:web_search` tool. The embedding model is `openai/text-embedding-3-small`.

### opencode-go

Base URL `https://opencode.ai/inference/go/openai/v1/` for `responses` and `chat`, and `https://opencode.ai/inference/go/anthropic/v1/` for `messages`. RAVU uses `responses`. It sends a `User-Agent` of `ravu` and an `x-opencode-session` header with every request, with one session ID for each time RAVU starts.

### codex

Codex uses the sign-in of a ChatGPT account instead of a key. `ravu connect codex` keeps an existing sign-in, adopts the one of the Codex CLI at `~/.codex/auth.json`, or starts a new sign-in and writes the tokens to `codex-auth.json` in the config directory. `ravu doctor` checks that sign-in.

As a decision model, a Codex model always uses the `chat` type.

### tavily

Search only. The `TAVILY_API_KEY` key is optional. Without it, the `tavily` backend of the `web-search` plugin uses Tavily's keyless access. It also asks without the key when a request with the key fails.

### edge

Microsoft Edge's speech service. It needs no key, and it is the default provider of the `tts` plugin.

## Other providers

`ravu connect` also lists every provider in the [models.dev](https://models.dev) catalog that it has not already built in, and writes the one you choose as a table in `config.toml`. RAVU keeps that catalog in `models.dev.json` in the data directory, and reads it again when the network is reachable.

## Custom providers

A server that neither list names works when you give its base URL and its request format. `ravu connect` with the `another` choice, or `ravu setup --base-url <url>`, asks for them and writes a `[model_providers.<name>]` table:

```toml
model = "my-model"
model_provider = "local"

[model_providers.local]
base_url = "http://localhost:8080/v1"
wire_api = "chat"
env_key = "LOCAL_API_KEY"
```

The formats are `responses` for OpenAI Responses, `messages` for Anthropic Messages, and `chat` for OpenAI Chat Completions. The key is read from the variable that `env_key` names, `RAVU_MODEL_API_KEY` by default, first from `secrets.env` and then from the environment. The keys of the table are on the [Configuration](/reference/config#model_providers) page.

On Chat Completions, a tool result can hold text only. When a tool returns an image, RAVU sends it in the message right after the tool results.

## Decision model

The decision model answers the small questions: the guard's verdict on a shell command, the Glance judgement on a group chat, and the appraisal of a burst. Without a decision model, RAVU uses the main model for these.

```toml
[decision]
model = "gpt-4.1-mini"
model_provider = "openai"
```

`ravu model --decision` writes this table. [Configuration](/reference/config#decision) describes its `type` key.

## Fallback models

`fallback_models` is a list of models that RAVU tries in order when the main model fails. A model is asked twice when the failure can be retried, and RAVU then moves to the next one. A failure it cannot retry moves on at once. A model that failed is left alone for 60 seconds, and the list is tried from the top again after that.

```toml
[[fallback_models]]
model = "gpt-4.1-mini"
model_provider = "openai"
```

`ravu model --fallback` writes the first entry. `ravu status` shows which model answered and how long it is left alone. `ravu doctor` asks each fallback model to answer. Each entry has the same keys as `[decision]`, without `type`.

## Search on the server

`openai`, `anthropic` and `openrouter` offer search on their own side. When the main model is one of them, RAVU adds that tool and does not add the `web_search` tool of the `web-search` plugin. For every other model, the plugin's backends do the search.
