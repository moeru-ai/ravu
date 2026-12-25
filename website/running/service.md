# Service and doctor

On Linux, RAVU runs as a systemd user service. The service starts RAVU with your session, restarts RAVU when it exits with an error, and keeps the log in the journal of the system.

`ravu setup` installs the service at the end, after its checks pass. This page covers the service on its own, the log, `ravu status`, `ravu journal` and `ravu doctor`.

## Install the service

```sh
ravu service install
```

The command writes `ravu.service` to `$XDG_CONFIG_HOME/systemd/user/`, usually `~/.config/systemd/user/`, then runs `systemctl --user daemon-reload` and `systemctl --user enable --now ravu`. It prints the path of the unit and the command that shows the log.

It refuses while it is already running. Stop the running copy first.

The unit is one file, and you can read it:

```ini
[Unit]
Description=RAVU

[Service]
Type=simple
ExecStart="/home/you/.local/bin/ravu" "serve"
Environment="PATH=/home/you/.local/bin:/usr/local/bin:/usr/bin:/bin"
Environment="RAVU_HOME=/home/you/.ravu"
Restart=on-failure

[Install]
WantedBy=default.target
```

`ExecStart` holds the path of the binary that installed the unit. `RAVU_HOME` appears only when the variable was set when you ran the command, so that the service reads the same home.

## Keep running after logout

A systemd user service stops when your last session ends, unless lingering is on for your user. `ravu service install` checks this and prints the command when it is off:

```sh
loginctl enable-linger "$USER"
```

On some systems this needs `sudo`. `ravu doctor` reports `running, but linger is off` and prints the same command.

::: info Systemd linger
Without lingering, the systemd user service stops when your last session ends. Enable linger to keep RAVU running after logout.
:::

## Stop, start and restart

```sh
systemctl --user stop ravu
systemctl --user start ravu
systemctl --user restart ravu
```

Stop RAVU before you run `ravu restore`, `ravu import`, `ravu export` or `ravu setup`. Each of those commands refuses while it runs, and names the process.

## Read the log

```sh
journalctl --user -u ravu -e
```

Add `-f` to follow the log as it grows. The log holds what RAVU writes to standard output and standard error: the fallback model switches, the backup failures, and any error that stopped a plugin from starting.

The Journal is a different record. It holds everything that happened to it, and you read it with `ravu journal`.

## See what the agent is doing

```sh
ravu status
```

The first line gives it state and its current activity:

```
running · thinking for 4s
```

A second kind of line starts with `OUTAGE:`, and says why something is wrong: it is not running, the last turn failed, it is answering on a fallback model, or a Capability is unavailable. Each of those lines ends with the log command.

Enabled plugins that keep a status add their own lines below. The `wakes` plugin writes the next Wakes and how many Crons it has. `memory-baseline-dreaming` writes the date of the last Dream and how many files it changed.

## Read the Journal

```sh
ravu journal
```

Each line holds the local time, the Scene, who it came from, and the text. `step` entries stay hidden; add `--all` to see them. `--since` and `--until` take a date or a time, `--scene` narrows to one Scene, and `--person` narrows to the entries that involve one Person. `--follow` keeps printing new entries.

```sh
ravu journal --since 2026-11-30 --person telegram:12345
```

## Check the machine

```sh
ravu doctor
```

The command checks the config, the character, the model and each fallback model, the setup step of every enabled plugin, the browser, `rg`, `uv` and the service. It exits with code 1 when a check fails, so you can use it in a script.

Each failing line carries a `fix:` line with the command that usually solves it. [Troubleshooting](/running/troubleshooting) explains each one.

## Remove the service

```sh
ravu service uninstall
```

The command stops the unit, disables it, deletes the file and reloads systemd. It writes `no service at <path>` when there is no unit to remove.
