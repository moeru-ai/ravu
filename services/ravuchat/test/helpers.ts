import type { Buffer } from 'node:buffer'

import type { PollResult } from '@ravu/mcp-events'
import type { Adapter, Attachment, ChatInstance, Message } from 'chat'

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Client, fromJsonSchema } from '@modelcontextprotocol/client'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { parsePollResult } from '@ravu/mcp-events'
import { Message as ChatMessage } from 'chat'
import { stringify } from 'smol-toml'

export const FAKE_APPLICATION_ID = 'app-1'

interface FakeRawHistoryMessage {
  text: string
  ts: string
  type: string
  user: string
}

interface FakeRawMessage {
  attachments?: unknown[]
  author: { bot: boolean, global_name?: string, id: string, username: string }
  channel_id: string
  content: string
  edited_timestamp: null | string
  id: string
  timestamp: string
}

interface FakeRequest {
  body: string
  method: string
  path: string
}

const entry = join(import.meta.dirname, '../src/index.ts')
const anyObject = fromJsonSchema({ type: 'object' })

export const makeDirectory = (): string => mkdtempSync(join(tmpdir(), 'ravuchat-test-'))

export const removeDirectory = (dir: string): void => {
  rmSync(dir, { force: true, recursive: true })
}

const nextId = (prefix: string, counter: number): string => `${prefix}-${counter}`

export const createFakeDiscord = () => {
  const requests: FakeRequest[] = []
  const messages: FakeRawMessage[] = []
  let nextMessage = 1
  let stopped = false

  const messageOf = (channelId: string, body: Record<string, unknown>): FakeRawMessage => ({
    attachments: [],
    author: {
      bot: true,
      id: FAKE_APPLICATION_ID,
      username: 'ravu',
    },
    channel_id: channelId,
    content: String(body.content ?? ''),
    edited_timestamp: null,
    id: nextId('own', nextMessage),
    timestamp: new Date().toISOString(),
  })

  const server = Bun.serve({
    fetch: async (request) => {
      const url = new URL(request.url)
      const body = request.method === 'GET' || request.method === 'DELETE' || request.method === 'PUT'
        ? ''
        : await request.text()
      requests.push({ body, method: request.method, path: url.pathname })
      const parsed = body === ''
        ? {}
        : JSON.parse(body) as Record<string, unknown>
      const segments = url.pathname.split('/').filter(Boolean)
      if (request.method === 'POST' && segments.at(-1) === 'threads')
        return Response.json({ id: 'thread-1', parent_id: segments[1], type: 11 })
      if (request.method === 'POST' && segments.at(-1) === 'messages') {
        const message = messageOf(segments[1], parsed)
        messages.push(message)
        nextMessage += 1
        return Response.json(message)
      }
      if (request.method === 'PATCH') {
        return Response.json({
          ...messageOf(segments[1], parsed),
          id: segments[3],
        })
      }
      if (request.method === 'GET' && segments.at(-1) === 'messages') {
        return Response.json(messages
          .filter(message => message.channel_id === segments[1])
          .slice(0, Number.parseInt(url.searchParams.get('limit') ?? '50', 10))
          .reverse())
      }
      if (request.method === 'GET')
        return Response.json({ id: segments[1], parent_id: null, type: 1 })
      return new Response(null, { status: 204 })
    },
    port: 0,
  })

  return {
    add: (channelId: string, message: { author: { id: string, name: string }, content: string, id: string }): void => {
      messages.push({
        attachments: [],
        author: {
          bot: false,
          global_name: message.author.name,
          id: message.author.id,
          username: message.author.name,
        },
        channel_id: channelId,
        content: message.content,
        edited_timestamp: null,
        id: message.id,
        timestamp: new Date().toISOString(),
      })
    },
    messages,
    requests,
    stop: async (): Promise<void> => {
      if (stopped)
        return
      stopped = true
      await server.stop(true)
    },
    url: `http://127.0.0.1:${server.port}`,
  }
}

export const createFakeSlack = () => {
  const requests: FakeRequest[] = []
  const history = new Map<string, FakeRawHistoryMessage[]>()
  let stopped = false

  const server = Bun.serve({
    fetch: async (request) => {
      const url = new URL(request.url)
      const body = request.method === 'POST'
        ? await request.text()
        : ''
      const method = url.pathname.split('/').filter(Boolean).at(-1) ?? ''
      requests.push({ body, method: request.method, path: url.pathname })
      switch (method) {
        case 'apps.connections.open':
          return Response.json({ error: 'invalid_auth', ok: false })
        case 'auth.test':
          return Response.json({
            bot_id: 'B1',
            ok: true,
            team: 'Test',
            team_id: 'T1',
            user: 'ravu',
            user_id: 'UBOT',
          })
        case 'chat.postMessage':
          return Response.json({ channel: 'D1', ok: true, ts: '1700000000.000200' })
        case 'conversations.history':
          return Response.json({
            has_more: false,
            messages: history.get(new URLSearchParams(body).get('channel') ?? '') ?? [],
            ok: true,
          })
        case 'conversations.info':
          return Response.json({
            channel: { id: 'D1', is_im: true, name: 'dm' },
            ok: true,
          })
        case 'users.info':
          return Response.json({
            ok: true,
            user: {
              id: 'U1',
              name: 'ada',
              profile: { display_name: 'Ada', real_name: 'Ada' },
              real_name: 'Ada',
            },
          })
        default:
          return Response.json({ ok: true })
      }
    },
    port: 0,
  })

  return {
    add: (channel: string, message: { text: string, ts: string, user: string }): void => {
      const messages = history.get(channel) ?? []
      messages.push({
        text: message.text,
        ts: message.ts,
        type: 'message',
        user: message.user,
      })
      history.set(channel, messages)
    },
    requests,
    stop: async (): Promise<void> => {
      if (stopped)
        return
      stopped = true
      await server.stop(true)
    },
    url: `http://127.0.0.1:${server.port}`,
  }
}

