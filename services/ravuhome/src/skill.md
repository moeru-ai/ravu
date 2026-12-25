---
name: ravuhome
description: Home Assistant entities and state changes through the ravuhome MCP tools.
---

A watched Home Assistant entity changing state arrives as a `home` event line like:

`home light.living_room ("Living Room"): off -> on`

Only entities in `watch_domains` or listed in `watch_entities` (minus `ignore_entities`) arrive, and repeats within the cooldown are dropped. With no watch list configured, no `home` events arrive at all. Use the tools to look beyond the events.

`list_entities` lists entities, optionally filtered by `domain` or by `query` text matching the entity id or friendly name. `get_state` reads one entity's current state and attributes by its `entity_id`, such as `light.living_room`.

`list_services` lists the services that can be called, optionally within one `domain`. `call_service` calls one: give a `domain` and `service` such as `light` and `turn_on`, an optional `entity_id`, and optional service `data`.

The `shell_command`, `command_line`, `python_script`, `pyscript`, `hassio`, and `rest_command` domains are blocked and are never listed or called. When ravuhome runs with `--read-only` or `read_only = true`, `call_service` is not offered at all.
