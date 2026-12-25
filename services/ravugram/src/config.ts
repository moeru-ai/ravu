import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { env } from 'node:process'

import { expandVariables, readSecretsFile } from '@ravu/setup'
import { resolveRavuHome } from '@ravu/setup/home'
import { z } from 'zod'

const configSchema = z.strictObject({
  allow_group_ids: z.array(z.number().int()).default([]),
  allow_group_members: z.boolean().default(false),
  allow_user_ids: z.array(z.number().int()).optional(),
  api_root: z.string().default('https://api.telegram.org'),
  block_user_ids: z.array(z.number().int()).default([]),
  chat_idle_close_ms: z.number().default(600_000),
  group_ping_names: z.array(z.string()).default([]),
  owner_user_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  poll_interval_ms: z.number().default(200),
  quiet_window_cap_ms: z.number().default(8000),
  quiet_window_ms: z.number().default(2000),
  send_pacing_cap_ms: z.number().default(8000),
  send_pacing_ms_per_char: z.number().default(50),
  send_timeout_ms: z.number().default(30_000),
  send_typing_interval_ms: z.number().default(4000),
  sticker_sets: z.array(z.string()).default([]),
  stranger_pings_per_minute: z.number().int().min(1).default(3),
}).transform(file => ({
  allowGroupIds: file.allow_group_ids,
  allowGroupMembers: file.allow_group_members,
  ...(file.allow_user_ids !== undefined && { allowUserIds: file.allow_user_ids }),
  apiRoot: file.api_root,
  blockUserIds: file.block_user_ids,
  chatIdleCloseMs: file.chat_idle_close_ms,
  groupPingNames: file.group_ping_names,
  ownerUserId: file.owner_user_id,
  pollIntervalMs: file.poll_interval_ms,
  quietWindowCapMs: file.quiet_window_cap_ms,
  quietWindowMs: file.quiet_window_ms,
  sendPacingCapMs: file.send_pacing_cap_ms,
  sendPacingMsPerChar: file.send_pacing_ms_per_char,
  sendTimeoutMs: file.send_timeout_ms,
  sendTypingIntervalMs: file.send_typing_interval_ms,
  stickerSets: file.sticker_sets,
  strangerPingsPerMinute: file.stranger_pings_per_minute,
}))

export type RavugramConfig = z.infer<typeof configSchema> & { ownerUserId: number }

const variableIn = (variables: Record<string, string | undefined>) => (name: string): string => {
  const found = variables[name]
  if (found === undefined)
    throw new Error(`Missing environment variable ${name}`)
  return found
}

export interface RavugramConfigOverrides {
  ownerId?: number
  token?: string
}

export const parseOwnerUserId = (value: unknown): number | undefined => {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0
      ? value
      : undefined
  }
  if (typeof value !== 'string' || !/^\d+$/.test(value))
    return undefined
  const parsed = Number.parseInt(value, 10)
  return Number.isSafeInteger(parsed) && parsed > 0
    ? parsed
    : undefined
}

const configuredHome = (): string | undefined => env.RAVUGRAM_HOME === undefined || env.RAVUGRAM_HOME === ''
  ? undefined
  : resolve(env.RAVUGRAM_HOME)

export const ravugramDirectories = (): { config: string, data: string } => {
  const home = configuredHome()
  const ravu = resolveRavuHome()
  return {
    config: home ?? join(ravu.config, 'ravugram'),
    data: home ?? join(ravu.data, 'ravugram'),
  }
}

export const readRavugramConfig = (overrides: RavugramConfigOverrides = {}): { config: RavugramConfig, databasePath: string, token: string | undefined } => {
  const directories = ravugramDirectories()
  const directory = directories.config
  const configPath = join(directory, 'config.toml')
  const databasePath = join(directories.data, 'ravugram.db')
  const rootSecrets = configuredHome() === undefined
    ? readSecretsFile(join(resolveRavuHome().config, 'secrets.env'))
    : {}
  const variables = {
    ...rootSecrets,
    ...env,
    ...readSecretsFile(join(directory, 'secrets.env')),
  }
  const parsed = configSchema.safeParse(expandVariables(existsSync(configPath)
    ? Bun.TOML.parse(readFileSync(configPath, 'utf8'))
    : {}, variableIn(variables)))
  if (!parsed.success)
    throw new Error(`Invalid ravugram config at ${configPath}:\n${z.prettifyError(parsed.error)}`)
  const token = overrides.token ?? variables.TELEGRAM_BOT_TOKEN
  const fromEnvironment = env.RAVUGRAM_OWNER_USER_ID === undefined
    ? undefined
    : parseOwnerUserId(env.RAVUGRAM_OWNER_USER_ID)
  if (env.RAVUGRAM_OWNER_USER_ID !== undefined && fromEnvironment === undefined)
    throw new Error('RAVUGRAM_OWNER_USER_ID must be a positive integer')
  const ownerUserId = overrides.ownerId ?? fromEnvironment ?? parsed.data.ownerUserId
  if (ownerUserId === undefined)
    throw new Error(`ravugram needs an owner: pass --owner-id, set RAVUGRAM_OWNER_USER_ID, or put owner_user_id in ${configPath}`)
  mkdirSync(dirname(databasePath), { recursive: true })
  return {
    config: {
      ...parsed.data,
      ownerUserId,
    },
    databasePath,
    token,
  }
}
