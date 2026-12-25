# Troubleshooting

Start with the check:

```sh
ravu doctor
```

It prints one line per check, and each failing line ends with a `fix:` line that names a command. The sections below explain the ones you are likely to meet, and the errors that RAVU prints when something else is wrong.

## A command refuses while it runs

```
She is running as process 1234. Stop her before restoring.
```

`ravu restore`, `ravu import`, `ravu export`, `ravu setup` and `ravu service install` all refuse while the process holds the runtime directory. Stop the service, run the command, then start RAVU again:

```sh
systemctl --user stop ravu
```

It counts as running while the process ID in `runtime/ravu.pid` belongs to a live process. After a crash, the file can stay behind with an ID that no process holds, and then it does not count as running.

## The config check fails

```
config: Invalid RAVU config at /home/you/.config/ravu/config.toml:
```

The message after the colon names the key and the problem. The usual causes are a key RAVU does not know, a value of the wrong type, and a `model` without a `model_provider`. Compare the file with [Configuration](/reference/config).

A missing character has its own message:

```
config: The character 'koi' is not installed. Run `ravu character list`.
```

Install a character, or choose one of the installed ones:

```sh
ravu character list
ravu character use <name>
```

## The model check fails

```
model: <the error the provider returned>
```

The key is missing or wrong, or the provider is not the one the key belongs to. Connect the provider again:

```sh
ravu connect openai
```

A `model` or `model_provider` that the provider does not serve fails the same check. Choose the model again:

```sh
ravu model
```

Some errors name the cause directly:

- `No model is set. Run \`ravu setup\`.` — `config.toml` has no `model` and `model_provider`. Run `ravu setup` or `ravu model`.
- `config.toml has a model but no model_provider.` — Add `model_provider`, or choose the model again with `ravu model`.
- `Unknown model provider 'x'. Add a [model_providers.x] table to config.toml.` — Fix the name, or add the table.
- `The model provider 'x' has no chat model.` — That provider offers search, speech or images only. Choose a provider with a chat model.
- `The model provider 'x' has no base_url for wire_api 'y'.` — Add that format to `base_url`, or remove `wire_api`.

## The Codex sign-in check fails

```
codex sign-in: nothing at /home/you/.config/ravu/codex-auth.json or /home/you/.codex/auth.json
```

Sign in again:

```sh
ravu connect codex
```

## A plugin check fails

The line is named after the plugin, and its fix is `ravu setup <plugin>` unless the plugin gives a better one. Run that command to answer the question again:

```sh
ravu setup telegram
```

A plugin whose setup step keeps failing can be turned off while you fix it:

```sh
ravu plugin disable web-search
```

## RAVU starts and then stops

Its log has the error:

```sh
journalctl --user -u ravu -e
```

When a plugin fails to start, the error names it and the message ends with a hint:

```
Run "ravu plugin disable <name>" to start without it.
```

A character that names a plugin that is not installed fails the same way, with `The character at <path> has a section '<name>' for a plugin that is not installed.` Install the plugin, or edit the character.

## The shell does not work

With the `docker` backend, the error is:

```
her shell is set to docker, but none of docker, podman or nerdctl is installed
```

Install one of them, or set another backend:

```toml
[plugins.shell]
backend = "local"
```

With the `ssh` backend, the plugin needs `host` and `user`, and it fails at start when either is missing. See [Plugins](/reference/plugins#shell-ssh).

## The secrets file has the wrong mode

```
The secrets file /home/you/.config/ravu/secrets.env has mode 644, but it must be 600. Run "chmod 600 /home/you/.config/ravu/secrets.env".
```

Run the command it prints. RAVU refuses to read a secrets file that other users can read.

## Missing environment variable

```
Missing environment variable OPENAI_API_KEY
```

A `${NAME}` placeholder in `config.toml` has no value. Put the line `NAME=value` in `secrets.env` in the config directory, or set the variable in the environment of the service.

## The browser check fails

The check runs only when the shell backend is `local`.

- `no browser chosen` — Run `ravu setup` and choose a browser. This is a warning, not a failure.
- `agent-browser is not installed` — Install `agent-browser`, then run `ravu setup`.
- `the agent-browser skill is not installed` — Run `ravu setup` to install it.

## rg or uv is not found

```
rg: not found
fix: sudo apt install -y ripgrep
```

The fix line is written for your distribution when RAVU can tell which one you use. For `uv`, the fix is its installer:

```sh
curl -LsSf https://astral.sh/uv/install.sh | sh
```

## The service check fails

- `not installed yet` — Run `ravu setup` or `ravu service install`.
- `not running, see journalctl --user -u ravu` — Run `systemctl --user enable --now ravu`.
- `running, but linger is off` — Run `loginctl enable-linger <your user>`.

Without lingering, a systemd user service stops when your last session ends. See [Service and doctor](/running/service#keep-running-after-logout).

## RAVU answers on a fallback model

```
OUTAGE: FALLBACK: gpt-4.1-mini failed (429); answering on gpt-4.1 (60s left)
```

Its main model failed and RAVU moved down `fallback_models`. The number is the time before the main model is tried again. Check the key and the quota of the main model with `ravu doctor`.

## The last turn failed

```
OUTAGE: the last turn failed: <error>. 3 turns failed since the last success.
```

The error is the one that ended its turn. A missing key, an expired sign-in and a provider outage are the usual causes. `ravu journal --all` shows the steps before the failure.

## A Capability is unavailable

```
OUTAGE: telegram is unavailable: ...
```

The line repeats the text the Capability committed when it went down, and it disappears when the Capability is available again. `ravu journal` shows the same event in the Journal.

A server that cannot be reached when it starts does not stop RAVU: it starts without it and records it as unavailable. A server reached by URL is retried with back-off, up to every 30 seconds, until it answers; a server run as a command waits for the next restart.

## Telegram does not answer

Check the token and the owner in `ravugram/` in the config directory, and run the setup step again:

```sh
ravu setup telegram
```

One bot token can be polled by one program. Stop any other bot using the same token before you expect RAVU to receive messages.

## Restore or import refuses

- `'<value>' is not a backup date.` — Give the date as `YYYY-MM-DD`, as it appears under `backups/`.
- `There is no backup from <date> at <path>.` — Check the name of the directory, and that RAVU was running at 04:00 that day.
- `<path> already holds her Journal. Import into a fresh home, or move <path> away first.` — Move the old data directory away, or set `RAVU_HOME` to a new path.
- `Her Workspace <path> is not empty. Move it away first.` — Move the Workspace away, or set `workspace` in `config.toml`.
- `<file> is not a RAVU export: it has no data.tar.` — Give the file that `ravu export` wrote.

## A date or time is rejected

```
--since needs a date or time, not 'yesterday'
```

`--since` and `--until` take what `Date.parse` accepts, such as `2026-11-30` or `2026-11-30T09:00:00Z`. They take no words for a relative time.
