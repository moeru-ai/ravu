# Characters

A character is a folder of written instructions. It gives the agent a name, a manner, a history, and the numbers that the inner-life plugins read. RAVU ships with one character, Koi. You can install it under another name, install a character from elsewhere, or write your own.

The character is read when it starts. After you change it, restart RAVU, as [Service and doctor](/running/service) describes.

## List what you have

```sh
ravu character list
```

The command prints the characters that are installed, then the built-in presets. The character in use carries `(in use)`. A built-in preset prints as `preset:<code>`, because you name it as you install it.

## Choose your character

During setup, `ravu setup` offers the installed characters and the built-in preset in one list. Choose an entry to switch to that character, or choose `add from a source` to install one from a folder, a repository or a URL.

To switch later, give the character's ID:

```sh
ravu character use koi
```

The ID is the name of the character's folder. It uses lowercase letters, digits and hyphens.

## Name your character

The preset has no name of its own. Install it with the name you want:

```sh
ravu character add preset:koi --name Koi --use
```

If the name has no Latin letters, give an ID for its files. Otherwise RAVU makes the ID from the name:

```sh
ravu character add preset:koi --name ゆき --id yuki --use
```

That command installs the character as `yuki` and writes the name ゆき into its instructions. `ravu character use yuki` chooses it afterwards, and `ravu character list` shows it under that ID.

To rename a character that is already installed, edit its `SKILL.md`: the title, the `name` field in its front matter, and every sentence that names the character. Keep the folder name and the `name` field the same, then restart RAVU.

## Install a character from somewhere else

```sh
ravu character add ./my-character --use
ravu character add owner/repo --list
ravu character add owner/repo --skill character-name --use
```

`--list` shows the characters in a source and installs nothing. `--skill` installs one character from a source that holds several. `--use` chooses the new character.

To remove one, give its ID:

```sh
ravu character remove yuki
```

It does not start while its chosen character is missing. Choose another with `ravu character use` before it starts again.

## Make a character

A character is an [Agent Skills](https://agentskills.io) folder with a `character` section in `agents/ravu.yaml`:

```text
yuki/
|-- SKILL.md
|-- agents/
|   `-- ravu.yaml
`-- references/
    `-- <skill-id>/
        |-- SKILL.md
        `-- agents/
            `-- ravu.yaml
```

`SKILL.md` says who it is and how it behaves among people. `agents/ravu.yaml` holds the settings that each plugin reads, and it must contain a `character` section:

```yaml
character: {}
needs:
  limits:
    minGapMs: 1800000
sleep:
  repeatWakeCount: 3
```

Each section names a plugin, and each value has the same shape as that plugin's options. A section for a plugin that is not installed stops RAVU from starting.

The Skills that it starts with travel under `references/`, one folder each. RAVU copies them into the `skills` directory of the workspace the first time that directory is created. A character you switch to later does not add its own starting Skills to a Workspace that already exists.

To write a character with a coding agent, use the `ravu-card-creator` Skill. It interviews you, writes the card, and checks the files:

```sh
npx skills add moeru-ai/ravu --skill ravu-card-creator
```

It creates an original character or remixes an existing RAVU character. Install the folder it writes with `ravu character add`. The Skill also holds the file rules that this page leaves out, such as the sections of `SKILL.md` and the values that each plugin reads.

## Where the files are

The characters live in the `characters` directory of RAVU's configuration directory, under `.agents/skills/<id>`:

```text
characters/.agents/skills/yuki/
```

The [Configuration](/reference/config) page names the configuration directory on your machine.
