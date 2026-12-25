# Backups and moving

RAVU makes one backup a day while it runs. It never sends a backup anywhere: copying it off the machine is your job.

This page covers the daily backup, how to put one back, and how to move it to another machine with `ravu export` and `ravu import`.

## What a backup holds

A backup is a directory at `backups/<date>/` in the data directory, where `<date>` is a local date in the time zone, such as `2026-11-30`. It holds:

- `ravu.db`: a consistent copy of the Journal.
- `attachments/`: every file and piece of media, hard-linked rather than copied.
- `plugins/mcp/connectors/`: sign-ins for remote MCP servers.
- `ravugram/ravugram.db`: a consistent copy of the Telegram database.
- `ravuchat/state.db`: a consistent copy of the Discord, Slack and Matrix state.
- `workspace/MEMORY.md`: notes.
- `workspace/skills/`: Skills.
- `workspace/wiki/`: wiki pages, when the wiki plugin is on.

A backup holds no other file of the workspace, and no keys: `secrets.env` and `codex-auth.json` live in the config directory and are not copied.

## When it runs

`ravu serve` takes the backup at 04:00 in the time zone, and again 24 hours later, for as long as it runs. It keeps the seven most recent backups and deletes the older ones.

A backup needs it to be running. If it is off at 04:00, no backup is taken for that day, and the next one runs at the next 04:00.

A failed backup writes `[ravu] backup failed: ...` to the log. Nothing else stops.

## Put a backup back

Stop RAVU first, then name the date:

```sh
systemctl --user stop ravu
ravu restore 2026-11-30
```

The command copies the Journal and the stores from `backups/2026-11-30/` back into place. The files it takes out of the way are kept in `replaced/` inside that backup directory, so you can put the current state back if the restore is wrong.

`ravu restore` refuses while it runs, and refuses a date that has no backup. A date is written as `YYYY-MM-DD`.

The next backup deletes every `replaced/` directory before it writes, so copy anything you want to keep out of `replaced/` first.

## Move RAVU to another machine

Stop RAVU, then pack everything into one archive:

```sh
systemctl --user stop ravu
ravu export ravu.tar.gz
```

The archive holds the config directory, the data directory, and its whole Workspace. It leaves out the daily backups, the browser profile, the model catalog cache, the plugin bundles, and the runtime directory.

It holds its keys and tokens. Keep the file private, and delete it when the move is done. `ravu export --no-secrets` leaves out `secrets.env`, `codex-auth.json` and the connector sign-ins.

On the new machine, install RAVU, copy the archive over, and run:

```sh
ravu import ravu.tar.gz
ravu setup
```

`ravu import` unpacks the archive into the config directory, the data directory, and the Workspace path that the archived `config.toml` names. It then tells you that path, and whether the archive held keys.

It refuses a home that already holds a Journal, and a Workspace that is not empty. Move the old data away instead of merging into it.

`ravu setup` then checks every answer, asks for any key the archive did not carry, and installs its service. Run `ravu mcp auth` for each remote server whose sign-in the archive left out.

If `config.toml` names a `workspace` path or an SSH identity file, make sure that path exists on the new machine before you start RAVU.

## Keep a copy off the machine

Copy the backup directories you want to keep:

```sh
rsync -a ~/.local/share/ravu/backups/ /media/disk/ravu-backups/
```

The archive from `ravu export` is the other way to keep a copy, and the only one that holds the config directory and the Workspace.

See [Configuration](/reference/config#where-files-live) for the default paths of both directories.
