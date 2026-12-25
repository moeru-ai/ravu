# RAVU

RAVU is a self-hosted, persistent AI companion agent: a long-term companion that also gets real work done. The agent talks with you on Telegram, Discord, Slack, or Matrix. RAVU keeps a memory of what you shared, uses a shell of its own, and writes its own Skills. It also writes first when it has a reason to.

The agent has moods, opinions of the people it talks to, needs that build up over time, and a night when it sleeps. These states come from a small simulation; the model decides what the agent says and does. It may also stay silent.

> [!WARNING]
> RAVU is a preview release with no compatibility guarantees. Its configuration, data and journal format, CLI, and plugin interfaces may change between versions without a migration.

## Requirements

- Linux, x64 or arm64. On Windows, use WSL2 with systemd turned on, so that setup can install the service. macOS should work from source but is not tested.
- `git`, `ripgrep` and `uv`. Setup installs no service while any of them is missing.
- An API key for a model provider, or a ChatGPT account for Codex.
- A Telegram bot token from [@BotFather](https://t.me/BotFather), or keys for Discord, Slack or Matrix.
- Optional: `ffmpeg` for voice messages, Docker if the shell should run in a container, and Node.js (`npm`) for the browser.

## Install

```sh
curl -fsSL https://github.com/moeru-ai/ravu/releases/latest/download/install.sh | sh
```

The script downloads the binary for your machine, checks its SHA-256 sum, and puts it at `~/.local/bin/ravu`. On a fresh interactive install, it starts `ravu setup` automatically (set `RAVU_NO_SETUP=1` to skip). Run it again to update. Set `RAVU_VERSION` to install a given version, or `RAVU_INSTALL_DIR` to put the binary somewhere else.

To build it from source instead, with [Bun](https://bun.sh) 1.4 or later:

```sh
git clone https://github.com/moeru-ai/ravu.git
cd ravu
bun install
bun run build:binary
```

This builds one executable at `dist/ravu`. Put it on your `PATH`.

## Initial setup

```sh
ravu setup
```

Setup asks for a model provider, your character and its name, your time zone, and where the agent talks, then checks that it can start. On Linux it installs a systemd user service. [Getting started](https://ravu.moeru.ai/getting-started) walks through it, up to the first message.

## Development

```sh
bun install
bun run lint
bun run typecheck
bun run test
```

`packages/` holds libraries, `plugins/` holds RAVU plugins, `services/` holds programs, and `website/` holds the documentation site.

## License

[AGPL-3.0-or-later](LICENSE).
