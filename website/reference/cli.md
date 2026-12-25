# CLI

`ravu` takes one command and its flags. `ravu --help` lists the commands, and `ravu <command> --help` lists the arguments and flags of one command. Every command accepts `-h, --help` and `-v, --version`.

A command that fails writes the error to standard error and exits with code 1. A cancelled prompt exits with code 130. A usage mistake, such as an unknown flag or a missing argument, exits with code 2.

Many commands refuse to run while RAVU is running, and name the process that holds it. Stop the service before running them.

## ravu serve

```sh
ravu serve
```

Starts RAVU in the foreground and runs until you stop the process with `Ctrl-C` or `SIGTERM`. It writes a process ID to `runtime/ravu.pid` in the data directory, opens the Journal, starts every enabled plugin, and schedules the daily backup.

A plugin that fails to start stops RAVU. The error names the plugin, and `ravu plugin disable <name>` starts RAVU without it.

## ravu restore

```sh
ravu restore <date>
```

Puts the backup from `<date>` back, where `<date>` is a directory name under `backups/` in the data directory, in the form `YYYY-MM-DD`. The files it replaces move to `replaced/` inside that backup directory. Refuses while RAVU is running.

## ravu doctor

```sh
ravu doctor
```

Checks, in order:

- That `config.toml` loads and the character it names is installed.
- The Codex sign-in, when the model or a fallback model uses Codex.
- That the model and each fallback model answer.
- The `check` of every enabled plugin with a setup step.
- The browser that `agent-browser` drives, when the shell backend is `local`.
- That `git`, `rg`, and `uv` are on `PATH`.
- That the systemd user service is installed, active, and allowed to run after logout.

Exits with code 1 when any check fails, and 0 when none fails.

## ravu status

```sh
ravu status
```

Writes one line with two parts: `running` or `not running`, and what it is doing now, such as `idle`, `thinking for 12s`, or `running exec_command(...) for 3s`.

Below that line it writes one `OUTAGE:` line for each problem it finds:

- RAVU is not running.
- The last turn failed, with the error and how many turns failed since the last success.
- RAVU answers on a fallback model, with the time left before the main model is tried again.
- A Capability is unavailable.

Each `OUTAGE:` line ends with the command that shows the log. Enabled plugins that report a status add their own lines below.

## ravu journal

```sh
ravu journal [flags]
```

Prints the Journal, oldest entry first. Each line has the time in the time zone, the Scene, who it came from, and the text.

- `--all`: include `step` entries (hidden by default).
- `--follow`: keep printing new entries until stopped.
- `--since <time>`: start at a date or time.
- `--until <time>`: stop at a date or time.
- `--scene <scene>`: only entries from one Scene.
- `--person <person>`: only entries that involve one person.

`<time>` is anything `Date.parse` accepts, such as `2026-11-30` or `2026-11-30T09:00:00Z`. `--scene` and `--person` match `event` entries only.

When the Journal does not exist yet, the command writes `She is not running.`

## ravu connect

```sh
ravu connect [provider]
```

Adds or changes the credentials of a model provider, and writes a key to `secrets.env` in the config directory. Without `<provider>`, it asks which provider to connect. For a custom server, it asks for the base URL and request format, and writes a `[model_providers.<name>]` table to `config.toml`.

## ravu model

```sh
ravu model [model] [flags]
```

Chooses the main model, decision model, or fallback model, and writes the answer to `config.toml`. `<model>` is `provider/model`, such as `openai/gpt-4.1-mini`. Without it, the command lists only the models reachable with configured keys.

- `--decision`: choose the model for decisions and the guard.
- `--fallback`: choose the first fallback model (writes `fallback_models[0]` and keeps the rest).

Passing both `--decision` and `--fallback` is an error.

## ravu setup

```sh
ravu setup [plugin] [flags]
```

With no `<plugin>`, checks required tools (`git`, `rg`, `uv`) and runs the full setup: provider and model, character and time zone, enabled plugins, plugin setup steps, `ravu doctor`, and systemd user service installation.

With `<plugin>`, runs that one plugin's setup step and nothing else.

