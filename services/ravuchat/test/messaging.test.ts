import { describe, expect, it } from 'vitest'

import { createMessaging, emojiForPlatform, splitMessageText } from '../src/messaging'
import { createFakeAdapter, fakeMessage } from './helpers'

const SCENE = 'discord:@me:dm-1'

describe('writes', () => {
  it('reports a timed-out write as unknown and not retried', async () => {
    const { adapter } = createFakeAdapter('discord')
    let attempts = 0
    adapter.postMessage = async () => {
      attempts += 1
      return new Promise<never>(() => {})
    }
    adapter.editMessage = async () => new Promise<never>(() => {})
    adapter.deleteMessage = async () => new Promise<never>(() => {})
    const messaging = createMessaging([adapter], { timeoutMs: 20 })

    await expect(messaging.post(SCENE, { markdown: 'hello' }))
      .rejects
      .toThrow('the send timed out after 20 ms, so its outcome is unknown and it was not retried')
    await expect(messaging.edit(SCENE, 'm1', { markdown: 'edited' }))
      .rejects
      .toThrow('the edit timed out after 20 ms, so its outcome is unknown and it was not retried')
    await expect(messaging.unsend(SCENE, 'm1'))
      .rejects
      .toThrow('the unsend timed out after 20 ms, so its outcome is unknown and it was not retried')
    expect(attempts).toBe(1)
  })
})

describe('message limits and emoji', () => {
  it('splits long text into chunks no longer than the platform UTF-16 limit without breaking surrogate pairs', () => {
    for (const chunk of splitMessageText('a'.repeat(4500), 2000))
      expect(chunk.length).toBeLessThanOrEqual(2000)
    expect(splitMessageText('a'.repeat(4500), 2000)).toHaveLength(3)
    const emojis = '👍'.repeat(1500)
    const emojiChunks = splitMessageText(emojis, 2000)
    expect(emojiChunks).toHaveLength(2)
    for (const chunk of emojiChunks)
      expect(chunk.length).toBeLessThanOrEqual(2000)
    expect(emojiChunks.join('')).toBe(emojis)
    const withNewline = `${'a'.repeat(1990)}\n${'b'.repeat(500)}`
    const chunks = splitMessageText(withNewline, 2000)
    expect(chunks[0]).toBe(`${'a'.repeat(1990)}\n`)
    expect(chunks.join('')).toBe(withNewline)
  })

  it('rejects an edit over the Discord UTF-16 limit without calling the adapter', async () => {
    const { adapter } = createFakeAdapter('discord')
    let edits = 0
    adapter.editMessage = async () => {
      edits += 1
      return { id: 'own-1', raw: {}, threadId: SCENE }
    }
    const messaging = createMessaging([adapter])

    await expect(messaging.edit(SCENE, 'm1', {
      markdown: 'a'.repeat(2001),
    }))
      .rejects
      .toThrow(/discord.*2000/)
    await expect(messaging.edit(SCENE, 'm1', {
      markdown: '👍'.repeat(1001),
    }))
      .rejects
      .toThrow(/discord.*2000/)
    expect(edits).toBe(0)
  })

  it('normalizes emoji for each platform', async () => {
    const cases: [string, string, string][] = [
      ['👍', '+1', '👍'],
      [':thumbsup:', '+1', '👍'],
      [':thumbs_up:', '+1', '👍'],
      ['thumbs_up', '+1', '👍'],
      [':heart:', 'heart', '\u2764\uFE0F'],
      [':fire:', 'fire', '🔥'],
    ]
    for (const platform of ['discord', 'slack', 'matrix']) {
      const { adapter } = createFakeAdapter(platform)
      const scene = `${platform}:@me:dm-1`
      const reacted: string[] = []
      const removed: string[] = []
      adapter.addReaction = async (_threadId, _messageId, emoji) => {
        reacted.push(String(emoji))
      }
      adapter.removeReaction = async (_threadId, _messageId, emoji) => {
        removed.push(String(emoji))
      }
      const messaging = createMessaging([adapter])
      for (const [input] of cases)
        await messaging.react(scene, 'm1', input)
      await messaging.removeReaction(scene, 'm1', '👍')
      const expected = cases.map(([, slack, other]) => platform === 'slack'
        ? slack
        : other)
      expect(reacted).toEqual(expected)
      expect(removed).toEqual([
        platform === 'slack'
          ? '+1'
          : '👍',
      ])
      expect(emojiForPlatform(':thumbsup:', platform)).toBe(platform === 'slack'
        ? '+1'
        : '👍')
    }
  })
})

describe('typing', () => {
  it('swallows a typing failure', async () => {
    const { adapter } = createFakeAdapter('discord')
    adapter.startTyping = async () => {
      throw new Error('typing is unavailable')
    }
    const messaging = createMessaging([adapter])

    await expect(messaging.startTyping(SCENE)).resolves.toBeUndefined()
  })
})

