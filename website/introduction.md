# Introduction

RAVU is a self-hosted, persistent AI companion agent that runs on your own computer. It combines practical agent tools — shell, MCP, skills, web search, voice, images, and chat channels — with a simulated inner life of mood, feelings, opinion, needs, wakes, sleep, and bonds, driven by a character card.

The agent talks with you in a chat app, keeps a record of what happened, and does practical work: it reads files, runs commands, searches the web, and writes notes. A character is a folder of written instructions that gives the agent a name, a manner, and a history. RAVU ships with one character, Koi, and you can rename it or write a character of your own.

::: warning Preview release
RAVU is a preview release with no compatibility guarantees. Its configuration, data and journal format, CLI, and plugin interfaces may change between versions without a migration.
:::

## How RAVU works

The agent answers when you write to it. It can also start a conversation on its own when it has a reason: a reminder it agreed to, something it found, or a need that built up while you were away. It can also stay silent — silence is a choice the model can take, not a failure.

What happens stays on your machine. RAVU keeps a Journal of everything the agent saw, said, and did, and memory reads it back later. The agent learns procedures as Skills and writes new ones as it works.

An inner life runs beside the model. Mood and opinion of each person move with what happens, needs rise with time, and the agent chooses when to sleep while its turns wait. The model decides what the agent says and does. The simulation decides how it feels when it says it.
