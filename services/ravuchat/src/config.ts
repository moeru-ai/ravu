import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { env } from 'node:process'

import { readSecretsFile, resolveRavuHome } from '@ravu/setup/home'
import { z } from 'zod'

const platformSchema = z.strictObject({
  allow_servers: z.array(z.string()).default([]),
  allow_users: z.array(z.string()).default([]),
  owner_user_id: z.string().min(1).optional(),
}).transform(platform => ({
  allowServers: platform.allow_servers,
  allowUsers: platform.allow_users,
  ...(platform.owner_user_id !== undefined && { ownerUserId: platform.owner_user_id }),
}))

const configSchema = z.strictObject({
  platforms: z.record(z.string(), platformSchema).default({}),
  send_pacing_cap_ms: z.number().min(0).default(8000),
  send_pacing_ms_per_char: z.number().min(0).default(50),
  send_timeout_ms: z.number().min(100).default(30_000),
  send_typing_interval_ms: z.number().min(100).default(4000),
}).transform(file => ({
  platforms: file.platforms,
  sendPacingCapMs: file.send_pacing_cap_ms,
  sendPacingMsPerChar: file.send_pacing_ms_per_char,
  sendTimeoutMs: file.send_timeout_ms,
  sendTypingIntervalMs: file.send_typing_interval_ms,
}))

export type RavuchatAccess = RavuchatConfig['platforms']

export type RavuchatConfig = z.infer<typeof configSchema>

export const ownerMark = (access: RavuchatAccess, platform: string, senderId: string): string =>
  access[platform]?.ownerUserId === senderId
    ? ' owner'
    : ''

export interface RavuchatConfigFile {
  config: RavuchatConfig
  databasePath: string
  dataDirectory: string
  directory: string
  keys: Record<string, string | undefined>
}

export const readRavuchatConfig = (configuredDirectory?: string): RavuchatConfigFile => {
  const { config: configRoot, data: dataDirectory } = resolveRavuHome()
  const directory = configuredDirectory ?? join(configRoot, 'ravuchat')
  const configPath = join(directory, 'config.toml')
  const parsed = configSchema.safeParse(existsSync(configPath)
    ? Bun.TOML.parse(readFileSync(configPath, 'utf8'))
    : {})
  if (!parsed.success)
    throw new Error(`Invalid ravuchat config at ${configPath}:\n${z.prettifyError(parsed.error)}`)
  const databasePath = join(dataDirectory, 'ravuchat', 'state.db')
  mkdirSync(dirname(databasePath), { recursive: true })
  return {
    config: parsed.data,
    databasePath,
    dataDirectory,
    directory,
    keys: {
      ...env,
      ...readSecretsFile(join(directory, 'secrets.env')),
    },
  }
}
