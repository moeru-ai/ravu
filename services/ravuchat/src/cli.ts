#!/usr/bin/env bun
import process from 'node:process'

import { errorMessageFrom } from '@moeru/std/error'
import { runServiceCli } from '@ravu/setup/cli'

import skill from './skill.md' with { type: 'text' }

import { startRavuchat } from './server'
import { check, createRavuchatSetupContext, step } from './setup'

const usage = `ravuchat [--stdio | --http [--port N] [--host H]] [--read-only]
ravuchat skills get
ravuchat setup [--force]
ravuchat doctor

Configuration:
  RAVU_HOME or RAVU_CONFIG_HOME sets the config and data directory.
  ravuchat reads ravuchat/config.toml and ravuchat/secrets.env under it.
  The keys are DISCORD_APPLICATION_ID, DISCORD_BOT_TOKEN, SLACK_APP_TOKEN,
  SLACK_BOT_TOKEN, MATRIX_BASE_URL and MATRIX_ACCESS_TOKEN. They may also be
  environment variables. ravu setup ravuchat or ravuchat setup writes them.

HTTP:
  --http serves the MCP endpoint at /mcp on 127.0.0.1:3000 by default.
  --port and --host change the bind. HTTP has no authentication.

Read-only:
  --read-only registers history only. It leaves out send, edit, unsend, react and erase_message.

Restart:
  ravuchat keeps Chat SDK's state in ravuchat/state.db under the data
  directory. Matrix resumes from its sync token, so it delivers a direct
  message or mention sent while ravuchat was down. Discord and Slack keep no
  such token: ravuchat reads the newest 50 messages of each direct message it
  has seen before and delivers the ones after the last it saw. A mention in a
  channel, a direct message from someone it has never heard, and anything
  older than that page stay lost.`

const main = async (): Promise<void> => runServiceCli({
  check: async () => check(),
  context: createRavuchatSetupContext,
  name: 'ravuchat',
  serve: startRavuchat,
  setup: async (context) => {
    await step(context)
  },
  skill,
  usage,
})

try {
  await main()
}
catch (error) {
  process.stderr.write(`ravuchat: ${errorMessageFrom(error) ?? String(error)}\n`)
  process.exit(1)
}
