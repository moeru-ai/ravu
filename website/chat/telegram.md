# Telegram

Telegram reaches it through the `telegram` plugin. The agent reads and searches chats, sends stickers and reactions, and answers in a group only when someone calls it.

## Create the bot

1. Open [@BotFather](https://t.me/BotFather) in Telegram and send `/newbot`.
2. Answer the two questions: a display name for the bot, then a username that ends in `bot`.
3. Copy the token that BotFather returns. The token is the password of the bot, so keep it private.

## Connect the agent

Run setup and choose Telegram. A first setup already offers it, and `ravu setup telegram` repeats this step alone:

```sh
ravu setup
```

Setup asks for the token and checks it with Telegram, which names the bot it reached. It saves the token in `ravugram/secrets.env` in the configuration directory, at mode 600.

Setup then asks you to send the bot any message. It prints the account it saw, and asks you to confirm that this account is the owner. Your Telegram user ID is written to `ravugram/config.toml` as `owner_user_id`.

If it is not running yet, start RAVU. On Telegram it answers the message that you sent during setup, because Telegram keeps an undelivered message for about a day.

## How it behaves

In a private chat, every message from an allowed person reaches it. The agent decides whether to answer.

In a group it is quiet. Only a ping reaches it:

- an @mention of its bot account;
- a reply to one of its messages;
- one of the names in `group_ping_names`, when you add any to `ravugram/config.toml`.

Every other message in the group is stored and raises that group's unread count. The agent reads it when it opens the group. If you want it to see new messages there without a ping, ask the agent to follow the group.

It stays in groups that the owner allows and leaves any other group. Add each group to `ravugram/config.toml`:

```toml
allow_group_ids = [ -1001234567890 ]
group_ping_names = [ "Koi" ]
```

Add one id for each group, and one name for each way that people call it.

A ping from a stranger wakes it at most three times a minute by default. Set `stranger_pings_per_minute` to change that.

## Who can talk to the agent

The owner always reaches it. The owner's configuration decides who else does:

- `allow_user_ids` limits it to that list, and a person on it can write to the agent in any chat.
- `block_user_ids` always keeps a person out.
- `allow_group_members` lets every member of an allowed group write to the agent there and in a private chat.
- With neither list, only the owner reaches it. With only `block_user_ids`, everyone else reaches it.

A person must pass these rules before any of its own limits apply. Its own muted chats, followed groups and blocked accounts survive a restart, and they never override the owner's lists.

## Limits you will meet

- Telegram accepts a file of at most 50 MB. A larger file fails with an error that names the limit.
- One program can poll one bot token. Stop any other program that uses the token, such as an old gateway, before it starts.
- Its record begins when the plugin first starts. Opening a chat stops at the start of that record, and anything older is missing.
- Telegram keeps an undelivered message for about a day. A message older than that is lost while it is stopped.

The other settings, such as `poll_interval_ms` and `send_pacing_ms_per_char`, are in the same `ravugram/config.toml`.
