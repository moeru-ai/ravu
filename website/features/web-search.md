# Web search

The agent has a `web_search` tool. It takes one question and returns five results, each with a title, an address and a short description. The agent reads them and writes the links it used.

```toml
[plugins.web-search]
backends = [ "tavily" ]
```

The `web-search` plugin is on by default. `ravu setup web-search` asks which backends to use and connects the key of each one you choose.

## Choose a backend

| Backend | Key | What it searches |
| --- | --- | --- |
| `tavily` | `TAVILY_API_KEY`, optional | Tavily |
| `deepseek` | `DEEPSEEK_API_KEY`, or `apiKeys.deepseek` | DeepSeek |

Tavily answers without a key. With a key it uses your account, and without one it uses Tavily's keyless access. Either way the question leaves your machine for `api.tavily.com`.

DeepSeek needs its key and refuses to answer without one.

List more than one backend to have a fallback. RAVU asks them in the order you list them, and the first one that answers is the answer. If every one fails, it gets one error that names what each said.

```toml
[plugins.web-search]
backends = [
  "tavily",
  "deepseek"
]

[plugins.web-search.apiKeys]
deepseek = "${DEEPSEEK_API_KEY}"
```

## When it does not need the tool

Some model providers search on their own server, inside the model call: OpenAI, Anthropic and OpenRouter. When its model is one of those, the `web_search` tool is not offered at all, because the provider already has search. Its answer then arrives with the provider's search behind it, and nothing in RAVU sees the query.

Swap providers and the arrangement changes with it: a model from DeepSeek, Codex or a server of your own gets the tool.

## Turn it off

```sh
ravu plugin disable web-search
```

With the plugin off, it does not search. It can still read a page it has the address of, with the `web-pages` Skill.

The `places`, `weather` and `video` Skills reach their own services without this plugin: OpenStreetMap, Open-Meteo and `yt-dlp`. [Skills](/concepts/skills) lists them.
