# Configuration

RAVU reads one file, `config.toml`, from the config directory. Every key is optional. An unknown key or wrong type stops RAVU with an error naming the file and key.

Model settings are resolved on load, so a broken `model_providers` entry fails at startup rather than on the first turn.

## Where files live

- **Config directory**: `RAVU_CONFIG_HOME`, else `RAVU_HOME`, else `$XDG_CONFIG_HOME/ravu` (`~/.config/ravu`).
- **Data directory**: `RAVU_HOME`, else `$XDG_DATA_HOME/ravu` (`~/.local/share/ravu`).
- **Workspace**: the `workspace` key in `config.toml`, else `$RAVU_HOME/workspace` when `RAVU_HOME` is set, else `~/Documents/ravu`. Holds the shell's files, `MEMORY.md`, `wiki/`, and agent-written `skills/`.

Setting `RAVU_HOME` points both config and data to the same path.

Inside the config directory:

- `config.toml`: main configuration file.
- `secrets.env`: variables for `${VAR}` placeholders (must be mode `600`, or RAVU refuses to start).
- `codex-auth.json`: Codex sign-in tokens.
- `agent-browser.json`: browser settings for `agent-browser`.
- `.agents/skills/` and `skills-lock.json`: Skills installed with `ravu skills add`.
- `characters/.agents/skills/`: installed characters.
- `ravuchat/`, `ravugram/`, `ravuhome/`: per-server `config.toml` and `secrets.env`.

Inside the data directory:

- `ravu.db` and `memory.db`: the Journal and default Memory index.
- `attachments/`: received and generated files and media.
- `backups/<date>/`: daily backups.
- `plugins/`: installed plugin packages, bundles (`dist/`), and MCP connector sign-ins (`mcp/connectors/`).
- `runtime/`: `ravu.pid` while running, and extracted built-in Skills.
- `ravugram/`, `ravuchat/`, `ravufeed/`, `ravuhome/`: per-server databases and state.
- `browser/`: profile used by `agent-browser`.
- `models.dev.json`: cached model catalog.

## character

The name of an installed character (`ravu character use` writes it). Without it, RAVU stops with `No character is chosen.`

## model, model_provider, wire_api, reasoning_effort, context_window

These keys configure the main model:

- `model`: model ID at the provider, such as `gpt-4.1-mini`.
- `model_provider`: a built-in provider or a key in `model_providers`. Required when `model` is set.
- `wire_api`: `chat` (OpenAI Chat Completions), `messages` (Anthropic Messages), or `responses` (OpenAI Responses). Defaults to the provider's choice.
- `reasoning_effort`: passed through to the provider unchanged.
- `context_window`: positive integer in tokens, used to decide when to compact context.

```toml
model = "deepseek-flash"
model_provider = "deepseek"
reasoning_effort = "low"
```

## decision

The model that answers quick yes-or-no and choice questions (guard, Glance, burst appraisal). Defaults to the main model.

- `model` (required) and `model_provider` (required)
- `reasoning_effort` and `wire_api` (optional)
- `type`: `chat` (default), `decisions`, or `systemone`. `chat` asks a chat model for JSON; `decisions` and `systemone` call a dedicated decisions API. Codex always uses `chat`.

```toml
[decision]
model = "gpt-4.1-mini"
model_provider = "openai"
```

## fallback_models

An array of models tried in order when the main model fails. Each entry takes the same keys as `decision`, without `type`. `ravu model --fallback` writes the first entry.

```toml
[[fallback_models]]
model = "gpt-4.1-mini"
model_provider = "openai"
```

## model_providers

Custom model providers, referenced by name from `model_provider` or `decision.model_provider`:

- `base_url` (required): one URL string, or a table keyed by wire API (`chat`, `messages`, `responses`).
- `wire_api`: `chat`, `messages`, or `responses` (defaults to the first format in `base_url`).
- `env_key`: environment variable holding the API key (default `RAVU_MODEL_API_KEY`, read from `secrets.env` first, then the environment).
- `http_headers`: optional table of extra HTTP headers.

```toml
model = "my-model"
model_provider = "local"

[model_providers.local]
base_url = "http://localhost:8080/v1"
wire_api = "chat"
env_key = "LOCAL_API_KEY"
```

```toml
[model_providers.gateway]
base_url = { chat = "https://gateway.example/v1/", messages = "https://gateway.example/anthropic/v1/" }
```

## plugins

One entry per plugin: `true` enables it, `false` disables it, and a table enables it with options. Omitted plugins keep their manifest default. A table with `enabled = false` disables the plugin while keeping its options (`ravu plugin enable` / `disable` preserve options). See [Plugins](/reference/plugins) for per-plugin options.

```toml
[plugins]
tts = false

[plugins.web-search]
backends = [ "tavily" ]
```

## skills

`skills.disabled` lists Skill names that the agent must not use, whether installed by a plugin, `ravu skills add`, or its own Workspace.

```toml
[skills]
disabled = [ "documents" ]
```

## mcp_servers

MCP servers added by you (`ravu mcp add` writes these tables). Each table is either local (`command`) or remote (`url`):

- Local: `command` (required), `args` (default `[]`), `cwd`, `env` (default `{}`).
- Remote: `url` (required), `headers` (default `{}`).
- Shared: `enabled` (default `true`), `subscriptions` (array of tables with `name`, optional `delivery` of `poll` or `push`, and optional `arguments`).

```toml
[mcp_servers.my-server]
command = "bun"
args = [
  "run",
  "server.ts",
]
env = { TOKEN = "${MY_SERVER_TOKEN}" }
```

## time_zone

IANA time zone name such as `Asia/Tokyo` (default `UTC`). Controls Wakes, daily backups, and timestamps in the Journal. `ravu setup` fills it from your system time zone.

## workspace

Directory where the shell runs and where the agent keeps its own files. Relative paths resolve against the working directory when RAVU starts.

## Placeholders

Any string value in `config.toml` can contain `${NAME}`, resolved in this order:

1. `RAVU_CONFIG_HOME`, `RAVU_HOME`, and `workspace`.
2. Variables in `secrets.env`.
3. Process environment variables.

An undefined name stops RAVU with `Missing environment variable NAME`. Values resolved from `secrets.env` are stripped from the environment passed to shell commands.
