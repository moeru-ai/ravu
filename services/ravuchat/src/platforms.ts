import type { Adapter, Message, WebhookOptions } from 'chat'

import { createMatrixAdapter } from '@beeper/chat-adapter-matrix'
import { createDiscordAdapter } from '@chat-adapter/discord'
import { createSlackAdapter } from '@chat-adapter/slack'
import { ConsoleLogger } from 'chat'
import { z } from 'zod'

export type Listener = (
  options: WebhookOptions,
  durationMs: number,
  signal: AbortSignal,
  url: string,
) => Promise<Response>

export interface RavuchatPlatform {
  adapter: Adapter
  ignoreMessage?: (message: Message) => boolean
  listen?: Listener
  mentionReported: (message: Message) => boolean
  serverOf: (message: Message) => string | undefined
  shutdown?: () => Promise<void>
}

interface Descriptor {
  create: (keys: Record<string, string | undefined>) => RavuchatPlatform
  keys: readonly string[]
}

export const PLATFORM_KEYS = {
  discord: ['DISCORD_APPLICATION_ID', 'DISCORD_BOT_TOKEN'],
  matrix: ['MATRIX_BASE_URL', 'MATRIX_ACCESS_TOKEN'],
  slack: ['SLACK_APP_TOKEN', 'SLACK_BOT_TOKEN'],
} as const

const rawSchema = z.looseObject({
  mentions: z.array(z.looseObject({
    id: z.string().optional(),
  })).optional(),
  team: z.string().optional(),
  team_id: z.string().optional(),
})

// Chat SDK also calls a message a mention when its text holds the bot's user name,
// so the router alone does not prove that Discord reported a mention.
const mentionsHer = (raw: unknown, botUserId: string | undefined): boolean =>
  rawSchema.safeParse(raw).data?.mentions?.some(mention => mention.id === botUserId) === true

const logger = (): ConsoleLogger => new ConsoleLogger('error', 'ravuchat')

const reportedMention = (message: Message): boolean => message.isMention === true

const recordOf = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined

const matrixContentOf = (raw: unknown): Record<string, unknown> | undefined => {
  const record = recordOf(raw)
  if (record === undefined)
    return undefined
  const getContent = record.getContent
  if (typeof getContent === 'function') {
    try {
      const content = recordOf((getContent as () => unknown).call(raw))
      if (content !== undefined)
        return content
    }
    catch {
      return undefined
    }
  }
  const nested = recordOf(record.content)
  if (nested !== undefined)
    return nested
  return record
}

const matrixRelationType = (raw: unknown, content: Record<string, unknown> | undefined): string | undefined => {
  const record = recordOf(raw)
  const getRelation = record?.getRelation
  if (typeof getRelation === 'function') {
    try {
      const relation = recordOf((getRelation as () => unknown).call(raw))
      if (typeof relation?.rel_type === 'string')
        return relation.rel_type
    }
    catch {
      return undefined
    }
  }
  const relatesTo = recordOf(content?.['m.relates_to'])
  return typeof relatesTo?.rel_type === 'string'
    ? relatesTo.rel_type
    : undefined
}

const isMatrixReplace = (message: Message): boolean => {
  const content = matrixContentOf(message.raw)
  return matrixRelationType(message.raw, content) === 'm.replace'
}

