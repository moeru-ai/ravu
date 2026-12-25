import type { Database } from 'bun:sqlite'
import type { Attachment, Message, Thread } from 'chat'

import type { RavuchatConfig } from './config'
import type { Inbox } from './inbox'
import type { Listener, RavuchatPlatform } from './platforms'

import { stderr } from 'node:process'

import { errorMessageFrom } from '@moeru/std/error'
import { sleepWithAbort } from '@moeru/std/sleep'
import { contentBlock } from '@ravu/mcp-events'
import { Chat } from 'chat'

import { createSqliteState } from './state'

const BACKFILL_LIMIT = 50
const DEDUPE_MS = 7 * 24 * 60 * 60 * 1000
const LISTENER_MS = 24 * 60 * 60 * 1000
const RESTART_MS = 5000

export interface PlatformOptions {
  access: RavuchatConfig['platforms']
  db: Database
  inbox: Inbox
  platforms: readonly RavuchatPlatform[]
}

const blockOf = async (attachment: Attachment): Promise<unknown> => {
  if (attachment.fetchData === undefined)
    return undefined
  const bytes = await attachment.fetchData()
  return contentBlock(bytes instanceof ArrayBuffer
    ? new Uint8Array(bytes)
    : bytes, attachment.mimeType ?? 'application/octet-stream', attachment.name ?? 'file')
}

export const attachmentNote = (attachment: Pick<Attachment, 'name' | 'type'>): string => {
  switch (attachment.type) {
    case 'audio':
      return '[audio]'
    case 'file':
      return `[file: ${attachment.name ?? 'file'}]`
    case 'image':
      return '[photo]'
    case 'video':
      return '[video]'
  }
}

const contentOf = async (attachments: readonly Attachment[]): Promise<{ content: unknown[], notes: string[] }> => {
  const content: unknown[] = []
  const notes: string[] = []
  for (const attachment of attachments) {
    const name = attachment.name ?? 'file'
    const subject = attachment.type === 'image'
      ? 'the photo'
      : attachment.type === 'audio'
        ? 'the audio'
        : attachment.type === 'video'
          ? 'the video'
          : `the file ${name}`
    const note = attachmentNote(attachment)
    try {
      const block = await blockOf(attachment)
      if (block !== undefined)
        content.push(block)
      notes.push(note)
    }
    catch (error) {
      notes.push(`[${subject} could not be fetched: ${errorMessageFrom(error)}]`)
    }
  }
  return { content, notes }
}

