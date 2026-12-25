# Memory

Memory has three parts. The Journal is the record of what happened to it. The Notebook is what the agent wrote for itself. Search finds what was said earlier.

## The Journal

Everything that happened to it is an entry in the Journal: each event it received, each message, each tool result and each step of a turn. Entries stay. When its context is full, older messages are replaced by a summary it writes, and the Journal keeps them unchanged.

The Journal is one SQLite file, `ravu.db`, in the data directory.

`ravu journal` prints it, with the newest entries last. Each line gives the time, the Scene, who it was, and what happened. The command changes nothing, and you can run it while it runs.

```sh
ravu journal
ravu journal --since 2026-11-01 --until 2026-11-30
ravu journal --person telegram:123456789
ravu journal --follow
```

`--person` and `--scene` take the id or the Scene name that the lines show. `--all` adds the steps. Some entry kinds have no line of their own and print as raw JSON.

## The Notebook

The Notebook is `MEMORY.md` in the workspace. It is always in front of it, so it holds what it must know every time and cannot read again later.

The file is meant to be small. At 4000 characters it is told to tidy it so the next version fits. You can open it in any editor and change it. The agent reads it at the start of every turn, so your edit takes effect at its next turn.

## Search

`memory-baseline` keeps a searchable copy of what was said in `memory.db`, in the data directory. Each turn becomes a chunk, and each of the wiki pages becomes a document. It keeps what was said and its tool calls, with its own lines dated. Tool results and reasoning stay out.

A search matches keywords with SQLite's full-text index. You can add a vector search as well, and then a query finds what means the same thing, not only what says the same word:

```toml
[plugins.memory-baseline.embedding]
model = "text-embedding-3-small"
baseURL = "https://api.openai.com/v1/"
apiKey = "${OPENAI_API_KEY}"
```

With an embedding model set, every chunk and every query goes to that address. `ravu setup memory-baseline` asks for it.

It searches with the `search_memory` tool. It takes a `query`, or the sequence number of a Journal entry to read the messages around it.

Recall works on its own. At the start of a turn, RAVU searches with what just arrived and puts up to five hits in front of it, within 4000 characters and ten seconds. A hit that its current context already holds is left out.

## Wiki pages

`memory-baseline-wiki` is off by default. Turned on, it keeps pages in `wiki/` in the workspace: one page per subject. `wiki/_index.md` is always in front of it, so it knows which pages exist. Each page can cite the Journal entries it came from, and the search covers every page. A deleted page leaves the search.

```sh
ravu plugin enable memory-baseline-wiki
```

## A pass in deep sleep

`memory-baseline-dreaming` is off by default. Turned on, it runs once in each sleep, three hours after it falls asleep, and only if it is still asleep then. It needs the `sleep` plugin, which is on by default. It reads what happened since the last pass, checks the notes against it, and tidies and links them. It writes a file only when the file is unchanged since it read it, so an edit of yours is never overwritten. It leaves a `dream` entry, which `ravu journal` prints as raw JSON.

```sh
ravu plugin enable memory-baseline-dreaming
```

```toml
[plugins.memory-baseline-dreaming]
deepAfter = 7200000
```

`deepAfter` is how many milliseconds after it falls asleep the pass starts.

## Another memory provider

Two plugins replace `memory-baseline` with a server of their own. Both are off by default.

```toml
[plugins.memory-hindsight]
baseUrl = "http://localhost:8888"
bank = "ravu"

[plugins.memory-honcho]
baseUrl = "http://localhost:8000"
workspace = "ravu"
```

`memory-hindsight` and `memory-honcho` both take an optional `apiKey`. `memory-hindsight` defaults to `http://localhost:8888` and the bank `ravu`. `memory-honcho` needs `baseUrl` and defaults to the workspace `ravu`.

Both answer the same key as the baseline, and only one provider can answer it. Turn `memory-baseline` off when you turn one of them on, and turn it back on when you turn the other off.

## What you can read, edit and erase

You can read the Journal with `ravu journal`, and read the Notebook and the wiki pages in the workspace. You can edit `MEMORY.md` and the wiki pages with any editor. The agent reads both at its next turn.

Erase is part of RAVU's Core, and it clears an entry and everything derived from it, in the Journal and in the search copy. Nothing in this version creates one: there is no command and no tool for it.

To remove data, stop RAVU and delete the files. Each one changes what it has:

- `ravu.db` is the Journal. Deleting it removes the whole record of what happened, with the state that RAVU derives from it. A copy of what was said can still sit in `memory.db`.
- `memory.db` is the search copy. The Journal keeps what it held, and RAVU fills the copy again from the Journal.
- `attachments/` holds the images, audio and files it received and made. Each file is named by the SHA-256 of its content and kept once. Deleting one removes it from what it can send again.
- `MEMORY.md` and `wiki/` are yours to edit. Deleting a page removes it from its view and from the search.

`ravu export` packs the config, the Journal, the attachments, the stores and the Workspace into one archive, so you can move or keep a copy first. [Backups and moving](/running/backups) describes it.
