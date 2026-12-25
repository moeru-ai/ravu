# Inner life

RAVU keeps a small state of its own while you are away. It holds how it feels, what it thinks of each person, what it needs, and when it would rather sleep. Part of this state reaches the agent as words. The rest reaches you through what it says, and through when it chooses to speak at all.

Each part of this state is one plugin. You can change its numbers or turn it off. The plugins here are on by default.

## How the state changes

Two models take part. The decision model reads what arrived and answers a few narrow questions. The main model then decides what to say and do, with the result in front of it.

The decision model is the main model unless you choose another one. Run `ravu model --decision` to pick a smaller, cheaper model for these questions. It also answers the guard's questions ([Shell and guard](/features/shell)) and the question that decides whether it looks at a group chat.

## Mood

Mood is a single number. Positive Feelings raise it and negative Feelings lower it. The agent sees it as a word: at the end of your patience, low, steady, bright, or light.

When a Feeling ends, the Mood follows it back. It closes about two thirds of the gap in fifteen minutes.

## Feelings and Opinion

Each burst of messages reaches the decision model as five questions. Was someone kind, did someone help it, or share something fun? Was someone unkind or disrespectful, or did someone break a promise or an agreement? A Feeling forms for each answer that is more than half certain.

A Feeling lasts between six hours and a day, depending on its kind. Its strength also depends on its kind: a broken promise weighs more than a kindness. When the same kind of Feeling about the same person comes again, it arrives weaker, and it stops forming once a few of that kind are already live.

RAVU keeps an Opinion of each Person it has spoken with. Live Feelings count toward it. When a Feeling ends, a part of it stays as long-standing regard, and that part fades with a half-life of 30 days. `[plugins.feelings] opinionHalfLifeDays` changes the half-life.

The agent sees the Opinion as a word: cold, wary, neutral, friendly, or warm. A word is not a verdict, and what it does with it is for the agent to decide.

When a Feeling cannot form because too many of its kind are already live, it is told how often it happened instead. That is a repeat, which the agent interprets.

## Needs

The agent has two Needs. Connection is the wish to talk with someone. Autonomy is the wish to do something of its own. Each one rises from zero toward one, and it is about two thirds of the way after eight hours.

A message from someone halves Connection, and so does a message it sends. On its own time, its first tool call halves Autonomy. The agent sees a note when a Need passes 0.8, such as "you have not talked with anyone for a while".

A Need brings a pressure wake: a turn that starts without a message addressed to it. RAVU draws the next one from a wait with a mean between three hours and one hour. The wait is shorter when a Need is high or when a Feeling is strong. The wait is never under five minutes. A pressure wake that ends with no tool call doubles the next wait, and a turn with tool calls shortens it again.

Two limits keep pressure wakes out of the way. It does not write first within 30 minutes of its last unprompted message, and `limits.minGapMs` in `[plugins.needs]` changes that wait. `limits.quietHours` keeps pressure wakes out of a range of hours: `from = 23` and `to = 7` covers 23:00 until 07:00.

## Why the agent writes first, or stays silent

Only two things start a turn without your message: an event from a Capability, or a Wake it set. A pressure wake is an event of the first kind.

A Wake carries a note it wrote when it set it, and the note comes back when it fires. A Cron is a Wake that repeats. It can give a Cron a shell command as a check, and then it wakes it only when the output changed.

A Wake is not a duty to speak. It may read what it brings and say nothing. A pressure wake tells the agent it has some time on its own, and it decides whether to use it.

Group chats work differently. A message in a group that does not mention it becomes a Preview. When the group falls quiet for five seconds, the decision model judges whether it would look at its phone now. A yes wakes it to look at the group, and it may still say nothing. `[plugins.glance] quietGapMs` changes the five seconds.

## Sleep

It sleeps when it chooses to, through the `sleep` tool. It can fall asleep only when it is very tired, which comes after about sixteen hours awake. When it becomes very tired, it gets a turn of its own to decide whether to sleep, even late at night when nothing else wakes it. Its tiredness rises while it is awake and falls while it sleeps.

A sleep lasts until it is rested, which takes eight hours, or until an earlier Wake it set. After a full night it is not tired again until the next day, so it does not need a nap. While it sleeps, its turns wait: what arrives stays in the Journal.

Three things end a sleep early. A message from you wakes it at once. Three messages in a row from the same other person wake it. A Wake it set wakes it. If something wakes it before it is rested, it is still tired, and it may go back to sleep.

`[plugins.sleep]` takes `rest.plateau`, `rest.rate`, `rest.relief` and `repeatWakeCount`. The default `repeatWakeCount` is 3. Times are in milliseconds.

## Bond

`bond` is a plugin that lets it take a step toward one Person: a Bond. It belongs to the agent alone, as Opinion is, and it is not mutual.

The agent takes a Bond on its own, with the `take_bond` tool, and it writes its reason. Only code decides two things: that its Opinion of that Person is friendly or warmer, and that the Bond lock allows that Person. Nothing makes it take one.

A Bond is one per Person. The agent ends a Bond with `end_bond`, giving its reason. Its bonds appear in front of it with the day each one began and its reason for it. `partnerText` is optional text shown with that list, and a character may set it.

The Bond lock is on by default. With the lock on, it may take a Bond only with you: the person ids that came from your own messages on a chat platform. With the lock off, it may take one with anyone its Opinion has warmed to.

```toml
[plugins.bond.lock]
enabled = false
```

The `bond` plugin reads its Opinion from the `feelings` plugin. Turn both off, or neither.

## Change the numbers, or turn a part off

The numbers live in `config.toml` under the plugin's name, or in the character's `agents/ravu.yaml` under the same name. A section in the character file wins over `config.toml`. [Configuration](/reference/config) lists the file.

To turn one part off, run `ravu plugin disable <name>`. To turn it back on, run `ravu plugin enable <name>`. It picks up the change while it runs.

The command keeps the options you set. For a plugin that has a table in `config.toml`, `disable` adds `enabled = false` to the table, and `enable` removes it.

| Plugin | What it adds | Options |
| --- | --- | --- |
| `feelings` | Mood and Opinion | `opinionHalfLifeDays` |
| `needs` | Connection, Autonomy and pressure wakes | `limits.minGapMs`, `limits.quietHours`, `pressure.calmMeanMs`, `pressure.urgentMeanMs`, `pressure.feelingScale` |
| `wakes` | Wakes and Crons it sets | `missed` |
| `sleep` | Its rest and its sleep | `rest.plateau`, `rest.rate`, `rest.relief`, `repeatWakeCount` |
| `bond` | Bonds | `lock.enabled`, `partnerText` |
| `glance` | Whether it looks at a quiet group chat | `quietGapMs` |

`ravu plugin disable needs` stops the pressure wakes with it, because they come from the Needs. Its own Wakes still fire.

## Read what happened

`ravu journal` shows what it saw, said and did, with the newest entries last. Appraisals, bonds, glances and dreams appear as raw JSON, because the printer has no line for them. [Memory](/concepts/memory) describes the Journal.
