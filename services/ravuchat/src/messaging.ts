import type { Adapter, AdapterPostableMessage, Attachment, Message } from 'chat'

import { DEFAULT_EMOJI_MAP, defaultEmojiResolver } from 'chat'

export interface HistoryEntry {
  attachments: readonly { name?: string, type: Attachment['type'] }[]
  edited: boolean
  id: string
  senderId: string
  senderName: string
  sentAt: number
  text: string
}

export interface HistoryOptions {
  cursor?: string
  direction?: 'backward' | 'forward'
  limit: number
  scope?: 'channel' | 'thread'
}

export interface HistoryResult {
  entries: HistoryEntry[]
  nextCursor?: string
}

export interface Messaging {
  edit: (scene: string, messageId: string, message: AdapterPostableMessage) => Promise<void>
  history: (scene: string, options: HistoryOptions) => Promise<HistoryResult>
  openDM: (platform: string, userId: string) => Promise<string>
  post: (scene: string, message: AdapterPostableMessage) => Promise<string>
  react: (scene: string, messageId: string, emoji: string) => Promise<void>
  removeReaction: (scene: string, messageId: string, emoji: string) => Promise<void>
  startTyping: (scene: string) => Promise<void>
  unsend: (scene: string, messageId: string) => Promise<void>
}

export const platformName = (scene: string): string => {
  const separator = scene.indexOf(':')
  return separator === -1
    ? scene
    : scene.slice(0, separator)
}

const PLATFORM_MESSAGE_LIMITS: Readonly<Record<string, number>> = {
  discord: 2000,
  slack: 12_000,
}

export const messageLimitFor = (platform: string): number | undefined =>
  Object.hasOwn(PLATFORM_MESSAGE_LIMITS, platform)
    ? PLATFORM_MESSAGE_LIMITS[platform]
    : undefined

const codePointStep = (text: string, index: number): number =>
  (text.codePointAt(index) ?? 0) > 0xFFFF
    ? 2
    : 1

const nextChunkCut = (text: string, start: number, limit: number): number => {
  let end = start
  let lastBreak = -1
  while (end < text.length) {
    const step = codePointStep(text, end)
    if (end - start + step > limit)
      break
    const character = text.slice(end, end + step)
    end += step
    if (character === '\n' || character === ' ' || character === '\t' || character === '\r')
      lastBreak = end
  }
  if (lastBreak > start)
    return lastBreak
  return end > start
    ? end
    : start + codePointStep(text, start)
}

export const splitMessageText = (text: string, limit: number): string[] => {
  if (limit <= 0 || text.length <= limit)
    return [text]
  const chunks: string[] = []
  let start = 0
  while (text.length - start > limit) {
    const cut = nextChunkCut(text, start, limit)
    chunks.push(text.slice(start, cut))
    start = cut
  }
  if (start < text.length)
    chunks.push(text.slice(start))
  return chunks
}

export const emojiForPlatform = (emoji: string, platform: string): string => {
  const stripped = emoji.length > 2 && emoji.startsWith(':') && emoji.endsWith(':')
    ? emoji.slice(1, -1)
    : emoji
  const candidates = [
    defaultEmojiResolver.fromGChat(emoji).name,
    defaultEmojiResolver.fromSlack(stripped).name,
    stripped,
  ]
  const known = candidates.find(name => Object.hasOwn(DEFAULT_EMOJI_MAP, name))
  if (known === undefined) {
    return platform === 'slack'
      ? stripped
      : emoji
  }
  return platform === 'slack'
    ? defaultEmojiResolver.toSlack(known)
    : defaultEmojiResolver.toDiscord(known)
}

const postableText = (message: AdapterPostableMessage): string | undefined => {
  if (typeof message === 'string')
    return message
  if ('markdown' in message && typeof message.markdown === 'string')
    return message.markdown
  if ('raw' in message && typeof message.raw === 'string')
    return message.raw
  return undefined
}

const entryOf = (message: Message): HistoryEntry => ({
  attachments: message.attachments.map(attachment => ({
    ...(attachment.name !== undefined && { name: attachment.name }),
    type: attachment.type,
  })),
  edited: message.metadata.edited === true,
  id: message.id,
  senderId: message.author.userId,
  senderName: message.author.fullName || message.author.userName,
  sentAt: message.metadata.dateSent.getTime(),
  text: message.text,
})