export const createPlatform = async ({ access, db, inbox, platforms }: PlatformOptions) => {
  const byName = new Map(platforms.map(platform => [platform.adapter.name, platform]))
  const stop = new AbortController()
  const running = new Set<Promise<unknown>>()
  const track = (promise: Promise<unknown>): void => {
    const tracked = promise.finally(() => {
      running.delete(tracked)
    })
    running.add(tracked)
    tracked.catch(() => {})
  }
  for (const { adapter } of platforms) {
    const initialize = adapter.initialize.bind(adapter)
    const retry = async (chat: Parameters<typeof initialize>[0], error: unknown): Promise<void> => {
      stderr.write(`ravuchat: ${adapter.name} did not start, retrying: ${errorMessageFrom(error)}\n`)
      await sleepWithAbort(RESTART_MS, stop.signal).catch(() => {})
      if (!stop.signal.aborted)
        await initialize(chat).catch(async (next: unknown) => retry(chat, next))
    }
    adapter.initialize = async chat => initialize(chat).catch((error: unknown) => {
      track(retry(chat, error))
    })
  }

  const chat = new Chat({
    adapters: Object.fromEntries(platforms.map(platform => [platform.adapter.name, platform.adapter])),
    dedupeTtlMs: DEDUPE_MS,
    logger: 'error',
    state: createSqliteState(db),
    userName: 'ravu',
  })

  const remember = (scene: string, message: Message): void => {
    db.query('INSERT INTO seen (scene, message_id, sent_at) VALUES (?, ?, ?) ON CONFLICT (scene) DO UPDATE SET message_id = excluded.message_id, sent_at = excluded.sent_at')
      .run(scene, message.id, message.metadata.dateSent.getTime())
  }

  const allowed = (platform: RavuchatPlatform, message: Message): boolean => {
    const rules = access[platform.adapter.name] ?? { allowServers: [], allowUsers: [] }
    return message.author.isBot !== true
      && (message.author.userId === rules.ownerUserId || rules.allowUsers.includes(message.author.userId))
  }

  const directRoom = async (thread: Thread): Promise<boolean> => {
    const info = await thread.channel.fetchMetadata()
    return info.isDM === true || info.memberCount === 2
  }

  const receive = async (thread: Thread, message: Message, isDirect: boolean): Promise<void> => {
    const platform = byName.get(thread.adapter.name)
    if (platform === undefined)
      return
    if (platform.ignoreMessage?.(message) === true)
      return
    if (isDirect && platform.listen !== undefined)
      remember(thread.id, message)
    if (!allowed(platform, message))
      return
    const rules = access[platform.adapter.name] ?? { allowServers: [], allowUsers: [] }
    if (!isDirect) {
      const server = platform.serverOf(message)
      if (server === undefined || !rules.allowServers.includes(server))
        return
    }
    const { content, notes } = await contentOf(message.attachments)
    const text = [
      message.text,
      ...notes,
    ].filter(part => part !== '').join(' ')
    inbox.receive({
      ...(content.length > 0 && { content }),
      messageId: message.id,
      platform: platform.adapter.name,
      scene: thread.id,
      senderId: message.author.userId,
      senderName: message.author.fullName || message.author.userName,
      text: text === ''
        ? '[no text]'
        : text,
      timestamp: message.metadata.dateSent.getTime(),
    })
  }

  chat.onDirectMessage(async (thread, message) => receive(thread, message, true))
  chat.onNewMention(async (thread, message) => {
    const platform = byName.get(thread.adapter.name)
    if (platform === undefined || !allowed(platform, message) || !platform.mentionReported(message))
      return
    const direct = platform.adapter.isDM === undefined
      ? await directRoom(thread)
      : false
    await receive(thread, message, direct)
  })
  chat.onNewMessage(async (thread, message) => {
    const platform = byName.get(thread.adapter.name)
    // An adapter that cannot name a direct message lets its rooms through here instead.
    if (platform === undefined || platform.adapter.isDM !== undefined || !allowed(platform, message))
      return
    if (await directRoom(thread))
      await receive(thread, message, true)
  })
  await chat.initialize()

  const backfill = async (): Promise<void> => {
    const seen = db.query<{ messageId: string, scene: string, sentAt: number }, []>(
      'SELECT scene, message_id AS messageId, sent_at AS sentAt FROM seen',
    ).all()
    for (const { messageId, scene, sentAt } of seen) {
      const platform = byName.get(scene.slice(0, scene.indexOf(':')))
      const fetchChannelMessages = platform?.adapter.fetchChannelMessages?.bind(platform.adapter)
      if (platform === undefined || fetchChannelMessages === undefined)
        continue
      try {
        const { messages } = await fetchChannelMessages(
          platform.adapter.channelIdFromThreadId(scene),
          { limit: BACKFILL_LIMIT },
        )
        for (const message of messages) {
          if (message.id !== messageId && message.metadata.dateSent.getTime() >= sentAt)
            await chat.processMessage(platform.adapter, scene, message)
        }
      }
      catch (error) {
        stderr.write(`ravuchat: could not read missed ${platform.adapter.name} messages in ${scene}: ${errorMessageFrom(error)}\n`)
      }
    }
  }
  await backfill()

  const forwarding = platforms.flatMap(platform => platform.listen === undefined
    ? []
    : [
        { listen: platform.listen, name: platform.adapter.name },
      ])
  const webhooks = new Map(Object.entries(chat.webhooks))
  const forwarder = forwarding.length === 0
    ? undefined
    : Bun.serve({
        fetch: async (request) => {
          const handler = webhooks.get(new URL(request.url).pathname.slice(1))
          return handler === undefined
            ? new Response('not found', { status: 404 })
            : handler(request)
        },
        hostname: '127.0.0.1',
        port: 0,
      })
  const targets = forwarder === undefined
    ? []
    : forwarding.map(({ listen, name }) => ({
        listen,
        name,
        url: `http://127.0.0.1:${forwarder.port}/${name}`,
      }))
  const forwarders = targets.map(({ name, url }) => ({ name, url }))

  const runListener = async (name: string, start: Listener, url: string): Promise<void> => {
    while (!stop.signal.aborted) {
      let listener: Promise<unknown> | undefined
      try {
        const response = await start({
          waitUntil: (task) => {
            listener = task
          },
        }, LISTENER_MS, stop.signal, url)
        if (!response.ok)
          throw new Error(await response.text())
        await listener
      }
      catch (error) {
        if (!stop.signal.aborted)
          stderr.write(`ravuchat: the ${name} listener stopped: ${errorMessageFrom(error)}\n`)
      }
      await sleepWithAbort(RESTART_MS, stop.signal).catch(() => {})
    }
  }

  const start = (): void => {
    for (const { listen, name, url } of targets)
      track(runListener(name, listen, url))
  }

  const close = async (): Promise<void> => {
    stop.abort()
    await Promise.allSettled([...running])
    if (forwarder !== undefined)
      await forwarder.stop(true)
    await chat.shutdown()
    for (const platform of platforms)
      await platform.shutdown?.()
  }

  return { close, forwarders, start }
}
