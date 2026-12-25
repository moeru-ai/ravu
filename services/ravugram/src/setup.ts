import type { SetupCheck, SetupContext, SetupFiles } from '@ravu/setup'

import process from 'node:process'

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { confirm, log } from '@clack/prompts'
import { errorMessageFrom } from '@moeru/std/error'
import { createSetupContext, readSecretsFile, writeSecret } from '@ravu/setup'
import { stringify } from 'smol-toml'

import { parseOwnerUserId, ravugramDirectories } from './config'

const TOKEN = 'TELEGRAM_BOT_TOKEN'

const configPathOf = (directory: string): string => join(directory, 'config.toml')

const readConfig = (directory: string): Record<string, unknown> => {
  const path = configPathOf(directory)
  return existsSync(path)
    ? Bun.TOML.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    : {}
}

const saveConfig = (directory: string, keys: Record<string, unknown>): void => {
  const path = configPathOf(directory)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, stringify({
    ...readConfig(directory),
    ...keys,
  }))
}

export const writeTelegramOwner = (directory: string, ownerId: number): void => saveConfig(directory, { owner_user_id: ownerId })

export const writeTelegramToken = (directory: string, token: string): void => {
  writeSecret(join(directory, 'secrets.env'), TOKEN, token)
}

export interface RavugramSetupOptions {
  force?: boolean
  token?: string
}

export const createRavugramSetupContext = (options: RavugramSetupOptions = {}): SetupContext<SetupFiles> => {
  const { config: directory } = ravugramDirectories()
  const secretsPath = join(directory, 'secrets.env')
  const config: SetupFiles = {
    environment: {
      ...process.env,
      ...readSecretsFile(secretsPath),
      ...(options.token !== undefined && { TELEGRAM_BOT_TOKEN: options.token }),
    },
    set: keys => saveConfig(directory, keys),
    setSecret: (name, value) => writeSecret(secretsPath, name, value),
  }
  return createSetupContext({
    config,
    force: options.force,
  })
}

interface Owner {
  id: number
  name: string
}

interface OwnerMessage {
  offset: number
  owner: Owner
}

interface TelegramUpdate {
  message?: {
    from?: { first_name?: string, id?: number, is_bot?: boolean, username?: string }
  }
  update_id: number
}

const telegram = async <T>(apiRoot: string, token: string, method: string, query = ''): Promise<T> => {
  const response = await fetch(`${apiRoot}/bot${token}/${method}${query}`, {
    signal: AbortSignal.timeout(35_000),
  })
  const body = await response.json() as { description?: string, ok?: boolean, result?: T }
  if (!response.ok || body.ok !== true)
    throw new Error(body.description ?? `Telegram returned ${response.status}`)
  return body.result as T
}

const configDirectoryOf = (context: SetupContext<SetupFiles>): string =>
  context.home === undefined
    ? ravugramDirectories().config
    : join(context.home.config, 'ravugram')

const apiRootOf = (directory: string): string => {
  const { api_root } = readConfig(directory)
  return typeof api_root === 'string'
    ? api_root
    : 'https://api.telegram.org'
}

const ownerOf = (directory: string): number | undefined => parseOwnerUserId(process.env.RAVUGRAM_OWNER_USER_ID) ?? parseOwnerUserId(readConfig(directory).owner_user_id)

const waitForOwner = async (apiRoot: string, token: string, start?: number): Promise<OwnerMessage> => {
  let offset = start
  for (;;) {
    const query = offset === undefined
      ? '?timeout=0'
      : `?timeout=0&offset=${offset}`
    const updates = await telegram<TelegramUpdate[]>(apiRoot, token, 'getUpdates', query)
    for (const update of updates) {
      offset = update.update_id + 1
      const sender = update.message?.from
      if (sender?.id === undefined || sender.is_bot === true)
        continue
      const handle = sender.username === undefined || sender.username === ''
        ? ''
        : ` (@${sender.username})`
      return {
        offset,
        owner: { id: sender.id, name: `${sender.first_name ?? 'they'}${handle}` },
      }
    }
    await Bun.sleep(500)
  }
}

const askToken = async (context: SetupContext<SetupFiles>, apiRoot: string, existing: string | undefined): Promise<string> => {
  log.info('Create a bot with @BotFather in Telegram, then paste its token.', { output: context.terminal.output })
  return context.askSecret('Bot token', existing, 'token', 'Paste the token from @BotFather.', async (value) => {
    const me = await telegram<{ username?: string }>(apiRoot, value, 'getMe')
    return me.username === undefined
      ? 'The token works.'
      : `The bot is @${me.username}.`
  })
}

const askOwner = async (context: SetupContext<SetupFiles>, apiRoot: string, token: string, existing: number | undefined): Promise<number> => {
  const keep = existing !== undefined && await context.ask(confirm({
    ...context.terminal,
    initialValue: true,
    message: `Keep the owner ${existing}`,
  }))
  if (keep)
    return existing
  let offset: number | undefined
  for (;;) {
    log.info('Send this bot any message now.', { output: context.terminal.output })
    const message = await waitForOwner(apiRoot, token, offset)
    offset = message.offset
    log.info(`That is ${message.owner.name}.`, { output: context.terminal.output })
    const confirmed = await context.ask(confirm({
      ...context.terminal,
      initialValue: true,
      message: 'Make them the owner',
    }))
    if (confirmed)
      return message.owner.id
  }
}

export const check = async (context: SetupContext<SetupFiles>, ownerId?: number): Promise<SetupCheck> => {
  const directory = configDirectoryOf(context)
  const token = context.config.environment[TOKEN]
  if (token === undefined || token === '')
    return { detail: `${TOKEN} is not set`, fix: `put ${TOKEN} in the environment or in secrets.env`, status: 'fail' }
  if ((ownerId ?? ownerOf(directory)) === undefined)
    return { detail: 'no owner is set', status: 'fail' }
  try {
    const me = await telegram<{ username?: string }>(apiRootOf(directory), token, 'getMe')
    return {
      detail: me.username === undefined
        ? 'getMe succeeded'
        : `@${me.username}`,
      status: 'pass',
    }
  }
  catch (error) {
    return {
      detail: errorMessageFrom(error) ?? String(error),
      status: 'fail',
    }
  }
}

export const step = async (context: SetupContext<SetupFiles>, ownerFlag?: number): Promise<void> => {
  const directory = configDirectoryOf(context)
  const apiRoot = apiRootOf(directory)
  const existing = context.config.environment[TOKEN]
  const token = existing !== undefined && existing !== '' && !context.force
    ? existing
    : await askToken(context, apiRoot, existing)
  const existingOwner = ownerOf(directory)
  const ownerId = ownerFlag ?? (existingOwner !== undefined && !context.force
    ? existingOwner
    : await askOwner(context, apiRoot, token, existingOwner))
  context.config.setSecret(TOKEN, token)
  writeTelegramOwner(directory, ownerId)
}
