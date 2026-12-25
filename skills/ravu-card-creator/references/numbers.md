# Numbers

`agents/ravu.yaml` has one section per plugin. This file lists what the plugins read today, with the defaults from the code and what each number does.

## Needs

Plugin: `needs`. Section: `needs`.

| Key | Default | Unit | Meaning |
|---|---|---|---|
| `pressure.calmMeanMs` | `10800000` | ms | Mean gap to the next pressure wake when no Need is strong. 3 hours. |
| `pressure.urgentMeanMs` | `3600000` | ms | Mean gap when the strongest Need is at its plateau. 1 hour. |
| `pressure.feelingScale` | `12` | magnitude | Her live Feelings' summed strength, divided by this, adds to the pressure term, so strong feelings bring a pressure wake sooner. One broken promise (strength 3) adds a quarter. Larger means feelings matter less. |
| `limits.minGapMs` | `1800000` | ms | Least time after an unprompted message before another pressure wake. 30 minutes. |
| `limits.quietHours.from` | none | hour, 0-23 | Local hour when quiet hours start. |
| `limits.quietHours.to` | none | hour, 0-23 | Local hour when quiet hours end. |

- Use milliseconds for every `...Ms` value: `1m = 60000`, `1h = 3600000`.
- The four limits gate pressure wakes, not her answers. She can still reply whenever a message reaches her.
- The actual gap is drawn at random around the mean between `calmMeanMs` and `urgentMeanMs`, according to the strongest Need. It doubles after a pressure wake where she did nothing, and never comes sooner than 5 minutes.
- `quietHours` is one range. `from: 23, to: 8` means 23:00 to 08:00; `from: 8, to: 23` means the opposite. It uses `config.toml`'s `time_zone`.
- Only these keys exist. An unknown key stops `ravu serve`.

## Sleep

Plugin: `sleep`. Section: `sleep`.

| Key | Default | Unit | Meaning |
|---|---|---|---|
| `repeatWakeCount` | `3` | messages | Messages in a row from one person other than the owner that wake her from sleep. |
| `rest.plateau` | `1` | level | Her Rest Need's ceiling. |
| `rest.rate` | `57600000` | ms | Awake time from rested to the plateau: 16 hours. |
| `rest.relief` | `28800000` | ms | Sleep time from the plateau to rested: 8 hours. |

- She can fall asleep only once her Rest Need reaches three quarters of the plateau, and she sleeps until it is back to zero, which takes `rest.relief` from the plateau. An earlier Wake ends it sooner.
- A message from the owner wakes her, and so does anyone else writing `repeatWakeCount` times in a row; every waiting event is then served. Woken early, she keeps the rest of her fatigue and grows tired sooner.

## Fixed numbers

`feelings` has no options today. A `feelings:` section is accepted and ignored, so leave it out. Its fixed starting numbers are:

| Number | Value | Meaning |
|---|---|---|
| Feeling threshold | `0.5` | A Feeling forms only when its probability reaches this. |
| Mood base | `0` | Mood starts here and returns here as Feelings expire. |
| Mood inertia | `900000` ms | 15 minutes; how quickly Mood moves toward its target. |
| Opinion base share | `0.25` | The share of an expired Feeling's magnitude that stays in Opinion. |
| Softening | `kindness`: `slight` 0.5, `broken promise` 0.25; `help`: `slight` 0.75, `broken promise` 0.5 | The share of a grievance's remaining life that a kind Feeling from the same Person takes away. The grievance still moves Opinion when it expires. |
| Repeat quiet day | `86400000` ms | A Feeling that a stack or per-person limit dropped is counted per sender and kind, and her Opinion line names the run. The count starts again after this long with no such Feeling, read from entry times. |

| Feeling | Magnitude | Lifespan |
|---|---:|---:|
| `kindness` | `1` | 6 h |
| `slight` | `-2` | 12 h |
| `broken promise` | `-3` | 24 h |
| `help` | `2` | 12 h |
| `shared fun` | `1.5` | 8 h |

Each Feeling kind also has a stack limit, a per-person limit and a repeat discount, all fixed. The values are in `plugins/feelings/src/feelings.ts`. If an owner asks to change one of these, say it is not an option yet.
