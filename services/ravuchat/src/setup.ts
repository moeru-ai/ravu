import type { SetupCheck, SetupContext, SetupFiles } from '@ravu/setup'

import process from 'node:process'

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { log, multiselect, text } from '@clack/prompts'
import { errorMessageFrom } from '@moeru/std/error'
import { createSetupContext } from '@ravu/setup'
import { writeSecret } from '@ravu/setup/home'
import { stringify } from 'smol-toml'

import { readRavuchatConfig } from './config'
import { PLATFORM_KEYS } from './platforms'

export interface RavuchatSetupOptions {
  force?: boolean
}

export const createRavuchatSetupContext = (options: RavuchatSetupOptions = {}): SetupContext<SetupFiles> => {
  const { directory, keys } = readRavuchatConfig()
  const configPath = join(directory, 'config.toml')
  const readConfig = (): Record<string, unknown> => existsSync(configPath)
    ? Bun.TOML.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>
    : {}
  const config: SetupFiles = {
    environment: keys,
    set: (values) => {
      mkdirSync(directory, { recursive: true })
      writeFileSync(configPath, stringify({
        ...readConfig(),
        ...values,
      }))
    },
    setSecret: (name, value) => writeSecret(join(directory, 'secrets.env'), name, value),
  }
  return createSetupContext({
    config,
    force: options.force,
  })
}

const PLATFORMS = ['discord', 'slack', 'matrix'] as const

type Platform = typeof PLATFORMS[number]

const secret = (keys: Record<string, string | undefined>, name: string): string | undefined => {
  const value = keys[name]
  return value === undefined || value === ''
    ? undefined
    : value
}

const verify = async (name: Platform, keys: Record<string, string | undefined>): Promise<string> => {
  if (name === 'discord') {
    const base = process.env.DISCORD_API_URL ?? 'https://discord.com/api/v10'
    const response = await fetch(`${base}/users/@me`, {
      headers: { Authorization: `Bot ${secret(keys, 'DISCORD_BOT_TOKEN')}` },
      signal: AbortSignal.timeout(15_000),
    })
    const body = await response.json() as { global_name?: string, message?: string, username?: string }
    if (!response.ok)
      throw new Error(body.message ?? `Discord returned ${response.status}`)
    return body.username === undefined
      ? 'the bot token works'
      : `@${body.global_name ?? body.username}`
  }
  if (name === 'slack') {
    const base = process.env.SLACK_API_URL ?? 'https://slack.com/api/'
    const response = await fetch(`${base}auth.test`, {
      headers: { Authorization: `Bearer ${secret(keys, 'SLACK_BOT_TOKEN')}` },
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
    })
    const body = await response.json() as { error?: string, ok?: boolean, user?: string }
    if (body.ok !== true)
      throw new Error(body.error ?? `Slack returned ${response.status}`)
    return body.user === undefined
      ? 'the bot token works'
      : `@${body.user}`
  }
  const response = await fetch(`${secret(keys, 'MATRIX_BASE_URL')}/_matrix/client/v3/account/whoami`, {
    headers: { Authorization: `Bearer ${secret(keys, 'MATRIX_ACCESS_TOKEN')}` },
    signal: AbortSignal.timeout(15_000),
  })
  const body = await response.json() as { errcode?: string, error?: string, user_id?: string }
  if (!response.ok)
    throw new Error(body.error ?? body.errcode ?? `Matrix returned ${response.status}`)
  return body.user_id === undefined
    ? 'the access token works'
    : body.user_id
}

const missingKeys = (name: Platform, keys: Record<string, string | undefined>): string[] =>
  PLATFORM_KEYS[name].filter(key => secret(keys, key) === undefined)

export const check = async (context?: SetupContext<SetupFiles>): Promise<SetupCheck> => {
  const { config, keys } = readRavuchatConfig(context?.home === undefined
    ? undefined
    : join(context.home.config, 'ravuchat'))
  const names = Object.keys(config.platforms)
  if (names.length === 0)
    return { detail: 'no platform is configured', fix: 'run ravuchat setup', status: 'fail' }
  const lines: string[] = []
  let failed = false
  for (const name of names) {
    if (!PLATFORMS.includes(name as Platform)) {
      lines.push(`${name}: unknown platform`)
      failed = true
      continue
    }
    const platform = name as Platform
    const missing = missingKeys(platform, keys)
    if (missing.length > 0) {
      lines.push(`${platform}: ${missing.join(', ')} is not set`)
      failed = true
      continue
    }
    try {
      lines.push(`${platform}: ${await verify(platform, keys)}`)
    }
    catch (error) {
      lines.push(`${platform}: ${errorMessageFrom(error) ?? String(error)}`)
      failed = true
    }
  }
  const detail = lines.join('; ')
  return failed
    ? { detail, fix: 'run ravuchat setup', status: 'fail' }
    : { detail, status: 'pass' }
}

