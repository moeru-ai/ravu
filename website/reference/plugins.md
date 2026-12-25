# Plugins

A plugin adds context, tools, hooks, or entry kinds. `ravu plugin list` prints every installed plugin, whether it is built in or a package, and whether it is enabled.

Built-in plugins keep their default unless listed under `[plugins]` in `config.toml`. Setting a plugin to a table enables it with those options; adding `enabled = false` disables it while keeping the options. `ravu plugin enable <name>` and `ravu plugin disable <name>` update `[plugins]` without dropping options.

Use the short names below in `config.toml` and on the command line (package names differ, such as `@ravu/plugin-tts` for `tts`).

## Built-in plugins

| Plugin | Default | What it does |
| --- | --- | --- |
| `bond` | on | Personal bonds toward a Person and the Bond lock. |
| `feelings` | on | Burst appraisal, Mood, and Opinion of each Person. |
| `glance` | on | Decides whether to wake and look at a settled burst of group messages. |
| `guard` | on | Checks shell commands with a model before they run. |
| `image` | off | The `draw` tool for image generation. |
| `memory` | on | Notebook, Recall, and `search_memory` over a Memory provider. |
| `memory-baseline` | on | Default Memory provider: keyword search with optional vector search. |
| `memory-baseline-dreaming` | off | Deep-sleep pass that reviews and tidies notes. |
| `memory-baseline-wiki` | off | Linked wiki pages searched alongside `memory-baseline`. |
| `memory-hindsight` | off | Memory provider backed by [Hindsight](https://github.com/vectorize-io/hindsight). |
| `memory-honcho` | off | Memory provider backed by [Honcho](https://github.com/plastic-labs/honcho). |
| `needs` | on | Connection and Autonomy Needs, and pressure wakes. |
| `ravuchat` | off | Discord, Slack, and Matrix MCP server. |
| `ravufeed` | on | RSS, Atom, RDF, and JSON Feed MCP server. |
| `ravuhome` | off | Home Assistant MCP server. |
| `shell` | on | `exec_command`, `write_stdin`, and `view_image` over one shell backend. |
| `shell-docker` | off | Hardened Docker container shell backend. |
| `shell-local` | on | Host machine shell backend. |
| `shell-ssh` | off | Remote SSH shell backend. |
| `skill-creator` | on | The `skill-creator` Skill, automatic git commits of Skills, and post-turn review. |
| `skills-baseline` | on | Six everyday Skills: `delegate`, `documents`, `places`, `video`, `weather`, `web-pages`. |
| `sleep` | on | Rest Need, sleep schedule, and turn deferral while asleep. |
| `stt` | on | Speech-to-text for incoming audio. |
| `telegram` | on | Telegram MCP server. |
| `tts` | on | The `speak` tool for voice messages. |
| `wakes` | on | Self-scheduled Wakes and Crons. |
| `web-search` | on | The `web_search` tool when the main model has no server-side search. |

`telegram`, `ravuchat`, `ravufeed`, and `ravuhome` supply MCP servers; `skills-baseline` supplies Skills. All appear in `ravu plugin list` and toggle the same way.

### Plugins with a setup step

Run `ravu setup <plugin>` to configure any of these individually: `image`, `memory-baseline`, `ravuchat`, `ravuhome`, `shell`, `shell-docker`, `shell-ssh`, `stt`, `telegram`, `tts`, `web-search`.

## Options

Each plugin's options live under `[plugins.<name>]` in `config.toml`. All keys are optional unless noted.

`guard`, `memory`, `memory-baseline-wiki`, `skill-creator`, and `skills-baseline` take no options.

### bond

- `lock.enabled` (boolean, default `true`): when `true`, the agent can only take a Bond with an owner; when `false`, with anyone whose Opinion is warm enough. One Bond per Person.
- `partnerText` (string): extra line shown alongside its Bonds.

```toml
[plugins.bond]
partnerText = "Ask me before you take a Bond."
```

### feelings

- `opinionHalfLifeDays` (positive number, default `30`): days for a Feeling's contribution to long-standing Opinion to decay by half.

### glance

- `quietGapMs` (nonnegative number, default `5000`): milliseconds a group chat must stay quiet before its previews are judged as one burst.

### image

- `provider` (string, default `openai`): built-in image generation supports `openai`; custom providers also need `baseURL`.
- `apiKey` (string): defaults to the provider's environment variable.
- `baseURL` (string): defaults to the provider's URL.
- `model` (string, default `gpt-image-1`).

### memory-baseline

Without an `embedding` table, searches by keyword only. `ravu setup memory-baseline` writes this table.

- `embedding.apiKey` (string, required in table)
- `embedding.baseURL` (string, required in table)
- `embedding.model` (string, required in table)
- `embedding.headers` (table of strings, optional)

```toml
[plugins.memory-baseline.embedding]
apiKey = "${OPENAI_API_KEY}"
baseURL = "https://api.openai.com/v1/"
model = "text-embedding-3-small"
```

### memory-baseline-dreaming

- `deepAfter` (positive number, default `10800000`, 3 hours): milliseconds after falling asleep before Dreaming starts (skipped if woken earlier).

### memory-hindsight

- `apiKey` (string, optional)
- `bank` (string, default `ravu`)
- `baseUrl` (string, default `http://localhost:8888`)

### memory-honcho

- `apiKey` (string, optional)
- `baseUrl` (string, required)
- `workspace` (string, default `ravu`)

### needs

- `limits.minGapMs` (nonnegative number, default `1800000`, 30 minutes): shortest gap between unprompted pressure wakes.
- `limits.quietHours.from` / `limits.quietHours.to` (integers `0`–`23`, optional): local hours with no pressure wakes.
- `pressure.calmMeanMs` (positive number, default `10800000`, 3 hours): mean interval when Needs are calm.
- `pressure.urgentMeanMs` (positive number, default `3600000`, 1 hour): mean interval when Needs are urgent.
- `pressure.feelingScale` (positive number, default `12`): how strongly live Feelings shorten the wait.

### shell

- `backend` (`local`, `docker`, or `ssh`, default `local`): `docker` requires `shell-docker` enabled; `ssh` requires `shell-ssh` enabled.
- `secrets` (array of strings): populated automatically by RAVU from `secrets.env` so shell commands never inherit secret values.

### shell-docker

- `display` (boolean, default `false`): attaches a virtual display and the `cua-driver` MCP server for desktop use.
- `cua` (boolean, default `true`): disables `cua-driver` while keeping `display`.
- `env` (table of strings, default `{}`): extra environment variables passed to every command.

### shell-local

- `env` (table of strings, default `{}`): extra environment variables. RAVU merges non-secret process variables, `ATTACHMENTS`, and `AGENT_BROWSER_CONFIG` when `agent-browser.json` exists. Commands run through `bash -c`.

### shell-ssh

- `host` (string, required) and `user` (string, required)
- `port` (integer `1`–`65535`, default `22`)
- `identity_file` (string, optional)
- `cua` (string, optional): remote `cua-driver` MCP server command/address for desktop use.

```toml
[plugins.shell]
backend = "ssh"

[plugins.shell-ssh]
host = "example.internal"
user = "ravu"
identity_file = "~/.ssh/id_ed25519"
```

### sleep

- `repeatWakeCount` (positive integer, default `3`): consecutive messages from a non-owner that wake the agent from sleep.
- `rest.plateau` (positive number, default `1`): maximum Rest Need; the agent can sleep once within 1% of `plateau`.
- `rest.rate` (positive number, default `57600000`, 16 hours): milliseconds awake to raise Rest Need by 1.
- `rest.relief` (positive number, default `28800000`, 8 hours): milliseconds asleep to lower Rest Need by 1.

### stt

Supports `openai` and `deepseek`:

- `provider` (string, default `openai`)
- `language` (string, optional): transcription language hint.
- `apiKey` (string): defaults to the provider's environment variable.
- `baseURL` (string): defaults to the provider's URL.
- `model` (string, default `whisper-1`).

### tts

Supports `edge` (Microsoft Edge speech, no key needed), `openai`, and `deepseek`:

- `provider` (string, default `edge`)
- `voice` (string, default `en-US-AvaMultilingualNeural` on `edge`, otherwise `alloy`)
- `apiKey` (string): defaults to the provider's environment variable.
- `baseURL` (string): defaults to the provider's URL.
- `model` (string, default `gpt-4o-mini-tts`).

### wakes

- `missed` (`once` or `skip`, default `once`): whether a Wake that came due while RAVU was stopped fires on startup or is skipped.

### web-search

Tries backends in order and stops at the first answer. Not added when the main model already has server-side search.

- `backends` (array of `tavily` or `deepseek`, default `["tavily"]`)
- `apiKeys` (table of strings, default `{}`): overrides provider environment variables.

```toml
[plugins.web-search]
backends = [
  "deepseek",
  "tavily",
]
apiKeys = { deepseek = "${DEEPSEEK_API_KEY}" }
```

## Installing a plugin

`ravu plugin add <package>` installs a package carrying a `ravu` manifest into `plugins/` in the data directory and bundles it. `ravu plugin remove <package>` removes it. Built-in plugins cannot be removed, only disabled.
