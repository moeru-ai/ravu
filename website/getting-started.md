# Getting started

Install RAVU, run initial setup, and verify the setup with a first message. For what RAVU is and how the agent behaves, read the [Introduction](/introduction).

::: warning Preview release
RAVU is a preview release with no compatibility guarantees. Its configuration, data and journal format, CLI, and plugin interfaces may change between versions without a migration.
:::

## What you need

- A Linux machine on x64 or arm64. On Windows, use WSL2 with systemd turned on, so that setup can install the service.
- A key from a model provider, or a ChatGPT account for the Codex sign-in.
- An account on a chat platform where the agent can reach you: a Telegram bot token, or keys for Discord, Slack, or Matrix.
- `git`, `ripgrep`, and `uv`. `ravu doctor` checks for all three, and setup stops if any is missing.
- Optional: `ffmpeg` for voice messages, Docker if you want the shell in a container, and Node.js (`npm`) for the browser.

The [Model providers](/reference/providers) page lists the providers RAVU reaches.

## Install RAVU

```sh
curl -fsSL https://github.com/moeru-ai/ravu/releases/latest/download/install.sh | sh
```

The script downloads the build for your machine, compares it with its SHA-256 sum, and writes the binary to `~/.local/bin/ravu`. If that directory is not on your `PATH`, the script prints the line to add to your shell profile. On a fresh interactive install, it starts `ravu setup` automatically (set `RAVU_NO_SETUP=1` to skip). Run the same command again to update.

The script installs on Linux only. Set `RAVU_VERSION` to install one version, or `RAVU_INSTALL_DIR` to put the binary somewhere else.

To build RAVU from source instead, with [Bun](https://bun.sh) 1.4 or later:

```sh
git clone https://github.com/moeru-ai/ravu.git
cd ravu
bun install
bun run build:binary
```

The build writes one executable at `dist/ravu`. Put it on your `PATH`.

## Initial setup

```sh
ravu setup
```

Setup asks these questions in order:

1. The model provider, its key, and the model. Setup calls the provider with the key to check it. If you signed in to the Codex CLI, setup can use that sign-in, and it asks for no key.
2. Your character, and its name. Choose the built-in one and give it any name. If the name has no Latin letters, setup also asks for a short ID, such as `yuki`, which names its files.
3. Your time zone. Setup fills in the one that the machine reports.
4. Where the agent talks: Telegram, or Discord, Slack, or Matrix. A first setup asks only this question. A later setup asks for the whole plugin list.
5. The answers that each chosen plugin needs. For Telegram this is the bot token and a message from you to the bot. It also asks where the shell runs: on this machine, in a Docker container, or over SSH.

Setup then runs the same checks as `ravu doctor`: the config and the character load, the model answers, each enabled plugin passes its own check, and `ripgrep` and `uv` are on the `PATH`.

On Linux, setup writes a systemd user service and starts it, so RAVU runs with your session. If the checks fail, setup installs no service and names the fix. On a system without systemd, add `--no-service` to skip the service and run RAVU in the foreground with `ravu serve`.

To change one answer later, run `ravu setup <plugin>`, `ravu connect`, or `ravu model`.

## First message

On Telegram, setup asks you to send your bot a message so that it learns who you are. Telegram keeps an undelivered update for about a day, so the agent answers that message when it starts. If a day passed before it started, write to the agent again.

On Discord, Slack, or Matrix, send the agent a direct message.

The answer arrives in the chat app. To follow what the agent is doing, run:

```sh
ravu status
ravu journal --follow
```

`ravu status` shows whether RAVU runs, what the agent is doing, and any outage. `ravu journal --follow` prints new entries as they arrive, including the message received and the reply sent.
