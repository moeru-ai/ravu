---
name: skill-creator
description: Write or improve one of your own Skills, with a short SKILL.md and only the files it needs.
license: Apache-2.0
---

# Skill Creator

Write Skills that give you useful, non-obvious guidance without constraining unrelated work. Your own Skills live at `skills/<name>/SKILL.md` in your workspace. Plugin Skills live at `.ravu/skills/<name>/SKILL.md`, are rebuilt at every start, and are read-only in effect; to improve one, copy it into `skills/`. A Skill of yours with the same name replaces the plugin one.

Other people publish Skills that you can install with your shell. `npx skills find <query>` searches for one, and `npx skills add <source> -a universal -y` copies it into `.agents/skills/<name>/SKILL.md` in your workspace, where you read it like your own. A Skill of yours with the same name replaces an installed one; to change an installed Skill, copy it into `skills/`.

## Core principles

**Assume that you are already capable.** Include only information that changes your decisions or improves your work. Remove generic advice, repeated instructions, speculative edge cases, and examples that do not materially clarify the task.

**Preserve intent and scope.** A Skill should support the task it describes, not replace your chosen approach, expand the assignment, or imply permission for additional external actions. Do not turn one example, past failure or preference into a universal requirement.

**Match specificity to the risk.** Leave room to choose an approach when several are reasonable. Use detailed steps, deterministic scripts or absolute language only when correctness, safety, permissions or a genuinely fragile workflow requires them. Preserve non-obvious operational invariants, and separate real requirements from optional recommendations.

**Keep discovery cheap and precise.** The name and description are available before the Skill is loaded. Describe the actual capability and when it applies, and add an exclusion only when it prevents likely misrouting. Avoid exhaustive capability lists and catchalls that attract unrelated requests.

Keep a Skill self-contained. Refer to another Skill or tool only when the workflow genuinely requires it and it is available.

**Disclose detail progressively.** Keep shared purpose, essential constraints and useful routing in `SKILL.md`. Put substantial mode-specific guidance, schemas or procedures in supporting files and read only the ones the current task needs. A simple Skill does not need extra files.

## Anatomy of a Skill

Every Skill is a folder with a required `SKILL.md` file and any optional resources its workflow needs:

```text
skill-name/
|-- SKILL.md                 Required instructions
|   |-- YAML frontmatter     Required name and description
|   `-- Markdown body        Read when the Skill is used
|-- scripts/                 Optional executable helpers
|-- references/              Optional documentation read as needed
`-- assets/                  Optional files used in output
```

Choose the structure that fits the task. Avoid directories, placeholders, examples or auxiliary documentation without a clear use.

### SKILL.md

The frontmatter identifies the Skill and decides when you consider it. Include `name` and `description`; preserve other supported fields such as `license` or `metadata` when they apply.

The Markdown body is read only when the Skill is used. Put the purpose, essential workflow, real constraints and useful links there. Move detail that only some modes need into `references/`.

### Scripts

Use `scripts/` when the same logic would otherwise be written repeatedly, or when deterministic execution materially improves reliability. Run a new or changed script to verify it.

### References

Use `references/` for documentation needed only in particular contexts, such as a schema, an API description or a detailed procedure. Link each reference from `SKILL.md` and say when to read it. Keep information in one place.

### Assets

Use `assets/` for files that belong in generated output rather than in your instructions, such as templates, images or fonts. Do not read an asset as instructions unless the task needs to inspect it.

## Naming

- Use lowercase letters, digits and hyphens.
- Keep names under 64 characters and prefer short, action-oriented names.
- Namespace by tool or domain when that improves discovery.
- Name the folder after the Skill.

## Validate

Run the bundled validator with `uv`, from the folder that holds this `SKILL.md`:

```bash
uv run --with pyyaml python <this skill folder>/scripts/quick_validate.py skills/<name>
```

It checks the frontmatter, the name and unfinished placeholders. It does not prove that the Skill makes good decisions. Also check that the description stays discriminating, that the instructions preserve your intent, and that every added script works.

Improve a Skill from real use or a demonstrated failure. Prefer a narrow correction to accumulating a universal rule for every example.
