# RAVU card files

## Read a remix source

- For a local card, read the folder the owner gives you.
- For an installed card, use `ravu character list` to find the card ID. Read `characters/.agents/skills/<id>` under the RAVU configuration directory. In order, the directory comes from `RAVU_CONFIG_HOME`, `RAVU_HOME`, or `${XDG_CONFIG_HOME:-$HOME/.config}/ravu`.
- For a repository, list the cards with `ravu character add <source> --list`. If the request does not identify a card and the list contains several, ask the owner to pick one. Copy that card from the repository or use `ravu character add <source> --skill <id>` in a temporary RAVU home.
- For a built-in preset, find its code with `ravu character list`. In a temporary RAVU home, run `ravu character add preset:<code> --name <name> --id <id>`. Use the display name the owner requests.

For commands that need a temporary RAVU home, create a directory with `mktemp -d`. Set both `RAVU_HOME` and `RAVU_CONFIG_HOME` to that path for each command. Read the card from `characters/.agents/skills/<id>` in that directory.

Read `SKILL.md`, `agents/ravu.yaml`, the starting Skills, and any files they refer to. When a remix starts from a copy, carry over the full folder. For a new card ID, match the folder name and the `name` field in `SKILL.md`.

## Write the card folder

Use a lowercase ID with letters, digits, and hyphens. Keep the display name in the body of `SKILL.md`. The card has this layout.

```text
<id>/
|-- SKILL.md
|-- agents/
|   `-- ravu.yaml
`-- references/
    `-- <skill-id>/
        |-- SKILL.md
        `-- agents/
            `-- ravu.yaml
```

The front matter of the card's `SKILL.md` holds the `name` and a one-line `description`. Write a new card in the second person, in the language agreed with the owner. Give each section a short paragraph.

- Start with `# <Name>`.
- Use `## Personality` and `## Background` to describe what shapes the character and how they act under stress.
- Use `## With <owner>` to set the starting relationship. In RAVU, the character chooses whether to form a Bond as their Opinion of the owner grows warmer.
- Use `## How they speak` to set the speech habit and rhythm. Include three to five example lines in the agreed languages. Write each version in the character's own words for that language. [Write the voice](voice.md)
- Use `## Interests` and `## Growth` for what the character can do and what can change over time.

If the character knows they run in RAVU, give them a daily life they can lead there. If the character comes from another work, their background can include memories from that work.

## Write the plugin configuration

Put `character: {}` in `agents/ravu.yaml`. Add a section for each plugin whose configuration the card sets. For a new card, start from the defaults. For a remix, use the source values as the starting point. Give a one-line reason in the delivery message for each value you change. [Configuration values](numbers.md)

```yaml
character: {}
needs:
  pressure:
    calmMeanMs: 10800000
    urgentMeanMs: 3600000
  limits:
    minGapMs: 1800000
sleep:
  repeatWakeCount: 3
  rest:
    plateau: 1
    rate: 57600000
    relief: 28800000
```

## Match interests to Capabilities

A Capability is something the character can do through RAVU. Name the Capability that supports each interest. Use the ones available in the owner's setup.

- A Workspace shell with `exec_command` and `write_stdin` can read files and reach the public network.
- `view`, `draw`, and `speak` can show files, make pictures, and send voice messages when their plugins and providers are available.
- Chat plugins can send messages. `ravufeed` can deliver feed updates.
- `wake_create`, `wake_list`, and `wake_delete` manage Wakes. A Wake prompts the character at a set time or on a schedule.
- MCP servers from `ravu mcp add` and the character's own Skills can support other interests.

If the character cannot follow an interest, offer an activity they can do. For cooking, suggest reading food writing or planning meals with the owner. For a remix, tell the owner if a retained interest needs a Capability that you cannot establish.

## Write the starting Skills

For a new card, write one to three Skills for the strongest interests. Put each Skill in its own folder under `references/`. Give its `SKILL.md` a `name`, a `description`, and a short procedure that uses available Capabilities.

If a Skill sends a message on a Wake, tell it to look for an unanswered message first. If the last message is unanswered, the character can do the private part and hold the message until the owner writes.

## Make sure that the card is ready

Read back the files. Make sure that the card ID matches the folder name and that `agents/ravu.yaml` contains `character: {}`. Make sure that the target version supports each key and value in the plugin configuration. Make sure that the starting Skills have valid front matter. Make sure that the Capabilities in the card and its Skills are available. If a Capability depends on the owner's setup, report what still needs to be established.

If the CLI is available, run `ravu character add <folder> --list`. The command uses a temporary directory. Make sure that it lists the expected card ID. This command checks that RAVU can find the card and read its configuration mappings.

## Install or use the card on request

To install the card, run `ravu character add <folder>`. If the card is already in the installed directory, use that copy. To select the card, run `ravu character use <id>` when the owner asks to use it. If the owner requests installation or selection, run `ravu doctor` and report the result. The doctor command checks the character that RAVU currently uses.

RAVU copies the starting Skills on `ravu serve` when the Workspace has no `skills/` directory. If a Workspace already has that directory and the owner asks to apply the new Skills there, compare the files first. Ask before replacing an existing Workspace Skill.
