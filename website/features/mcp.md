# MCP servers

MCP is an open protocol for tools and data. A server speaks it, and RAVU connects to the server as a Capability. The server's tools become the agent's tools, its resources become things the agent can read, and its events can wake the agent.

Four servers come with RAVU, and they are plugins:

| Server | Plugin | What it does |
| --- | --- | --- |
| `telegram` | `telegram` | Telegram, so it can read and send messages there |
| `ravuchat` | `ravuchat` | Discord, Slack and Matrix |
| `feed` | `ravufeed` | RSS, Atom, RDF and JSON Feed items, with tools to subscribe to and manage feeds directly, and to browse, read and refresh them |
| `home` | `ravuhome` | Home Assistant entities, service calls and watched state changes |

You do not add these by hand. `ravu plugin list` shows them, and `ravu plugin disable telegram` turns one off.

Everything else you add yourself.

## Add a server

A remote server takes an address:

```sh
ravu mcp add weather --url https://example.com/mcp
```

A local server takes the command that starts it. Put the flags first and `--` before the command:

```sh
ravu mcp add notes --env NOTES_DIR=/home/you/notes -- npx -y @example/notes-mcp
```

Both forms write a table in `config.toml`:

```toml
[mcp_servers.weather]
url = "https://example.com/mcp"

[mcp_servers.weather.headers]
Authorization = "Bearer ${WEATHER_TOKEN}"

[mcp_servers.notes]
command = "npx"
args = [
  "-y",
  "@example/notes-mcp"
]

[mcp_servers.notes.env]
NOTES_DIR = "/home/you/notes"
```

A `${NAME}` in a header, an environment variable or any other value is filled in from your environment and from its secrets file.

The name must be a plain word, with no `__` in it. Its tool names carry it: a tool called `search` on the server `notes` reaches it as `notes__search`.

## Sign in to a remote server

Some remote servers use OAuth. RAVU prints a link, you open it, and you paste the address the browser landed on. Pressing Enter waits instead.

```sh
ravu mcp auth weather
```

The sign-in is kept in `plugins/mcp/connectors` below the data directory, and it is kept apart from the server that it belongs to. A server that needs a sign-in shows as down until one works, and it is told that it needs a login.

## See what is configured

```sh
ravu mcp list
```

Each line gives the name, where it comes from, and its state: `configured`, `signed in` or `disabled`. A server from a plugin says which plugin it comes from.

The agent reads the list when it starts. While it runs, `ravu mcp list` adds a line that says a restart applies your changes.

## Turn one server off, or remove it

Add `enabled = false` to its table to keep it configured and stop connecting to it:

```toml
[mcp_servers.weather]
enabled = false
url = "https://example.com/mcp"
```

```sh
ravu mcp remove weather
ravu mcp logout weather
```

`ravu mcp remove` deletes the table and any stored sign-in. A server that comes from a plugin cannot be removed this way: disable or remove the plugin instead.

## What a server provides

- Its tools. Each one is called with the arguments the server describes, and the result reaches it as text, an image or a file. A file is kept as an attachment.
- Its resources, which it reads with the `read_mcp_resource` tool.
- Its Skills, which join its Skill list and say which server they came from.
- Its events. A server can send events, and they are recorded in the Journal as they arrive. A `subscriptions` list in the server's table names which of its events to listen for.

Whether a server can push or must be polled is up to the server. `[plugins.mcp]` holds three time limits for this: `callTimeoutMs`, `pollFloorMs` and `resumeMaxAgeMs`.