export const createMessaging = (adapters: readonly Adapter[], options: { timeoutMs?: number } = {}): Messaging => {
  const byName = new Map(adapters.map(adapter => [adapter.name, adapter]))
  const timeoutMs = options.timeoutMs ?? 30_000

  const adapterOf = (scene: string): Adapter => {
    const name = platformName(scene)
    const adapter = byName.get(name)
    if (adapter === undefined)
      throw new Error(`no platform named '${name}' is running`)
    return adapter
  }

  const bounded = async <T>(label: string, write: boolean, operation: () => Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      const outcome = write
        ? ', so its outcome is unknown and it was not retried'
        : ''
      timer = setTimeout(() => {
        reject(new Error(`${label} timed out after ${timeoutMs} ms${outcome}`))
      }, timeoutMs)
    })
    try {
      return await Promise.race([
        operation(),
        timeout,
      ])
    }
    finally {
      clearTimeout(timer)
    }
  }

  return {
    edit: async (scene, messageId, message) => {
      const adapter = adapterOf(scene)
      const limit = messageLimitFor(adapter.name)
      const text = postableText(message)
      if (limit !== undefined && text !== undefined && text.length > limit)
        throw new Error(`the ${adapter.name} edit is ${text.length} characters, over the ${adapter.name} limit of ${limit} characters`)
      await bounded('the edit', true, async () => adapter.editMessage(scene, messageId, message))
    },
    history: async (scene, { cursor, direction, limit, scope = 'thread' }) => {
      const adapter = adapterOf(scene)
      const fetchOptions = {
        ...(cursor !== undefined && { cursor }),
        ...(direction !== undefined && { direction }),
        limit,
      }
      const result = await bounded('the history read', false, async () => {
        if (scope === 'channel') {
          if (adapter.fetchChannelMessages === undefined)
            throw new Error(`the ${adapter.name} adapter cannot read channel messages`)
          return adapter.fetchChannelMessages(adapter.channelIdFromThreadId(scene), fetchOptions)
        }
        if (scope === 'thread' && adapter.name === 'slack') {
          const { threadTs } = adapter.decodeThreadId(scene) as { threadTs?: string }
          if (threadTs === '') {
            if (adapter.fetchChannelMessages === undefined)
              throw new Error(`the ${adapter.name} adapter cannot read channel messages`)
            return adapter.fetchChannelMessages(adapter.channelIdFromThreadId(scene), fetchOptions)
          }
        }
        return adapter.fetchMessages(scene, fetchOptions)
      })
      return {
        entries: result.messages.map(entryOf),
        ...(result.nextCursor !== undefined && { nextCursor: result.nextCursor }),
      }
    },
    openDM: async (platform, userId) => {
      const adapter = byName.get(platform)
      if (adapter === undefined)
        throw new Error(`no platform named '${platform}' is running`)
      const openDM = adapter.openDM?.bind(adapter)
      if (openDM === undefined)
        throw new Error(`the ${platform} adapter cannot open a direct message`)
      return bounded('opening the direct message', false, async () => openDM(userId))
    },
    post: async (scene, message) => bounded('the send', true, async () => (await adapterOf(scene).postMessage(scene, message)).id),
    react: async (scene, messageId, emoji) => {
      const adapter = adapterOf(scene)
      const normalized = emojiForPlatform(emoji, adapter.name)
      await bounded('the reaction', false, async () => adapter.addReaction(scene, messageId, normalized))
    },
    removeReaction: async (scene, messageId, emoji) => {
      const adapter = adapterOf(scene)
      const normalized = emojiForPlatform(emoji, adapter.name)
      await bounded('removing the reaction', false, async () => adapter.removeReaction(scene, messageId, normalized))
    },
    startTyping: async (scene) => {
      await bounded('the typing indicator', false, async () => adapterOf(scene).startTyping(scene)).catch(() => {})
    },
    unsend: async (scene, messageId) => {
      await bounded('the unsend', true, async () => adapterOf(scene).deleteMessage(scene, messageId))
    },
  }
}
