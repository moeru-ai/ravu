import type { SetupConfig, SetupContext } from '@ravu/setup'

import process from 'node:process'

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { resolveRavuHome } from '@ravu/setup/home'
import { expect, it, vi } from 'vitest'

import { step } from '../src/setup'
import { makeDirectory, removeDirectory } from './helpers'

vi.mock('@clack/prompts', () => ({
  log: {
    error: () => {},
    info: () => {},
    success: () => {},
  },
  multiselect: (options: unknown) => options,
  text: (options: unknown) => options,
}))

const run = async (answers: unknown[]) => {
  const directory = makeDirectory()
  const previous = process.env.RAVU_HOME
  process.env.RAVU_HOME = directory
  const set = vi.fn()
  const setSecret = vi.fn()
  const config: SetupConfig = {
    environment: {
      DISCORD_APPLICATION_ID: 'app-1',
      DISCORD_BOT_TOKEN: 'token-1',
    },
    options: () => ({}),
    set,
    setEnabled: () => {},
    setOptions: () => {},
    setSecret,
  }
  const context = {
    ask: async () => answers.shift(),
    askSecret: async (_label, existing) => existing ?? 'secret',
    config,
    connect: async () => {},
    flags: {},
    force: true,
    home: resolveRavuHome(),
    terminal: {},
    withSpinner: async (_message, work) => work(() => {}),
  } as SetupContext

  try {
    await step(context)
    const ravuchatDirectory = join(directory, 'ravuchat')
    const written = Bun.TOML.parse(readFileSync(join(ravuchatDirectory, 'config.toml'), 'utf8')) as Record<string, unknown>
    const secrets = Object.fromEntries(readFileSync(join(ravuchatDirectory, 'secrets.env'), 'utf8')
      .trim()
      .split('\n')
      .map(line => line.split('=') as [string, string]))
    return {
      rootConfigExists: existsSync(join(directory, 'config.toml')),
      secrets,
      set,
      setSecret,
      written,
    }
  }
  finally {
    if (previous === undefined)
      delete process.env.RAVU_HOME
    else
      process.env.RAVU_HOME = previous
    removeDirectory(directory)
  }
}

it('writes its answers to the ravuchat files under the home, not through the context config', async () => {
  const { rootConfigExists, secrets, set, setSecret, written } = await run([
    ['discord'],
    'u1',
    'guild-1',
    'u2',
  ])

  expect(set).not.toHaveBeenCalled()
  expect(setSecret).not.toHaveBeenCalled()
  expect(rootConfigExists).toBe(false)
  expect(written).toEqual({
    platforms: {
      discord: {
        allow_servers: ['guild-1'],
        allow_users: ['u1'],
        owner_user_id: 'u2',
      },
    },
  })
  expect(secrets).toEqual({
    DISCORD_APPLICATION_ID: 'app-1',
    DISCORD_BOT_TOKEN: 'token-1',
  })
})

it('leaves the owner out when the answer is empty', async () => {
  const { written } = await run([
    ['discord'],
    'u1',
    'guild-1',
    '',
  ])

  expect(written).toEqual({
    platforms: {
      discord: {
        allow_servers: ['guild-1'],
        allow_users: ['u1'],
      },
    },
  })
})