export interface FakeAdapter {
  adapter: Adapter
  emit: (threadId: string, message: Message) => Promise<void>
}

export const createFakeAdapter = (name: string, options: { direct?: boolean } = {}): FakeAdapter => {
  let chat: ChatInstance | undefined
  const adapter = {
    addReaction: async () => {},
    channelIdFromThreadId: (threadId: string) => threadId,
    decodeThreadId: (threadId: string) => ({
      roomID: threadId.slice(threadId.indexOf(':') + 1),
    }),
    deleteMessage: async () => {},
    editMessage: async (threadId: string) => ({ id: 'own-1', raw: {}, threadId }),
    encodeThreadId: (data: { roomID: string }) => `${name}:${data.roomID}`,
    fetchChannelInfo: async (channelId: string) => ({
      id: channelId,
      isDM: options.direct === true,
      memberCount: options.direct === true
        ? 2
        : 5,
      metadata: {},
    }),
    fetchMessages: async () => ({ messages: [] }),
    fetchThread: async (threadId: string) => ({
      channelId: threadId,
      id: threadId,
      isDM: options.direct === true,
      metadata: {},
    }),
    handleWebhook: async () => new Response('ok'),
    initialize: async (instance: ChatInstance) => {
      chat = instance
    },
    name,
    parseMessage: () => {
      throw new Error('the fake adapter parses no message')
    },
    postMessage: async (threadId: string) => ({ id: 'own-1', raw: {}, threadId }),
    removeReaction: async () => {},
    renderFormatted: () => '',
    startTyping: async () => {},
    userName: name,
  } satisfies Adapter
  return {
    adapter,
    emit: async (threadId, message) => {
      if (chat === undefined)
        throw new Error(`the fake adapter ${name} is not initialized`)
      await chat.processMessage(adapter, threadId, message)
    },
  }
}

export const fakeMessage = (options: {
  attachments?: Attachment[]
  edited?: boolean
  id: string
  isBot?: boolean
  isMention?: boolean
  raw?: unknown
  senderFullName?: string
  senderId?: string
  senderName?: string
  senderUserName?: string
  text: string
  threadId: string
}): Message => new ChatMessage({
  attachments: options.attachments ?? [],
  author: {
    fullName: options.senderFullName ?? options.senderName ?? 'Ada',
    isBot: options.isBot === true,
    isMe: false,
    userId: options.senderId ?? 'u1',
    userName: options.senderUserName ?? options.senderName ?? 'Ada',
  },
  formatted: { children: [], type: 'root' },
  id: options.id,
  ...(options.isMention !== undefined && { isMention: options.isMention }),
  metadata: {
    dateSent: new Date(1700000000000),
    edited: options.edited === true,
  },
  raw: options.raw ?? {},
  text: options.text,
  threadId: options.threadId,
})

export interface RavuchatConfigInput {
  platforms?: Record<string, { allowServers?: string[], allowUsers?: string[], ownerUserId?: string }>
  sendPacingCapMs?: number
  sendPacingMsPerChar?: number
  sendTimeoutMs?: number
  sendTypingIntervalMs?: number
}

export interface RavuchatProcess {
  client: Client
  close: () => Promise<void>
  deliver: (message: {
    author?: { bot?: boolean, id: string, name: string }
    channel: string
    content: string
    guild?: string
    id: string
    mentions?: string[]
  }) => Promise<void>
  deliverTo: (platform: string, payload: unknown, headers?: Record<string, string>) => Promise<void>
  stderrText: () => string
}

