import type { AdapterPostableMessage } from 'chat'

import type { HistoryEntry, HistoryOptions, Messaging } from '../src/messaging'

import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { McpServer } from '@modelcontextprotocol/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { openDatabase } from '../src/database'
import { createInbox } from '../src/inbox'
import { createMessaging } from '../src/messaging'
import { registerTools } from '../src/tools'
import { callTool, createFakeAdapter, makeDirectory, removeDirectory, resultText } from './helpers'

const SCENE = 'discord:@me:dm-1'

interface Recorded {
  edited: unknown[]
  history: { options: HistoryOptions, scene: string }[]
  opened: { platform: string, userId: string }[]
  posted: { message: AdapterPostableMessage, scene: string }[]
  reacted: { emoji: string, messageId: string, scene: string }[]
  removedReactions: { emoji: string, messageId: string, scene: string }[]
  typed: string[]
  unsent: { messageId: string, scene: string }[]
}

const recordedMessaging = (overrides: Partial<Messaging> = {}) => {
  const calls: Recorded = {
    edited: [],
    history: [],
    opened: [],
    posted: [],
    reacted: [],
    removedReactions: [],
    typed: [],
    unsent: [],
  }
  const messaging: Messaging = {
    edit: async (scene, messageId, message) => {
      calls.edited.push({ message, messageId, scene })
    },
    history: async (scene, options) => {
      calls.history.push({ options, scene })
      return { entries: [] }
    },
    openDM: async (platform, userId) => {
      calls.opened.push({ platform, userId })
      return 'discord:@me:dm-99'
    },
    post: async (scene, message) => {
      calls.posted.push({ message, scene })
      return 'own-1'
    },
    react: async (scene, messageId, emoji) => {
      calls.reacted.push({ emoji, messageId, scene })
    },
    removeReaction: async (scene, messageId, emoji) => {
      calls.removedReactions.push({ emoji, messageId, scene })
    },
    startTyping: async (scene) => {
      calls.typed.push(scene)
    },
    unsend: async (scene, messageId) => {
      calls.unsent.push({ messageId, scene })
    },
    ...overrides,
  }
  return { calls, messaging }
}

interface StartOptions {
  config?: Partial<{ sendPacingCapMs: number, sendPacingMsPerChar: number, sendTypingIntervalMs: number }>
  messaging?: Messaging
  readOnly?: boolean
}

const startServer = async (options: StartOptions = {}) => {
  const dir = makeDirectory()
  const inbox = createInbox(openDatabase(':memory:'), {})
  const server = new McpServer({ name: 'ravuchat', version: '0.0.0' }, {
    capabilities: { tools: {} },
  })
  registerTools(server, {
    access: {},
    config: {
      sendPacingCapMs: 8000,
      sendPacingMsPerChar: 0,
      sendTypingIntervalMs: 4000,
      ...options.config,
    },
    dataDirectory: dir,
    inbox,
    messaging: options.messaging ?? recordedMessaging().messaging,
  }, options.readOnly === true)
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  const client = new Client({ name: 'ravuchat-test', version: '0.0.0' })
  await client.connect(clientTransport)
  return {
    client,
    close: async () => {
      await client.close()
      removeDirectory(dir)
    },
    inbox,
  }
}

let close: (() => Promise<void>) | undefined

beforeEach(() => {
  close = undefined
})

afterEach(async () => {
  await close?.()
})

describe('send', () => {
  it('opens a direct message for a user and returns the resolved scene', async () => {
    const { calls, messaging } = recordedMessaging()
    const running = await startServer({ messaging })
    close = running.close

    const result = await callTool(running.client, 'send', { text: 'hello', user: 'discord:123' })

    expect(result.isError).toBeFalsy()
    expect(resultText(result)).toBe('sent message own-1 in discord:@me:dm-99')
    expect(calls.opened).toEqual([
      { platform: 'discord', userId: '123' },
    ])
    expect(calls.posted).toEqual([
      {
        message: { markdown: 'hello' },
        scene: 'discord:@me:dm-99',
      },
    ])
  })

  it('refuses a missing destination or a malformed user', async () => {
    const { calls, messaging } = recordedMessaging()
    const running = await startServer({ messaging })
    close = running.close

    const missing = await callTool(running.client, 'send', { text: 'hello' })
    const malformed = await callTool(running.client, 'send', { text: 'hello', user: 'discord123' })

    expect(missing.isError).toBe(true)
    expect(malformed.isError).toBe(true)
    expect(calls.opened).toEqual([])
    expect(calls.posted).toEqual([])
  })

  it('splits text over the Discord limit into ordered chunks', async () => {
    const { calls, messaging } = recordedMessaging()
    const running = await startServer({ messaging })
    close = running.close

    const result = await callTool(running.client, 'send', {
      scene: SCENE,
      text: 'a'.repeat(4500),
    })

    expect(result.isError).toBeFalsy()
    expect(calls.posted).toHaveLength(3)
    for (const posted of calls.posted)
      expect([...(posted.message as { markdown: string }).markdown].length).toBeLessThanOrEqual(2000)
    expect(calls.posted.map(posted => (posted.message as { markdown: string }).markdown).join('')).toBe('a'.repeat(4500))
  })

  it('rejects an edit over the platform limit with a clear error', async () => {
    const { adapter } = createFakeAdapter('discord')
    let edited = 0
    adapter.editMessage = async () => {
      edited += 1
      return { id: 'own-1', raw: {}, threadId: SCENE }
    }
    const running = await startServer({
      messaging: createMessaging([adapter]),
    })
    close = running.close

    const result = await callTool(running.client, 'edit', {
      message_id: 'm1',
      scene: SCENE,
      text: 'a'.repeat(2001),
    })

    expect(result.isError).toBe(true)
    expect(resultText(result)).toContain('discord')
    expect(resultText(result)).toContain('2000')
    expect(edited).toBe(0)
  })

  it('paces text bubbles and shows typing while waiting', async () => {
    const { calls, messaging } = recordedMessaging()
    const running = await startServer({
      config: {
        sendPacingCapMs: 30,
        sendPacingMsPerChar: 5,
        sendTypingIntervalMs: 100,
      },
      messaging,
    })
    close = running.close

    const started = Date.now()
    const result = await callTool(running.client, 'send', { scene: SCENE, text: 'hello world' })
    const elapsed = Date.now() - started

    expect(result.isError).toBeFalsy()
    expect(elapsed).toBeGreaterThanOrEqual(20)
    expect(calls.typed.length).toBeGreaterThanOrEqual(1)
    expect(calls.posted).toHaveLength(1)
  })
})

