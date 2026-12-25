import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { env } from 'node:process'

import { readSecretsFile, resolveRavuHome } from '@ravu/setup/home'
import { z } from 'zod'

// eslint-disable-next-line sonarjs/no-clear-text-protocols -- Home Assistant is commonly addressed over a local http address
export const DEFAULT_HASS_URL = 'http://homeassistant.local:8123'

const httpUrl = (value: string): boolean => {
  try {
    const protocol = new URL(value).protocol
    return protocol === 'http:' || protocol === 'https:'
  }
  catch {
    return false
  }
}

export const stripTrailingSlash = (value: string): string => {
  let result = value
  while (result.endsWith('/'))
    result = result.slice(0, -1)
  return result
}

const configSchema = z.strictObject({
  cooldown_ms: z.number().int().min(0).default(30_000),
  ignore_entities: z.array(z.string()).default([]),
  read_only: z.boolean().default(false),
  request_timeout_ms: z.number().int().min(100).default(15_000),
  url: z.url().refine(httpUrl, 'url must be an http or https address').optional(),
  watch_domains: z.array(z.string()).default([]),
  watch_entities: z.array(z.string()).default([]),
})

export interface RavuhomeConfig {
  cooldownMs: number
  ignoreEntities: string[]
  readOnly: boolean
  requestTimeoutMs: number
  url: string
  watchDomains: string[]
  watchEntities: string[]
}

export interface RavuhomeConfigFile {
  config: RavuhomeConfig
  databasePath: string
  directory: string
  keys: Record<string, string | undefined>
  token: string | undefined
}

const emptySecret = (value: string | undefined): string | undefined =>
  value === undefined || value === ''
    ? undefined
    : value

export const parseRavuhomeConfig = (
  value: unknown,
  keys: Record<string, string | undefined> = {},
): RavuhomeConfig => {
  const parsed = configSchema.safeParse(value)
  if (!parsed.success)
    throw new Error(`Invalid ravuhome config:\n${z.prettifyError(parsed.error)}`)
  const fromEnv = emptySecret(keys.HASS_URL)
  const url = stripTrailingSlash(parsed.data.url ?? fromEnv ?? DEFAULT_HASS_URL)
  if (!httpUrl(url))
    throw new Error(`Invalid ravuhome config: HASS_URL '${url}' must be an http or https address`)
  return {
    cooldownMs: parsed.data.cooldown_ms,
    ignoreEntities: parsed.data.ignore_entities,
    readOnly: parsed.data.read_only,
    requestTimeoutMs: parsed.data.request_timeout_ms,
    url,
    watchDomains: parsed.data.watch_domains,
    watchEntities: parsed.data.watch_entities,
  }
}

export const readRavuhomeConfig = (configuredDirectory?: string): RavuhomeConfigFile => {
  const { config: configRoot, data: dataDirectory } = resolveRavuHome()
  const directory = configuredDirectory ?? join(configRoot, 'ravuhome')
  const configPath = join(directory, 'config.toml')
  const keys: Record<string, string | undefined> = {
    ...env,
    ...readSecretsFile(join(directory, 'secrets.env')),
  }
  let config: RavuhomeConfig
  try {
    config = parseRavuhomeConfig(existsSync(configPath)
      ? Bun.TOML.parse(readFileSync(configPath, 'utf8'))
      : {}, keys)
  }
  catch (error) {
    const detail = error instanceof Error
      ? error.message
      : String(error)
    throw new Error(`Invalid ravuhome config at ${configPath}: ${detail}`)
  }
  const databasePath = join(dataDirectory, 'ravuhome', 'ravuhome.db')
  mkdirSync(dirname(databasePath), { recursive: true })
  return {
    config,
    databasePath,
    directory,
    keys,
    token: emptySecret(keys.HASS_TOKEN),
  }
}
