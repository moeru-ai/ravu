#!/usr/bin/env bun
import process from 'node:process'

import { errorMessageFrom } from '@moeru/std/error'
import { runServiceCli } from '@ravu/setup/cli'

import skill from './skill.md' with { type: 'text' }

import { startRavuhome } from './server'
import { check, createRavuhomeSetupContext, step } from './setup'

const usage = `ravuhome [--stdio | --http [--port N] [--host H]] [--read-only]
ravuhome skills get
ravuhome setup [--force]
ravuhome doctor

Configuration:
  RAVU_HOME or RAVU_CONFIG_HOME sets the config and data directory.
  ravuhome reads ravuhome/config.toml and ravuhome/secrets.env under it.
  The key is HASS_TOKEN. The Home Assistant address is url in the config,
  or HASS_URL. They may also be environment variables.
  ravu setup ravuhome or ravuhome setup writes them.

HTTP:
  --http serves the MCP endpoint at /mcp on 127.0.0.1:3000 by default.
  --port and --host change the bind. HTTP has no authentication.

Read-only:
  --read-only leaves out call_service, so nothing can be changed in
  Home Assistant. read_only = true in the config does the same.`

const main = async (): Promise<void> => runServiceCli({
  check: async () => check(),
  context: createRavuhomeSetupContext,
  name: 'ravuhome',
  serve: startRavuhome,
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
  process.stderr.write(`ravuhome: ${errorMessageFrom(error) ?? String(error)}\n`)
  process.exit(1)
}
