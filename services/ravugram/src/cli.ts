#!/usr/bin/env bun
import process from 'node:process'

import { errorMessageFrom } from '@moeru/std/error'
import { runServiceCli } from '@ravu/setup/cli'

import skill from './skill.md' with { type: 'text' }

import { parseOwnerUserId } from './config'
import { startRavugram } from './server'
import { check, createRavugramSetupContext, step } from './setup'

const usage = `ravugram [--stdio | --http [--port N] [--host H]] [--read-only] [--token TOKEN] [--owner-id N]
ravugram skills get
ravugram setup [--force] [--token TOKEN] [--owner-id N]
ravugram doctor [--token TOKEN] [--owner-id N]

Telegram:
  TELEGRAM_BOT_TOKEN or --token is the bot token from @BotFather.
  RAVUGRAM_OWNER_USER_ID or --owner-id is the owner's Telegram user id.
  RAVUGRAM_HOME sets the config and data directory.
  ravugram setup writes both to secrets.env and config.toml.

HTTP:
  --http serves the MCP endpoint at /mcp on 127.0.0.1:3000 by default.
  --port and --host change the bind. HTTP has no authentication.

Read-only:
  --read-only registers snapshot, open, scroll, search, stickers (listing), boundaries (list) and view.
  It leaves out send, edit, unsend, erase_message, call and the sticker and boundary changes.`

interface Options {
  ownerId?: number
  token?: string
}

const parse = (values: Readonly<Record<string, string | undefined>>): Options => {
  const ownerId = values['owner-id'] === undefined
    ? undefined
    : parseOwnerUserId(values['owner-id'])
  if (values['owner-id'] !== undefined && ownerId === undefined)
    throw new Error('--owner-id must be a positive integer')
  return {
    ...(ownerId !== undefined && { ownerId }),
    ...(values.token !== undefined && { token: values.token }),
  }
}

const main = async (): Promise<void> => runServiceCli({
  check: async (context, options) => {
    const result = await check(context, options.ownerId)
    return result.status === 'fail' && result.fix === undefined
      ? { ...result, fix: 'run ravugram setup' }
      : result
  },
  context: createRavugramSetupContext,
  flags: ['owner-id', 'token'],
  name: 'ravugram',
  parse,
  serve: startRavugram,
  setup: async (context, options) => {
    await step(context, options.ownerId)
    return 'ravugram is set up.'
  },
  skill,
  skipSetup: options => options.token !== undefined || options.ownerId !== undefined,
  usage,
})

try {
  await main()
}
catch (error) {
  process.stderr.write(`ravugram: ${errorMessageFrom(error) ?? String(error)}\n`)
  process.exit(1)
}
