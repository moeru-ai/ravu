# Slack

Slack reaches it through the `ravuchat` plugin. The agent answers direct messages, and a mention in a channel. Every other channel message stays out of its sight.

## Create the app

This is a manual step. `ravu setup` does not do it.

1. Open [api.slack.com/apps](https://api.slack.com/apps), press **Create New App**, then **From scratch**. Name it after the character and pick your workspace.
2. On **Socket Mode**, turn Socket Mode on. Create an app-level token with the `connections:write` scope and copy it. This is `SLACK_APP_TOKEN`, and it starts with `xapp-`.
3. On **OAuth & Permissions**, add these bot token scopes: `app_mentions:read`, `channels:history`, `chat:write`, `files:write`, `groups:history`, `im:history`, `reactions:write`, `users:read`.
4. On **Event Subscriptions**, turn events on and subscribe to the bot events `app_mention` and `message.im`. Socket Mode needs no Request URL.
5. On **Install App**, install the app to the workspace and copy the Bot User OAuth Token. This is `SLACK_BOT_TOKEN`, and it starts with `xoxb-`.
6. Invite the bot to each channel where it answers a mention.

## Connect the agent

A first `ravu setup` asks where it talks. Choose Discord, Slack or Matrix, then tick Slack in the list of platforms. To add Slack later, run these two commands:

```sh
ravu plugin enable ravuchat
ravu setup ravuchat
```

Setup asks for the app token and the bot token, and checks the bot token with Slack. It then asks for three answers:

- The allowed users, as Slack user IDs, separated by commas.
- The allowed servers, as workspace IDs, separated by commas.
- Your own user ID, which makes you the owner.

Put your own ID in the owner field. The owner does not need to be in the allowed users, so leave that list empty if only you talk to the agent.

The keys go to `ravuchat/secrets.env` in the configuration directory, and the rest goes to `ravuchat/config.toml`:

```toml
[platforms.slack]
allow_servers = [ "T01234567" ]
allow_users = []
owner_user_id = "U01234567"
```

The workspace ID starts with `T`. In Slack, find it under the workspace name in **About**. A member's ID starts with `U`, and you can copy it from their profile.

## How it behaves

A direct message from an allowed person reaches it, and it answers in the same conversation.

A mention in a channel reaches it, and it answers in a thread on that message.

## Who can talk to the agent

The owner in `owner_user_id` can always send the agent a direct message. Everyone else must be in `allow_users`. A list that you leave out or leave empty adds nobody. Outside a direct message, each person, the owner included, must pass `allow_servers` too, which names workspace IDs. A direct message has no workspace entry to check, so `allow_servers` never drops one.

## Limits you will meet

- The bot answers only in channels it was invited to.
- After you change a scope or an event, install the app to the workspace again. Slack keeps the old permissions until you do.
- Socket Mode keeps one connection for the app. A second process with the same tokens takes messages away from it.
- While it is stopped, a mention in a channel is lost. A direct message is not: ravuchat remembers the last message of each conversation it has seen, reads the newest 50 messages of it on start, and delivers what it missed.
- Deleting `ravuchat/state.db` forgets the conversations it remembers, so a message that it missed during a stop does not arrive.
