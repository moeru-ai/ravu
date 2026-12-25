import type { EventOccurrence, PollResult } from '@ravu/mcp-events'

import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { openStoreDatabase, readState, writeState } from '../src/store/database'
import {
  callTool,
  createFakeBotApi,
  makeDirectory,
  pollEvents,
  removeDirectory,
  resultText,
  startRavugram,
} from './helpers'

const IDLE_CLOSE_MS = 600_000

const idleClock = (dir: string) => {
  const db = openStoreDatabase(join(dir, 'ravugram.db'))
  db.run('PRAGMA busy_timeout = 5000')
  const usedAt = (): number | undefined => readState(db, 'open_scene_used_at')
  return {
    close: () => db.close(),
    idleFor: (): number => Date.now() - (usedAt() ?? 0),
    setUsedAgo: (ms: number): void => writeState(db, 'open_scene_used_at', Date.now() - ms),
    usedAt,
  }
}

const eventText = (event: EventOccurrence): string => (event.data as { text: string }).text

const chatsSection = (snapshot: string): string => snapshot.split('\n\nOpen:')[0]

describe('focus, notifications and seen', () => {
  let dir: string
  let bot: ReturnType<typeof createFakeBotApi>

  beforeEach(() => {
    dir = makeDirectory()
    bot = createFakeBotApi()
  })

  afterEach(async () => {
    await bot.stop()
    removeDirectory(dir)
  })

  const start = async (config: Partial<Parameters<typeof startRavugram>[0]['config']> = {}) => startRavugram({
    apiRoot: bot.apiRoot,
    config: {
      allowUserIds: [1, 2],
      chatIdleCloseMs: IDLE_CLOSE_MS,
      ownerUserId: 1,
      quietWindowCapMs: 5000,
      quietWindowMs: 20,
      sendPacingCapMs: 20,
      sendPacingMsPerChar: 1,
      sendTimeoutMs: 500,
      sendTypingIntervalMs: 20,
      ...config,
    },
    dir,
  })

  const waitForEvents = async (client: Parameters<typeof pollEvents>[0], count: number): Promise<PollResult> => {
    let events = await pollEvents(client, null)
    await vi.waitFor(async () => {
      events = await pollEvents(client, null)
      expect(events.events).toHaveLength(count)
    }, { timeout: 5000 })
    return events
  }

  it('pushes an open chat in full, pushes another chat as a notification, and clears unread when opened', async () => {
    const ravugram = await start()
    try {
      bot.push({
        chatId: 123,
        messageId: 1,
        senderId: 1,
        senderName: 'RAVU',
        text: 'first',
      })
      await vi.waitFor(async () => {
        expect(resultText(await callTool(ravugram.client, 'snapshot'))).toContain('chat=123')
      })
      await callTool(ravugram.client, 'open', { chat_id: 123 })

      bot.push({
        chatId: 123,
        messageId: 2,
        senderId: 1,
        senderName: 'RAVU',
        text: 'in full',
      })
      bot.push({
        chatId: 456,
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
        text: 'elsewhere',
      })
      const events = await waitForEvents(ravugram.client, 3)

      expect(eventText(events.events[1])).toBe('chat=123 #2 "RAVU" user=1 owner: in full')
      expect(eventText(events.events[2])).toBe('[notification] chat=456 #1 "Lin" user=2: elsewhere')
      expect(events.events[1]._meta).toEqual({
        'ravu/owners': ['1'],
        'ravu/people': ['1'],
        'ravu/scene': '123',
      })
      expect(events.events[2]._meta).toEqual({
        'ravu/people': ['2'],
        'ravu/scene': '456',
      })

      const snapshot = resultText(await callTool(ravugram.client, 'snapshot'))
      expect(snapshot).toContain('chat=123 "RAVU" open')
      expect(snapshot).toContain('chat=456 "Lin" unread=1')
      expect(chatsSection(snapshot)).toMatch(/^Chats\nchat=456 "Lin" unread=1 latest=#1 \d\d:\d\d "elsewhere"\nchat=123 "RAVU" open$/)

      expect(resultText(await callTool(ravugram.client, 'open', { chat_id: 456 }))).toContain('elsewhere')
      expect(resultText(await callTool(ravugram.client, 'snapshot'))).not.toContain('unread=')
    }
    finally {
      await ravugram.close()
    }
  })

  it('closes an idle chat, keeps it open while used, and moves to the chat she speaks in', async () => {
    const ravugram = await start({ chatIdleCloseMs: IDLE_CLOSE_MS })
    try {
      bot.push({
        chatId: 123,
        messageId: 1,
        senderId: 1,
        senderName: 'RAVU',
        text: 'first',
      })
      await vi.waitFor(async () => {
        expect(resultText(await callTool(ravugram.client, 'snapshot'))).toContain('chat=123')
      })
      await callTool(ravugram.client, 'open', { chat_id: 123 })

      const clock = idleClock(dir)
      try {
        clock.setUsedAgo(IDLE_CLOSE_MS / 2)
        expect(resultText(await callTool(ravugram.client, 'snapshot'))).toContain('chat=123 "RAVU" open')
        expect(clock.idleFor()).toBeLessThan(IDLE_CLOSE_MS / 2)

        clock.setUsedAgo(IDLE_CLOSE_MS / 2)
        const elsewhere = await callTool(ravugram.client, 'send', { chat_id: 456, text: 'other chat' })
        expect(elsewhere.isError).not.toBe(true)
        expect(clock.idleFor()).toBeLessThan(IDLE_CLOSE_MS / 2)
        expect(resultText(await callTool(ravugram.client, 'snapshot'))).not.toContain('chat=123 "RAVU" open')

        clock.setUsedAgo(IDLE_CLOSE_MS + 1)
        const closed = await callTool(ravugram.client, 'send', { text: 'too late' })
        expect(closed.isError).toBe(true)
        expect(resultText(closed)).toContain('No chat is open')
      }
      finally {
        clock.close()
      }
    }
    finally {
      await ravugram.close()
    }
  })

  it('cuts a notification, shows a photo with its caption, and collapses a burst with a carried count', async () => {
    const ravugram = await start({ quietWindowMs: 1200 })
    try {
      const long = 'x'.repeat(250)
      bot.push({
        chatId: 900,
        messageId: 1,
        senderId: 1,
        senderName: 'RAVU',
        text: long,
      })
      bot.push({
        caption: 'a cat',
        chatId: 901,
        messageId: 1,
        photo: true,
        senderId: 1,
        senderName: 'RAVU',
      })
      const first = await waitForEvents(ravugram.client, 2)
      expect(eventText(first.events[0])).toBe(`[notification] chat=900 #1 "RAVU" user=1 owner: ${'x'.repeat(200)}…`)
      expect(eventText(first.events[1])).toBe('[notification] chat=901 #1 "RAVU" user=1 owner: [photo] a cat')

      for (let index = 1; index <= 15; index++) {
        bot.push({
          chatId: 902,
          messageId: index,
          senderId: 2,
          senderName: 'Lin',
          text: `burst ${index}`,
        })
      }
      const events = await waitForEvents(ravugram.client, 5)
      const burst = events.events.filter(event => (event.data as { chatId: number }).chatId === 902)
      expect(burst).toHaveLength(3)
      expect(burst.map(event => (event.data as { messageId: number }).messageId)).toEqual([13, 14, 15])
      expect(eventText(burst[0])).toBe('[notification] (+12 earlier) chat=902 #13 "Lin" user=2: burst 13')
      expect(eventText(burst[2])).toBe('[notification] chat=902 #15 "Lin" user=2: burst 15')
    }
    finally {
      await ravugram.close()
    }
  })
})
