# Shell and guard

The agent has a Workspace and a shell. RAVU runs commands in the Workspace, reads and writes files there, and looks at images with the same interface. This page says where that shell runs, what it can do with it, and what the guard stops.

## Choose where the shell runs

The backend is one line in `config.toml`:

```toml
[plugins.shell]
backend = "docker"
```

The values are `local` (the default), `docker` and `ssh`. Each one is a plugin. `local` comes enabled, and the other two come disabled. `ravu setup shell` asks the question, writes the backend, and turns the plugins on and off for you.

| Backend | Where commands run | What it protects |
| --- | --- | --- |
| `local` | On the machine RAVU runs on, as your user | Nothing. RAVU runs with your files and your access. |
| `docker` | In a container of its own | The container gets only the workspace and a home of its own, and it loses most capabilities |
| `ssh` | On another machine you reach over SSH | The shell does not touch the machine RAVU runs on |

## The workspace

The Workspace is a directory for the agent. Commands start there, and `workdir` moves them inside it. On a new install RAVU uses `~/Documents/ravu`. The `workspace` key in `config.toml` moves it, and a Workspace below the data directory is used when `RAVU_HOME` is set. [Configuration](/reference/config) has the details.

## Local

RAVU runs `bash -c` with the command on this machine, as your user. The agent sees your files, your network, and your sessions.

::: warning Local shell trust
The plugin's setup says it plainly: a classifier cannot see what a shell script or a browser will do once it is allowed. Local mode trusts the agent with this machine.
:::

`[plugins.shell-local] env` adds environment variables to its commands.

## Docker

```sh
ravu setup shell
ravu setup shell-docker
```

RAVU runs in a container built from `ghcr.io/astral-sh/uv:debian`, on Docker, Podman or nerdctl, whichever is in `PATH`. The first command chooses the backend, and the second one forwards the environment variables you name into the container and builds the image. The container stays up while it works and stops after 300 seconds without a command.

- The workspace is mounted at `/workspace`, read and write.
- Its home in the container is `docker/home` below the data directory, mounted at `/root`.
- Its attachments are mounted read-only, at the same path as on the host.
- All capabilities are dropped, and only `DAC_OVERRIDE`, `CHOWN`, `FOWNER`, `SETGID` and `SETUID` are added back. `no-new-privileges` is set and the container gets 256 processes, or 4096 with a display.
- Only the variables in `[plugins.shell-docker] env` reach the container. The model's address, name and protocol reach it too, as `FWT_BASE_URL`, `FWT_MODEL` and `FWT_PROTOCOL`, with its key as `FWT_API_KEY` when it has one, so that `fwt` can run another agent there. A command it runs can read them.

The container can still reach this machine, private addresses and the internet. It keeps its files between commands.

`[plugins.shell-docker] display = true` adds a desktop and a browser to the container, and `cua` (on by default) gives it a way to use the desktop. `[plugins.shell-docker] cua = false` turns that off.

## SSH

```toml
[plugins.shell-ssh]
host = "build.example.com"
user = "ravu"
port = 22
identity_file = "~/.ssh/id_ed25519"
```

`host` and `user` are required. `port` defaults to 22. `identity_file` is optional, and a leading `~/` becomes your home directory. The optional `cua` key names a display on the remote machine.

RAVU copies the workspace to `~/.ravu/workspace` and the attachments to `~/.ravu/attachments` on that machine, with `tar` over SSH. Before each command it sends what changed here. After 300 seconds without a command, and when RAVU stops, it brings back what changed there. SSH runs with `BatchMode=yes`, so a key has to work without a prompt, and it accepts a host key it has not seen before.

## Tools and capabilities

| Tool | What it does |
| --- | --- |
| `exec_command` | Runs a command. It returns the output and the exit code, or a session id if the command is still running. |
| `write_stdin` | Writes to a running session and returns the new output. Empty input only reads. |
| `view_image` | Reads a file from the Workspace, the attachments or the temporary directory. On the `ssh` backend it reads the remote Workspace and the remote attachments. An image reaches it as an image. |

`exec_command` takes `cmd`, `workdir`, `stdin`, `tty`, `yield_time_ms` and `max_output_tokens`. Long output keeps its start and its end.

A session that ends is recorded in the Journal with the last part of its output. `[plugins.shell] secrets` lists strings for that record, and RAVU writes them as `[redacted]` there. The list changes nothing in what it sees.

## The guard

The `guard` plugin is on by default. Before a command it asks the decision model one question: allow, or refuse and say why.

The question carries your last ten messages, its last ten shell calls without their output, and the call itself, with its working directory and any text it sends to a session. The model is told to refuse a call that:

- sends private data off this machine,
- probes for credentials,
- weakens security in a lasting way,
- destroys what is hard to recover,

unless you asked for that exact action in plain words. Its own messages cannot authorize a call. Only yours can.

Some calls skip the question. A command whose first word is a plain reader, such as `cat`, `grep`, `head`, `ls`, `pwd`, `stat`, `tail` or `wc`, and which uses no shell syntax, runs at once. Everything else waits for an answer. The answer must come within 90 seconds. A question that goes unanswered, or a decision model that fails, means the call does not run. It is told that the call was not judged, that it may be safe, and that it may retry once or ask you.

A refusal reaches it as the tool's result, with the reason. It tells the agent to find a safer way and not to work around it. Your answer to that question is what the next call is judged against.

The guard judges `exec_command` and `write_stdin`. It does not judge anything else: not an MCP server's tools, not `view_image`, and not what a command does after it has started.

```sh
ravu plugin disable guard
```

## Commands that never run

Some commands are refused before the guard is asked, and with the guard off as well. The list covers `rm` of a home or system directory, a write to a raw disk device, `mkfs`, a fork bomb, killing every process, and a shutdown or reboot. The refusal names the reason and tells the agent not to rephrase it.

This list applies when the shell runs on a real machine, which is the `local` and `ssh` backends. In the container the list does not apply, because the container is the limit.