- `--no-service`: skip installing the systemd user service; run RAVU with `ravu serve` instead.
- `--force`: run a setup step even when it already passes its check.
- `--provider <provider...>`: provider for the step, such as `deepseek` or `edge`. Repeatable.
- `--base-url <url>`: base URL for a provider that takes one.
- `--model <model>`: model for a provider that takes one.
- `--character <name>`: installed character to use.
- `--time-zone <zone>`: IANA time zone, such as `Asia/Tokyo`.
- `--plugins <name...>`: plugins to enable. Repeatable.

Refuses while RAVU is running.

## ravu service

```sh
ravu service install
ravu service uninstall
```

`ravu service install` writes a systemd user unit to `$XDG_CONFIG_HOME/systemd/user/ravu.service`, reloads systemd, and runs `systemctl --user enable --now ravu`. It prints the log command and a `loginctl enable-linger` line when linger is off. Refuses while RAVU is running.

`ravu service uninstall` stops and disables the unit, removes the file, and runs `daemon-reload`.

## ravu plugin

```sh
ravu plugin add <name>
ravu plugin remove <name>
ravu plugin list
ravu plugin enable <name>
ravu plugin disable <name>
ravu plugin run <name> [...args]
```

- `add`: installs a package (name, name@version, or `file:` path) into `plugins/` in the data directory and bundles its plugin module if it has a `ravu` manifest.
- `remove`: uninstalls the package and deletes its bundle.
- `list`: writes one tab-separated line per plugin (`name`, `built-in` or `package`, `enabled` or `disabled`).
- `enable` / `disable`: updates `[plugins]` in `config.toml`.
- `run`: runs a plugin's own command (`ravu plugin <name> [...args]` is equivalent).

## ravu skills

```sh
ravu skills add <source>
ravu skills list
ravu skills remove <name>
```

Manages Skills in `.agents/skills/` in the config directory. `add` installs from a repository, URL, or directory. `list` prints each Skill's name and description. `remove` deletes a Skill by name.

## ravu character

```sh
ravu character add <source>
ravu character list
ravu character remove <name>
ravu character use <name>
```

`add` installs a character from a repository, URL, directory, or built-in preset (`preset:<code>`):

- `-l, --list`: list characters in the source without installing.
- `-s, --skill <skills...>`: install only these characters from the source. Repeatable.
- `--use`: switch to the character once installed (when installing one).
- `--name <name>`: character name (required for a built-in preset).
- `--id <id>`: folder ID in Latin letters (derived from the name by default).

`list` prints installed characters and built-in presets, marking the active one `(in use)`. `use` sets `character` in `config.toml`. `remove` deletes a character by name.

## ravu export

```sh
ravu export <file> [flags]
```

Writes one mode-600 gzipped tar archive at `<file>` containing the config directory, data directory, and workspace (excluding daily backups, browser profile, model catalog cache, plugin bundles, and runtime directory). Refuses while RAVU is running.

- `--no-secrets`: omit `secrets.env`, `codex-auth.json`, and MCP connector sign-ins.

## ravu import

```sh
ravu import <file>
```

Unpacks an archive created by `ravu export` into the config directory, data directory, and the Workspace path named in the archived `config.toml`. Refuses if `ravu.db` already exists, if the Workspace is not empty, or while RAVU is running.

## ravu mcp

```sh
ravu mcp add <name> [...command]
ravu mcp auth [name]
ravu mcp list
ravu mcp logout <name>
ravu mcp remove <name>
ravu mcp telegram
ravu mcp feed [--read-only]
ravu mcp ravuchat
ravu mcp home
```

`add` writes an MCP server to `[mcp_servers]` in `config.toml`. Pass a command for a local server, or `--url` for a remote one:

- `--url <url>`: address of a remote server.
- `--env <env...>`: environment variable for a local server (`KEY=VALUE`). Repeatable.
- `--header <header...>`: HTTP header for a remote server (`KEY=VALUE`). Repeatable.

`auth` runs the sign-in flow of a remote server and stores credentials in `plugins/mcp/connectors`. `logout` removes one stored sign-in. `remove` deletes a server you added. `list` prints each server's name, source, and status.

`telegram`, `feed`, `ravuchat`, and `home` run the four built-in MCP servers in the foreground (plugins start them automatically).
