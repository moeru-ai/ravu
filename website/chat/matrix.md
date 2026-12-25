# Matrix

Matrix reaches it through the `ravuchat` plugin. The agent answers direct messages, and a mention in a room. Every other room message stays out of its sight.

## Create the bot account

Matrix has no application to register. Use an account on your homeserver.

1. Create the account on your homeserver, for example `@ravu:example.org`.
2. Log in once to get an access token:

   ```sh
   curl -X POST https://matrix.example.org/_matrix/client/v3/login \
     -H 'content-type: application/json' \
     -d '{"type":"m.login.password","identifier":{"type":"m.id.user","user":"ravu"},"password":"..."}'
   ```

3. Copy the `access_token` from the answer.

## Connect the agent

A first `ravu setup` asks where it talks. Choose Discord, Slack or Matrix, then tick Matrix in the list of platforms. To add Matrix later, run these two commands:

```sh
ravu plugin enable ravuchat
ravu setup ravuchat
```

Setup asks for the homeserver and the access token, and checks the token with the homeserver. It then asks for three answers:

- The allowed users, as full user IDs, separated by commas.
- The allowed servers, as room IDs, separated by commas.
- Your own user ID, which makes you the owner.

Put your own ID in the owner field. The owner does not need to be in the allowed users, so leave that list empty if only you talk to the agent.

The homeserver and the token go to `ravuchat/secrets.env`. The rest goes to `ravuchat/config.toml`:

```toml
[platforms.matrix]
allow_servers = [ "!abcdef:example.org" ]
allow_users = []
owner_user_id = "@ada:example.org"
```

Setup asks for neither `MATRIX_USER_ID` nor `MATRIX_BOT_USERNAME`. If you want them, add them to the same `ravuchat/secrets.env` that setup writes. `MATRIX_USER_ID` is the account's full user ID, and `MATRIX_BOT_USERNAME` is the name it answers to in a room.

## How it behaves

Chat SDK cannot say whether a Matrix room is a direct message, so ravuchat takes a room with exactly two people as one. A message in that room reaches it without a mention.

A room with more people reaches it only when someone mentions it.

ravuchat does not join rooms on its own. Invite the account to each room where it answers, then accept the invitation from a client signed in as the bot.

## Who can talk to the agent

The owner in `owner_user_id` can always send the agent a direct message. Everyone else must be in `allow_users`. A list that you leave out or leave empty adds nobody. Outside a direct message, each person, the owner included, must pass `allow_servers` too, which names room IDs. A direct message has no room entry to check, so `allow_servers` never drops one.

## Limits you will meet

- The agent answers only in rooms that the account has joined.
- While it is stopped, Matrix keeps its place. It resumes from its sync token, so every message that the homeserver still holds for it arrives as it starts again.
- Deleting `ravuchat/state.db` forgets the sync token, so the messages it missed while it was stopped do not arrive.
- A homeserver that limits history can drop what it missed while it was down.