const matrixToUserId = (hrefFragment: string): string | undefined => {
  const segment = hrefFragment.split(/["'<\s/]/)[0] ?? ''
  if (segment === '')
    return undefined
  try {
    const decoded = decodeURIComponent(segment)
    return decoded.startsWith('@')
      ? decoded
      : undefined
  }
  catch {
    return segment.startsWith('@')
      ? segment
      : undefined
  }
}

const matrixLinkUserIds = (formatted: string): string[] => formatted
  .split('matrix.to/#/')
  .slice(1)
  .map(fragment => matrixToUserId(fragment))
  .filter((id): id is string => id !== undefined)

const formattedBodyOf = (content: Record<string, unknown>): string => typeof content.formatted_body === 'string'
  ? content.formatted_body
  : ''

const matrixToMentionsBot = (content: Record<string, unknown>, bot: string): boolean =>
  matrixLinkUserIds(formattedBodyOf(content)).includes(bot)

const matrixMentionReported = (adapter: Adapter): ((message: Message) => boolean) => {
  const botUserId = (): string | undefined => adapter.botUserId
  return (message) => {
    const bot = botUserId()
    if (bot === undefined)
      return false
    const content = matrixContentOf(message.raw)
    if (content === undefined)
      return false
    const mentions = recordOf(content['m.mentions'])
    const userIds = Array.isArray(mentions?.user_ids)
      ? mentions.user_ids.filter((id): id is string => typeof id === 'string' && id !== '')
      : []
    return userIds.includes(bot) || matrixToMentionsBot(content, bot)
  }
}

const descriptors: Record<string, Descriptor> = {
  discord: {
    create: (keys) => {
      const adapter = createDiscordAdapter({
        applicationId: keys.DISCORD_APPLICATION_ID!,
        botToken: keys.DISCORD_BOT_TOKEN!,
        logger: logger(),
        // Chat SDK demands a verifier or a public key, and only this process's own Gateway forward reaches the handler.
        webhookVerifier: () => false,
      })
      return {
        adapter,
        listen: async (options, durationMs, signal, url) => adapter.startGatewayListener(options, durationMs, signal, url),
        mentionReported: message => mentionsHer(message.raw, adapter.botUserId),
        serverOf: message => adapter.decodeThreadId(message.threadId).guildId,
      }
    },
    keys: PLATFORM_KEYS.discord,
  },
  matrix: {
    create: (keys) => {
      const adapter = createMatrixAdapter({
        auth: {
          accessToken: keys.MATRIX_ACCESS_TOKEN!,
          type: 'accessToken',
          ...(keys.MATRIX_USER_ID !== undefined && keys.MATRIX_USER_ID !== '' && { userID: keys.MATRIX_USER_ID }),
        },
        baseURL: keys.MATRIX_BASE_URL!,
        logger: logger(),
        ...(keys.MATRIX_BOT_USERNAME !== undefined && keys.MATRIX_BOT_USERNAME !== '' && { userName: keys.MATRIX_BOT_USERNAME }),
      })
      return {
        adapter,
        ignoreMessage: isMatrixReplace,
        mentionReported: matrixMentionReported(adapter),
        serverOf: message => adapter.decodeThreadId(message.threadId).roomID,
        shutdown: async () => {
          await adapter.shutdown()
        },
      }
    },
    keys: PLATFORM_KEYS.matrix,
  },
  slack: {
    create: (keys) => {
      const adapter = createSlackAdapter({
        appToken: keys.SLACK_APP_TOKEN!,
        botToken: keys.SLACK_BOT_TOKEN!,
        logger: logger(),
        // Socket Mode forwards to this process alone, and the adapter checks its own socket token first.
        webhookVerifier: () => false,
      })
      return {
        adapter,
        listen: async (options, durationMs, signal, url) => adapter.startSocketModeListener(options, durationMs, signal, url),
        mentionReported: reportedMention,
        serverOf: (message) => {
          const parsed = rawSchema.safeParse(message.raw).data
          return parsed?.team_id ?? parsed?.team
        },
      }
    },
    keys: PLATFORM_KEYS.slack,
  },
}

export const createPlatforms = (
  names: readonly string[],
  keys: Record<string, string | undefined>,
): { platforms: RavuchatPlatform[], reports: string[] } => {
  const platforms: RavuchatPlatform[] = []
  const reports: string[] = []
  for (const name of names) {
    const descriptor: Descriptor | undefined = Object.hasOwn(descriptors, name)
      ? descriptors[name]
      : undefined
    if (descriptor === undefined) {
      reports.push(`the platform '${name}' is not one ravuchat knows`)
      continue
    }
    const missing = descriptor.keys.filter(key => keys[key] === undefined || keys[key] === '')
    if (missing.length > 0) {
      const verb = missing.length === 1
        ? 'is'
        : 'are'
      reports.push(`skipping ${name}: ${missing.join(' and ')} ${verb} not set`)
      continue
    }
    platforms.push(descriptor.create(keys))
  }
  return { platforms, reports }
}