export const startRavuchat = async (options: {
  config: RavuchatConfigInput
  dir: string
  discordApi?: string
  env?: Record<string, string>
  forwarders?: string[]
  secrets?: Record<string, string>
  slackApi?: string
}): Promise<RavuchatProcess> => {
  mkdirSync(join(options.dir, 'ravuchat'), { recursive: true })
  writeFileSync(join(options.dir, 'ravuchat', 'config.toml'), stringify({
    platforms: Object.fromEntries(Object.entries(options.config.platforms ?? {}).map(([name, platform]) => [
      name,
      {
        allow_servers: platform.allowServers ?? [],
        allow_users: platform.allowUsers ?? [],
        ...(platform.ownerUserId !== undefined && { owner_user_id: platform.ownerUserId }),
      },
    ])),
    send_pacing_cap_ms: options.config.sendPacingCapMs ?? 8000,
    send_pacing_ms_per_char: options.config.sendPacingMsPerChar ?? 0,
    send_timeout_ms: options.config.sendTimeoutMs ?? 30_000,
    send_typing_interval_ms: options.config.sendTypingIntervalMs ?? 4000,
  }))
  const secrets = {
    DISCORD_APPLICATION_ID: FAKE_APPLICATION_ID,
    DISCORD_BOT_TOKEN: 'test-token',
    ...options.secrets,
  }
  writeFileSync(join(options.dir, 'ravuchat', 'secrets.env'), `${Object.entries(secrets).map(([name, value]) => `${name}=${value}`).join('\n')}\n`, { mode: 0o600 })
  const transport = new StdioClientTransport({
    args: [entry],
    command: 'bun',
    env: {
      ...getDefaultEnvironment(),
      ...(options.discordApi !== undefined && { DISCORD_API_URL: options.discordApi }),
      ...(options.slackApi !== undefined && { SLACK_API_URL: `${options.slackApi}/api/` }),
      RAVU_HOME: options.dir,
      ...options.env,
    },
    stderr: 'pipe',
  })
  const stderrChunks: string[] = []
  transport.stderr?.on('data', (chunk: Buffer) => {
    stderrChunks.push(chunk.toString())
  })
  const client = new Client({ name: 'ravuchat-test', version: '0.0.0' })
  await client.connect(transport)
  const read = (): string => stderrChunks.join('')
  const forwarders = new Map<string, URL>()
  const wanted = options.forwarders ?? ['discord']
  const deadline = Date.now() + 10_000
  while (wanted.some(name => forwarders.get(name) === undefined)) {
    for (const match of read().matchAll(/forwarding (\S+) events to (\S+)/g))
      forwarders.set(match[1], new URL(match[2]))
    if (wanted.every(name => forwarders.get(name) !== undefined))
      break
    if (Date.now() > deadline)
      throw new Error(`ravuchat did not start forwarding ${wanted.join(', ')}:\n${read()}`)
    await Bun.sleep(20)
  }
  const deliverTo = async (platform: string, payload: unknown, headers: Record<string, string> = {}): Promise<void> => {
    const forwarder = forwarders.get(platform)
    if (forwarder === undefined)
      throw new Error(`ravuchat is not forwarding ${platform}`)
    const response = await fetch(forwarder, {
      body: JSON.stringify(payload),
      headers: {
        'content-type': 'application/json',
        ...headers,
      },
      method: 'POST',
    })
    if (!response.ok)
      throw new Error(`ravuchat did not accept a ${platform} message: ${response.status} ${await response.text()}`)
  }
  return {
    client,
    close: async () => client.close(),
    deliver: async (message) => {
      await deliverTo('discord', {
        data: {
          attachments: [],
          author: {
            bot: message.author?.bot === true,
            global_name: message.author?.name,
            id: message.author?.id ?? 'u1',
            username: message.author?.name ?? 'ada',
          },
          channel_id: message.channel,
          content: message.content,
          id: message.id,
          mentions: (message.mentions ?? []).map(id => ({ id, username: 'ravu' })),
          timestamp: new Date().toISOString(),
          ...(message.guild !== undefined && { guild_id: message.guild }),
        },
        timestamp: Date.now(),
        type: 'GATEWAY_MESSAGE_CREATE',
      }, { 'x-discord-gateway-token': 'test-token' })
    },
    deliverTo,
    stderrText: read,
  }
}

export const callTool = async (client: Client, name: string, args: Record<string, unknown> = {}) =>
  client.callTool({ arguments: args, name })

export const resultText = (result: { content: { text?: string, type: string }[] }): string =>
  result.content
    .filter(block => block.type === 'text')
    .map(block => block.text ?? '')
    .join('\n')

export const pollEvents = async (client: Client, cursor: null | string): Promise<PollResult> => {
  const raw = await client.request({
    method: 'events/poll',
    params: { cursor, name: 'message' },
  }, anyObject, { timeout: 10_000 })
  const parsed = parsePollResult(raw)
  if (parsed === null)
    throw new Error('ravuchat returned a malformed poll result')
  return parsed
}

export const waitForEvents = async (client: Client, cursor: null | string, count: number): Promise<PollResult> => {
  const deadline = Date.now() + 5000
  const seen = new Map<string, PollResult['events'][number]>()
  while (true) {
    const poll = await pollEvents(client, cursor)
    for (const event of poll.events)
      seen.set(event.eventId, event)
    if (seen.size >= count || Date.now() > deadline) {
      return {
        ...poll,
        events: [
          ...seen.values(),
        ],
      }
    }
    await Bun.sleep(20)
  }
}
