# Discord

Discord reaches it through the `ravuchat` plugin. The agent answers direct messages, and a mention in a server channel. Every other channel message stays out of its sight.

## Create the application

This is a manual step. `ravu setup` does not do it.

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and press **New Application**. Name it after the character.
2. On **General Information**, copy the **Application ID**.
3. On **Bot**, press **Reset Token** and copy the token. Under Privileged Gateway Intents, turn on **Message Content Intent**. It asks Discord for this intent, so Discord refuses its connection while it is off.
4. On **OAuth2** then **URL Generator**, select the `bot` scope and these permissions: Send Messages, Send Messages in Threads, Create Public Threads, Manage Threads, Read Message History, Add Reactions, Attach Files. Open the generated URL and add the bot to your server.
5. Leave the **Interactions Endpoint URL** empty. The agent reads Discord's gateway and answers no webhook.

## Connect the agent

A first `ravu setup` asks where it talks. Choose Discord, Slack or Matrix, then tick Discord in the list of platforms. To add Discord later, run these two commands:

```sh
ravu plugin enable ravuchat
ravu setup ravuchat
```

Setup asks for the application ID and the bot token, and checks the token with Discord. It then asks for three answers:

- The allowed users, as Discord user IDs, separated by commas.
- The allowed servers, as guild IDs, separated by commas.
- Your own user ID, which makes you the owner.

Put your own ID in the owner field. The owner does not need to be in the allowed users, so leave that list empty if only you talk to the agent.

The keys go to `ravuchat/secrets.env` in the configuration directory, and the rest goes to `ravuchat/config.toml`:

```toml
[platforms.discord]
allow_servers = [ "987654321098765432" ]
allow_users = []
owner_user_id = "123456789012345678"
```

To copy IDs, turn on Developer Mode in Discord's appearance settings, then right-click a user, a server or a channel and press **Copy ID**.

## How it behaves

A direct message from an allowed person reaches it, and it answers in the same conversation.

A mention in a channel reaches it, and it answers in a thread on that message. Its answer needs a new thread, so the bot needs the thread permissions above in that server.

## Who can talk to the agent

The owner in `owner_user_id` can always send the agent a direct message. Everyone else must be in `allow_users`. A list that you leave out or leave empty adds nobody. Outside a direct message, each person, the owner included, must pass `allow_servers` too, which names guild IDs. A direct message has no server, so `allow_servers` never drops one.

## Limits you will meet

- Discord accepts at most 2,000 characters in one message. `send` splits longer text into multiple messages automatically, and `edit` refuses text over the limit instead of cutting it off.
- The bot reads only channels it can see. Give it the permissions above in each server where it answers.
- While it is stopped, a mention in a channel is lost. A direct message is not: ravuchat remembers the last message of each conversation it has seen, reads the newest 50 messages of it on start, and delivers what it missed.
- Deleting `ravuchat/state.db` forgets the conversations it remembers, so a message that it missed during a stop does not arrive.
