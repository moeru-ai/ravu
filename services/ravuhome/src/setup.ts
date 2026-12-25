import type { SetupCheck, SetupContext, SetupFiles } from '@ravu/setup'

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { log, text } from '@clack/prompts'
import { errorMessageFrom } from '@moeru/std/error'
import { createSetupContext } from '@ravu/setup'
import { writeSecret } from '@ravu/setup/home'
import { stringify } from 'smol-toml'

import { createRavuhomeClient } from './client'
import { readRavuhomeConfig, stripTrailingSlash } from './config'

export interface RavuhomeSetupOptions {
  force?: boolean
}

export const createRavuhomeSetupContext = (options: RavuhomeSetupOptions = {}): SetupContext<SetupFiles> => {
  const { directory, keys } = readRavuhomeConfig()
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

const directoryOf = (context?: SetupContext<SetupFiles>): string | undefined =>
  context?.home === undefined
    ? undefined
    : join(context.home.config, 'ravuhome')

const pingWith = async (url: string, token: string): Promise<string> => {
  const ping = await createRavuhomeClient({ baseUrl: url, token }).ping()
  return ping.version === undefined
    ? 'Home Assistant is reachable'
    : `Home Assistant ${ping.version}`
}

const split = (value: string): string[] => value.split(/[\s,]+/).filter(part => part !== '')

export const check = async (context?: SetupContext<SetupFiles>): Promise<SetupCheck> => {
  const { config, token } = readRavuhomeConfig(directoryOf(context))
  if (token === undefined)
    return { detail: 'HASS_TOKEN is not set', fix: 'run ravuhome setup', status: 'fail' }
  try {
    return { detail: await pingWith(config.url, token), status: 'pass' }
  }
  catch (error) {
    return {
      detail: errorMessageFrom(error) ?? String(error),
      fix: 'run ravuhome setup',
      status: 'fail',
    }
  }
}

export const step = async (context: SetupContext<SetupFiles>): Promise<void> => {
  const existing = readRavuhomeConfig(directoryOf(context))
  const directory = existing.directory
  const url = (await context.ask(text({
    ...context.terminal,
    defaultValue: existing.config.url,
    message: 'Home Assistant URL',
    // eslint-disable-next-line sonarjs/no-clear-text-protocols -- Home Assistant is commonly addressed over a local http address
    placeholder: 'http://homeassistant.local:8123',
    validate: (value) => {
      try {
        const parsed = new URL(value ?? '')
        return parsed.protocol === 'http:' || parsed.protocol === 'https:'
          ? undefined
          : 'An http or https address is needed.'
      }
      catch {
        return 'An http or https address is needed.'
      }
    },
  }))).trim()
  const cleanUrl = stripTrailingSlash(url)
  const token = await context.askSecret(
    'HASS_TOKEN',
    existing.token,
    'home assistant token',
    'Paste the Home Assistant token.',
    async value => pingWith(cleanUrl, value),
  )
  const domains = await context.ask(text({
    ...context.terminal,
    defaultValue: existing.config.watchDomains.join(', '),
    message: 'Watch domains, comma separated',
    placeholder: 'empty, so no domain is watched',
  }))
  const entities = await context.ask(text({
    ...context.terminal,
    defaultValue: existing.config.watchEntities.join(', '),
    message: 'Watch entities, comma separated',
    placeholder: 'empty, so no entity is watched',
  }))
  const configPath = join(directory, 'config.toml')
  const current: Record<string, unknown> = existsSync(configPath)
    ? Bun.TOML.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>
    : {}
  mkdirSync(directory, { recursive: true })
  writeFileSync(configPath, stringify({
    ...current,
    url: cleanUrl,
    watch_domains: split(domains),
    watch_entities: split(entities),
  }))
  writeSecret(join(directory, 'secrets.env'), 'HASS_TOKEN', token)
  const watchedDomains = split(domains)
  const watchedEntities = split(entities)
  const watched = [
    ...watchedDomains,
    ...watchedEntities,
  ]
  log.success(watched.length === 0
    ? 'ravuhome watches nothing until a domain or entity is listed.'
    : `ravuhome watches ${watched.join(', ')}.`, { output: context.terminal.output })
}
