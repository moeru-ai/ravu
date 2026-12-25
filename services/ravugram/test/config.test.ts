import process from 'node:process'

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { stringify } from 'smol-toml'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const directories: string[] = []
const variables = [
  'RAVUGRAM_HOME',
  'RAVUGRAM_OWNER_USER_ID',
  'RAVU_HOME',
  'TELEGRAM_BOT_TOKEN',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
]

beforeEach(() => {
  variables.forEach(variable => delete process.env[variable])
})

afterEach(() => {
  variables.forEach(variable => delete process.env[variable])
  directories.splice(0).forEach(directory => rmSync(directory, { force: true, recursive: true }))
})

const makeDirectory = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'ravugram-config-'))
  directories.push(directory)
  return directory
}

const writeConfig = (directory: string, config: Record<string, unknown>): void => {
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'config.toml'), stringify(config))
}

const readConfig = async () => {
  vi.resetModules()
  const { readRavugramConfig } = await import('../src/config')
  return readRavugramConfig()
}

it('keeps both files in RAVUGRAM_HOME, which wins over RAVU_HOME even when empty', async () => {
  const ravugramHome = makeDirectory()
  const ravuHome = makeDirectory()
  writeConfig(ravugramHome, { owner_user_id: 1 })
  writeConfig(join(ravuHome, 'ravugram'), { owner_user_id: 2 })
  process.env.RAVUGRAM_HOME = ravugramHome
  process.env.RAVU_HOME = ravuHome

  expect(await readConfig()).toMatchObject({
    config: { ownerUserId: 1 },
    databasePath: join(ravugramHome, 'ravugram.db'),
  })

  process.env.RAVUGRAM_HOME = ''
  expect(await readConfig()).toMatchObject({
    config: { ownerUserId: 2 },
    databasePath: join(ravuHome, 'ravugram/ravugram.db'),
  })
})

it('uses the XDG config and data roots when both homes are unset', async () => {
  const configHome = makeDirectory()
  const dataHome = makeDirectory()
  writeConfig(join(configHome, 'ravu/ravugram'), { owner_user_id: 3 })
  process.env.XDG_CONFIG_HOME = configHome
  process.env.XDG_DATA_HOME = dataHome

  const result = await readConfig()

  expect(result).toMatchObject({
    config: { ownerUserId: 3 },
    databasePath: join(dataHome, 'ravu/ravugram/ravugram.db'),
  })
  expect(existsSync(dirname(result.databasePath))).toBe(true)
})

it('needs no config file, and lets the environment owner win over the file', async () => {
  const directory = makeDirectory()
  process.env.RAVUGRAM_HOME = directory
  process.env.RAVUGRAM_OWNER_USER_ID = '4'

  expect((await readConfig()).config).toMatchObject({
    apiRoot: 'https://api.telegram.org',
    ownerUserId: 4,
  })

  writeConfig(directory, { owner_user_id: 5 })
  expect((await readConfig()).config.ownerUserId).toBe(4)
})

it('runs from its own file when RAVU has no config', async () => {
  const ravugramHome = makeDirectory()
  const ravuHome = makeDirectory()
  writeConfig(ravugramHome, { api_root: 'https://telegram.example', owner_user_id: 6 })
  process.env.RAVUGRAM_HOME = ravugramHome
  process.env.RAVU_HOME = ravuHome

  expect((await readConfig()).config).toMatchObject({
    apiRoot: 'https://telegram.example',
    ownerUserId: 6,
  })
  expect(existsSync(join(ravuHome, 'config.toml'))).toBe(false)
})

it('falls back to the root secrets file for the token, below its own secrets file', async () => {
  const ravuHome = makeDirectory()
  writeConfig(join(ravuHome, 'ravugram'), { owner_user_id: 7 })
  writeFileSync(join(ravuHome, 'secrets.env'), 'TELEGRAM_BOT_TOKEN=root-token\n', { mode: 0o600 })
  process.env.RAVU_HOME = ravuHome

  expect((await readConfig()).token).toBe('root-token')

  writeFileSync(join(ravuHome, 'ravugram', 'secrets.env'), 'TELEGRAM_BOT_TOKEN=own-token\n', { mode: 0o600 })
  expect((await readConfig()).token).toBe('own-token')
})

it('rejects a malformed owner id in the environment instead of truncating it', async () => {
  const directory = makeDirectory()
  process.env.RAVUGRAM_HOME = directory
  process.env.RAVUGRAM_OWNER_USER_ID = '4abc'

  await expect(readConfig()).rejects.toThrow('RAVUGRAM_OWNER_USER_ID must be a positive integer')
})

it('rejects an owner id in the file that is not a positive integer', async () => {
  const directory = makeDirectory()
  process.env.RAVUGRAM_HOME = directory

  for (const owner of [0, -1, 1.5]) {
    writeConfig(directory, { owner_user_id: owner })
    await expect(readConfig()).rejects.toThrow('Invalid ravugram config')
  }
})
