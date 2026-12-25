---
name: delegate
description: Hand a long task to another coding agent through acpx, then steer it, resume it and check its report.
---

A Worker is another agent you run with `acpx` in your shell. acpx keeps each named session on disk, so a lost call or a restart loses no work. A Worker has no card, Speech, Notebook or Wakes, cannot reach Telegram or the owner's connectors, and only its report reaches you.

Run every `acpx` command in the Worker's directory, as `workdir`.

## Start

A Worker that changes files gets its own worktree, so two Workers never change one checkout:

    git worktree add ../<name> -b <branch>

Choose the Worker. If your shell runs in docker, use `--agent "fwt acp"`. `fwt` is installed there and already uses your own model and key. Elsewhere, use an agent from `acpx --help` that `command -v` finds, or `--agent '<command>'` for one the owner names. Below, `<worker>` is that choice.

Make the session and give it the task:

    acpx <worker> sessions ensure --name <name>
    acpx --approve-all <worker> prompt -s <name> "<task>"

Give `exec_command` a `yield_time_ms` of 1000: the command keeps running and you get a session id. End your turn, and when a `session_end` event names that session, call `write_stdin` with its id to read the report.

A Worker that must change files needs `--approve-all`, because nothing can answer its permission prompts. Leave it out for a Worker that only reads.

Its provider key is already in its environment. Never print or copy a key.

## Redirect

A change of direction while it works is a prompt queued to the same session, taken at its next turn:

    acpx <worker> prompt -s <name> --no-wait "<direction>"

To stop it now, cancel and then send the new task:

    acpx <worker> cancel -s <name>

## Look

    acpx <worker> status -s <name>
    acpx <worker> sessions list --local

`status` says `running`, `idle`, `dead` or `no-session`. A restart kills the process that ran the queue and keeps the session on disk as `idle`: list the sessions in its directory, then prompt the same name to continue.

## Report

Report only what the Worker's output says, and check its claims against evidence before you repeat them: `git log --oneline`, `git diff --stat`, `git status`, and the tests it says it ran. A Worker can be wrong, or stop early.

Run at most three Workers at once. For important work, run a second Worker to check the first.