describe('history', () => {
  it('passes pagination options and returns attachments and edited state', async () => {
    const { adapter } = createFakeAdapter('discord')
    const calls: unknown[] = []
    adapter.fetchMessages = async (threadId, options) => {
      calls.push({ options, threadId })
      return {
        messages: [
          fakeMessage({
            attachments: [
              { name: 'a.png', type: 'image' },
              { name: 'voice.ogg', type: 'audio' },
              { type: 'video' },
            ],
            edited: true,
            id: 'm1',
            text: 'hello',
            threadId,
          }),
          fakeMessage({
            attachments: [
              { name: 'report.pdf', type: 'file' },
            ],
            id: 'm2',
            text: 'see',
            threadId,
          }),
        ],
        nextCursor: 'older-1',
      }
    }
    const messaging = createMessaging([adapter])

    const page = await messaging.history(SCENE, {
      cursor: 'newer-1',
      direction: 'forward',
      limit: 10,
    })

    expect(calls).toEqual([
      {
        options: { cursor: 'newer-1', direction: 'forward', limit: 10 },
        threadId: SCENE,
      },
    ])
    expect(page).toEqual({
      entries: [
        {
          attachments: [
            { name: 'a.png', type: 'image' },
            { name: 'voice.ogg', type: 'audio' },
            { type: 'video' },
          ],
          edited: true,
          id: 'm1',
          senderId: 'u1',
          senderName: 'Ada',
          sentAt: 1_700_000_000_000,
          text: 'hello',
        },
        {
          attachments: [
            { name: 'report.pdf', type: 'file' },
          ],
          edited: false,
          id: 'm2',
          senderId: 'u1',
          senderName: 'Ada',
          sentAt: 1_700_000_000_000,
          text: 'see',
        },
      ],
      nextCursor: 'older-1',
    })
  })

  it('reads a channel through the channel history method', async () => {
    const { adapter } = createFakeAdapter('discord')
    const calls: unknown[] = []
    adapter.channelIdFromThreadId = (threadId: string) => `channel-of-${threadId}`
    adapter.fetchChannelMessages = async (channelId, options) => {
      calls.push({ channelId, options })
      return { messages: [], nextCursor: 'next-channel' }
    }
    adapter.fetchMessages = async () => {
      throw new Error('thread history should not be called')
    }
    const messaging = createMessaging([adapter])

    const page = await messaging.history('discord:guild:chan:thread', { limit: 5, scope: 'channel' })

    expect(calls).toEqual([
      {
        channelId: 'channel-of-discord:guild:chan:thread',
        options: { limit: 5 },
      },
    ])
    expect(page).toEqual({ entries: [], nextCursor: 'next-channel' })
  })

  it('falls back to channel history for a Slack DM with no thread timestamp', async () => {
    const { adapter } = createFakeAdapter('slack')
    const calls: unknown[] = []
    adapter.decodeThreadId = () => ({ channel: 'D1', threadTs: '' })
    adapter.channelIdFromThreadId = (threadId: string) => {
      calls.push({ channelFrom: threadId })
      return 'D1'
    }
    adapter.fetchChannelMessages = async (channelId, options) => {
      calls.push({ channelId, options })
      return {
        messages: [
          fakeMessage({ id: 'm1', text: 'hi', threadId: 'slack:D1:' }),
        ],
      }
    }
    adapter.fetchMessages = async () => {
      throw new Error('thread history should not be called for a Slack DM')
    }
    const messaging = createMessaging([adapter])

    const page = await messaging.history('slack:D1:', { limit: 5 })

    expect(calls).toEqual([
      { channelFrom: 'slack:D1:' },
      {
        channelId: 'D1',
        options: { limit: 5 },
      },
    ])
    expect(page.entries).toHaveLength(1)
    expect(page.entries[0]?.text).toBe('hi')
  })

  it('uses fullName for history senders, falling back to userName', async () => {
    const { adapter } = createFakeAdapter('discord')
    adapter.fetchMessages = async threadId => ({
      messages: [
        fakeMessage({
          id: 'm1',
          senderFullName: 'Ada Lovelace',
          senderUserName: 'ada',
          text: 'a',
          threadId,
        }),
        fakeMessage({
          id: 'm2',
          senderFullName: '',
          senderUserName: 'ada',
          text: 'b',
          threadId,
        }),
      ],
    })
    const messaging = createMessaging([adapter])

    const page = await messaging.history(SCENE, { limit: 5 })

    expect(page.entries.map(entry => entry.senderName)).toEqual(['Ada Lovelace', 'ada'])
  })

  it('refuses channel history when the adapter has no channel reader', async () => {
    const { adapter } = createFakeAdapter('discord')
    const messaging = createMessaging([adapter])

    await expect(messaging.history(SCENE, { limit: 5, scope: 'channel' }))
      .rejects
      .toThrow('the discord adapter cannot read channel messages')
  })
})