describe('react', () => {
  it('removes a reaction when remove is true', async () => {
    const { calls, messaging } = recordedMessaging()
    const running = await startServer({ messaging })
    close = running.close

    const result = await callTool(running.client, 'react', {
      emoji: '👍',
      message_id: 'm1',
      remove: true,
      scene: SCENE,
    })

    expect(result.isError).toBeFalsy()
    expect(resultText(result)).toBe(`removed 👍 from message m1 in ${SCENE}.`)
    expect(calls.removedReactions).toEqual([
      { emoji: '👍', messageId: 'm1', scene: SCENE },
    ])
    expect(calls.reacted).toEqual([])
  })
})

describe('history', () => {
  it('renders attachments, edits, and a next cursor, and passes pagination options', async () => {
    const entries: HistoryEntry[] = [
      {
        attachments: [
          { type: 'image' },
          { name: 'voice.ogg', type: 'audio' },
          { name: 'clip.mp4', type: 'video' },
          { name: 'report.pdf', type: 'file' },
        ],
        edited: true,
        id: 'm1',
        senderId: 'u1',
        senderName: 'Ada',
        sentAt: 1_700_000_000_000,
        text: 'hello',
      },
    ]
    const { calls, messaging } = recordedMessaging({
      history: async (scene, options) => {
        calls.history.push({ options, scene })
        return { entries, nextCursor: 'older-1' }
      },
    })
    const running = await startServer({ messaging })
    close = running.close

    const result = await callTool(running.client, 'history', {
      cursor: 'newer-1',
      direction: 'forward',
      limit: 5,
      scene: SCENE,
      scope: 'channel',
    })

    expect(result.isError).toBeFalsy()
    expect(calls.history).toEqual([
      {
        options: {
          cursor: 'newer-1',
          direction: 'forward',
          limit: 5,
          scope: 'channel',
        },
        scene: SCENE,
      },
    ])
    const lines = resultText(result).split('\n')
    expect(lines).toEqual([
      '#m1 "Ada" 2023-11-14T22:13:20.000Z (edited): hello [photo] [audio] [video] [file: report.pdf]',
      'next_cursor=older-1',
    ])
  })

  it('renders an empty message as [no text]', async () => {
    const entries: HistoryEntry[] = [
      {
        attachments: [],
        edited: false,
        id: 'm1',
        senderId: 'u1',
        senderName: 'Ada',
        sentAt: 1_700_000_000_000,
        text: '',
      },
    ]
    const { messaging } = recordedMessaging({
      history: async () => ({ entries }),
    })
    const running = await startServer({ messaging })
    close = running.close

    const result = await callTool(running.client, 'history', { scene: SCENE })

    expect(result.isError).toBeFalsy()
    expect(resultText(result)).toBe('#m1 "Ada" 2023-11-14T22:13:20.000Z: [no text]')
  })
})

describe('erase_message', () => {
  it('deletes the stored event rows and is absent under read-only', async () => {
    const running = await startServer()
    close = running.close
    running.inbox.receive({
      messageId: 'm1',
      platform: 'discord',
      scene: SCENE,
      senderId: 'u1',
      senderName: 'Ada',
      text: 'hello',
      timestamp: 1_700_000_000_000,
    })

    const result = await callTool(running.client, 'erase_message', {
      messageId: 'm1',
      scene: SCENE,
    })

    expect(result.isError).toBeFalsy()
    expect(running.inbox.checkEvents(null).events).toEqual([])

    const readOnly = await startServer({ readOnly: true })
    try {
      const listed = await readOnly.client.listTools()
      expect(listed.tools.map(tool => tool.name)).toEqual(['history'])
    }
    finally {
      await readOnly.close()
    }
  })
})