const askValue = async (context: SetupContext<SetupFiles>, name: Platform, key: string, keys: Record<string, string | undefined>): Promise<string> => {
  if (key === 'MATRIX_BASE_URL') {
    return context.ask(text({
      ...context.terminal,
      defaultValue: keys[key],
      message: 'Matrix homeserver',
      placeholder: 'https://matrix.example.org',
      validate: (value) => {
        try {
          const url = new URL(value ?? '')
          return url.protocol === 'http:' || url.protocol === 'https:'
            ? undefined
            : 'An http or https address is needed.'
        }
        catch {
          return 'An http or https address is needed.'
        }
      },
    }))
  }
  const labels: Record<string, string> = {
    DISCORD_APPLICATION_ID: 'Discord application id',
    DISCORD_BOT_TOKEN: 'Discord bot token',
    MATRIX_ACCESS_TOKEN: 'Matrix access token',
    SLACK_APP_TOKEN: 'Slack app token',
    SLACK_BOT_TOKEN: 'Slack bot token',
  }
  const verifies = key === 'DISCORD_BOT_TOKEN' || key === 'MATRIX_ACCESS_TOKEN' || key === 'SLACK_BOT_TOKEN'
  return context.askSecret(labels[key] ?? key, keys[key], key.toLowerCase().replaceAll('_', ' '), `Paste the ${labels[key] ?? key}.`, async (value) => {
    if (!verifies)
      return 'Saved.'
    return verify(name, { ...keys, [key]: value })
  })
}

const split = (value: string): string[] => value.split(/[\s,]+/).filter(part => part !== '')

export const step = async (context: SetupContext<SetupFiles>): Promise<void> => {
  const existing = readRavuchatConfig(context.home === undefined
    ? undefined
    : join(context.home.config, 'ravuchat'))
  const directory = existing.directory
  const chosen = await context.ask(multiselect({
    ...context.terminal,
    initialValues: Object.keys(existing.config.platforms).filter(name => PLATFORMS.includes(name as Platform)),
    message: 'Platforms',
    options: [
      { label: 'Discord', value: 'discord' },
      { label: 'Slack', value: 'slack' },
      { label: 'Matrix', value: 'matrix' },
    ],
    required: false,
  })) as Platform[]
  const keys = { ...context.config.environment }
  const platforms: Record<string, { allow_servers: string[], allow_users: string[], owner_user_id?: string }> = {}
  for (const name of chosen) {
    const current = existing.config.platforms[name] ?? { allowServers: [], allowUsers: [] }
    for (const key of PLATFORM_KEYS[name])
      keys[key] = await askValue(context, name, key, keys)
    const users = await context.ask(text({
      ...context.terminal,
      defaultValue: current.allowUsers.join(', '),
      message: `${name} allowed users, comma separated`,
      placeholder: 'empty, so only the owner reaches it',
    }))
    const servers = await context.ask(text({
      ...context.terminal,
      defaultValue: current.allowServers.join(', '),
      message: `${name} allowed servers or rooms, comma separated`,
      placeholder: 'empty, so no channel reaches it yet',
    }))
    const owner = await context.ask(text({
      ...context.terminal,
      defaultValue: current.ownerUserId,
      message: `${name} owner user id`,
      placeholder: 'empty, so nobody there is the owner',
    }))
    platforms[name] = {
      allow_servers: split(servers),
      allow_users: split(users),
      ...(owner.trim() !== '' && {
        owner_user_id: owner.trim(),
      }),
    }
    for (const key of PLATFORM_KEYS[name]) {
      const value = secret(keys, key)
      if (value !== undefined)
        writeSecret(join(directory, 'secrets.env'), key, value)
    }
  }
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'config.toml'), stringify({ platforms }))
  log.success(chosen.length === 0
    ? 'ravuchat has no platform to run.'
    : `ravuchat runs ${chosen.join(', ')}.`, { output: context.terminal.output })
}
