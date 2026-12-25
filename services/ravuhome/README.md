# ravuhome

Home Assistant entities and state changes as a stdio MCP Events server. Its capability is reached with `ravu mcp home`, and the plugin is off by default.

ravuhome talks to Home Assistant over its REST and WebSocket APIs with Bun's native `fetch` and `WebSocket`, and needs no Home Assistant SDK. Turn it on in RAVU's `config.toml`:

```toml
[plugins]
ravuhome = true
```

## Configure

Put the address in `ravuhome/config.toml` in the config directory, and the long-lived token in `ravuhome/secrets.env` at mode 600, or run `ravuhome setup`:

```toml
url = "http://homeassistant.local:8123"
watch_domains = [ "light" ]
watch_entities = [ "binary_sensor.front_door" ]
ignore_entities = [ "light.hallway" ]
cooldown_ms = 30000
read_only = false
request_timeout_ms = 15000
```

```sh
HASS_TOKEN=...
```

`HASS_URL` and `HASS_TOKEN` may also be environment variables. When the config omits `url`, `HASS_URL` is used, and otherwise the default `http://homeassistant.local:8123` is used.

A watched entity changing state arrives as a `home` event line like `home light.living_room ("Living Room"): off -> on`. Only entities in `watch_domains` or `watch_entities`, minus `ignore_entities`, arrive; attribute-only changes are dropped, and repeats for the same entity within `cooldown_ms` are dropped. With both watch lists empty, ravuhome connects to nothing and emits nothing.

## Tools

- `list_entities` — list entities, optionally filtered by `domain` or `query`.
- `get_state` — read one entity's state and attributes.
- `list_services` — list callable services, optionally within one domain.
- `call_service` — call a service such as `light.turn_on`. It is not offered with `--read-only` or `read_only = true`.

The `shell_command`, `command_line`, `python_script`, `pyscript`, `hassio`, and `rest_command` domains are blocked: they are never listed and never called, and entity and service names are validated before any request is made.

Events are kept in `ravuhome/ravuhome.db` under the data directory. Deleting it forgets events that have not been read yet.
