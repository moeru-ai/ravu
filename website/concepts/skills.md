# Skills

A Skill teaches the agent how to do one kind of task. It is a folder with a `SKILL.md` file in the [Agent Skills](https://agentskills.io) format. The file opens with a name and a description, and the rest says what to do.

It does not read every Skill before every turn. The agent reads a list of them, and when a task matches a description, it reads that file and follows it.

## What the list says

The list gives one line per Skill: its name, its description, and the path of its `SKILL.md`. The agent reads the file with the shell.

Only the Skills it used lately stay on the list. A Skill it has not read in 30 days leaves the list and joins a line of stale Skills, which it can bring back by reading one. After 120 days it leaves the list entirely.

## Where Skills are stored

| Folder, inside the workspace | Who puts it there |
| --- | --- |
| `skills/<name>/SKILL.md` | The agent writes and changes these. Your character's starting Skills arrive here too. |
| `.agents/skills/<name>/SKILL.md` | Skills you put in the workspace yourself. |
| `.ravu/skills/<name>/SKILL.md` | Skills you installed with `ravu skills add`, and Skills that come with plugins. RAVU writes this folder again each time it starts, so do not edit it. |

The workspace is a git repository. At the end of every turn, RAVU commits `skills/`, so it can look back at what it changed.

An MCP server can offer Skills as resources too. They appear on the list with the server's name, and it reads them with `read_mcp_resource`.

## Skills the agent writes

The `skill-creator` plugin is on by default. It does two things:

- It gives it the `skill-creator` Skill, which says how to write a Skill well.
- After a turn with eight or more tool calls, it asks the agent whether anything in that turn is worth keeping as a Skill.

To stop all of this, run `ravu plugin disable skill-creator`. Its Skills stay, and the workspace stops being committed.

## Skills that come with RAVU

The `skills-baseline` plugin is on by default. It adds six Skills, and none of them needs a key of its own:

- `delegate` hands a long task to another agent through `acpx`.
- `documents` reads PDF, Word, Excel and PowerPoint files, and makes a document or an image with Python.
- `places` finds a place, what is near it, and how far it is, with OpenStreetMap.
- `video` reads a video's captions and looks at frames from it, with `yt-dlp`.
- `weather` gives the weather now and the forecast, with Open-Meteo.
- `web-pages` reads a web page, including a page that JavaScript builds, with `agent-browser`.

To turn the whole set off, run `ravu plugin disable skills-baseline`.

## Add a Skill of your own

```sh
ravu skills add owner/repo
ravu skills add ./my-skill
ravu skills add https://github.com/owner/repo
ravu skills list
ravu skills remove my-skill
```

`ravu skills add` takes a repository, a repository URL or a directory, and puts the Skills in `.agents/skills` in the config directory. RAVU copies them into the workspace when it next starts. `ravu skills list` shows what you installed there, and not the Skills it wrote itself.

A character can ship the Skills it starts with, under its `references/` folder. RAVU copies them into `skills/` in an empty Workspace once, and never again, so its own changes stay.

## Turn one Skill off

List the Skill's name under `skills.disabled` in `config.toml`:

```toml
[skills]
disabled = [ "documents" ]
```

The name is the one in the `SKILL.md` file. A Skill it wrote is covered by the same list.

[Characters](/concepts/characters) describes how a character ships its Skills.
