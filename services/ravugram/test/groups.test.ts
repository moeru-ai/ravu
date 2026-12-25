import type { EventOccurrence } from '@ravu/mcp-events'

import { Buffer } from 'node:buffer'
import { join } from 'node:path'

import { fromJsonSchema } from '@modelcontextprotocol/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { openStoreDatabase, writeState } from '../src/store/database'
import {
  callTool,
  createFakeBotApi,
  FAKE_BOT_ID,
  FAKE_BOT_USERNAME,
  makeDirectory,
  pollEvents,
  removeDirectory,
  resultText,
  startRavugram,
} from './helpers'

const botName = `@${FAKE_BOT_USERNAME}`

const eventText = (event: EventOccurrence): string => (event.data as { text: string }).text

describe('group chat', () => {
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
      allowGroupIds: [-1001],
      allowUserIds: [1, 2, 3],
      chatIdleCloseMs: 600_000,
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

  const events = async (client: Parameters<typeof pollEvents>[0], name = 'message'): Promise<EventOccurrence[]> =>
    (await pollEvents(client, null, name)).events

  const waitForEventCount = async (client: Parameters<typeof pollEvents>[0], count: number, name = 'message'): Promise<EventOccurrence[]> => {
    let found: EventOccurrence[] = []
    await vi.waitFor(async () => {
      found = await events(client, name)
      expect(found).toHaveLength(count)
    }, { timeout: 5000 })
    return found
  }

  const waitForUnread = async (client: Parameters<typeof callTool>[0], scene: string, unread: number): Promise<void> => {
    await vi.waitFor(async () => {
      const snapshot = resultText(await callTool(client, 'snapshot'))
      expect(snapshot).toContain(`chat=${scene} `)
      expect(snapshot).toMatch(new RegExp(`chat=${scene} .*unread=${unread}\\b`))
    }, { timeout: 5000 })
  }

  const pushGroup = (message: Omit<Parameters<typeof bot.push>[0], 'chatId' | 'chatType'>): number => bot.push({
    chatId: -1001,
    chatType: 'supergroup',
    ...message,
  })

  it('reports a tap on her button in a private chat and in a group, and answers every tap', async () => {
    const ravugram = await start()
    try {
      const buttons = [
        { data: 'yes', text: 'Yes' },
        { data: 'no', text: 'Not now' },
      ]
      bot.pushCallback({
        buttons,
        chatId: 1,
        data: 'yes',
        messageId: 5,
        senderId: 1,
        senderName: 'RAVU',
      })
      const tapped = await waitForEventCount(ravugram.client, 1)
      expect(eventText(tapped[0])).toBe('[notification] chat=1 #5 "RAVU" user=1 owner: [tapped "Yes"]')

      bot.pushCallback({
        buttons,
        chatId: 1,
        data: 'no',
        messageId: 5,
        senderId: 9,
        senderName: 'stranger',
      })
      bot.pushCallback({
        buttons,
        chatId: -1001,
        chatType: 'supergroup',
        data: 'no',
        messageId: 6,
        senderId: 2,
        senderName: 'Lin',
      })
      const group = await waitForEventCount(ravugram.client, 2)
      expect(eventText(group[1])).toBe('[notification] chat=-1001 #6 "Lin" user=2: [tapped "Not now"]')
      await vi.waitFor(() => {
        expect(bot.methods.filter(method => method === 'answerCallbackQuery')).toHaveLength(3)
      }, { timeout: 5000 })
    }
    finally {
      await ravugram.close()
    }
  })

  it('lets members of an allowed group speak there and write privately when the owner allows group members', async () => {
    bot = createFakeBotApi({
      groupMembers: [2, 7],
    })
    const ravugram = await start({ allowGroupMembers: true, allowUserIds: undefined })
    try {
      pushGroup({
        messageId: 1,
        senderId: 7,
        senderName: 'Lin',
        text: `${botName} hi`,
      })
      const grouped = await waitForEventCount(ravugram.client, 1)
      expect(eventText(grouped[0])).toBe(`[notification] chat=-1001 #1 "Lin" user=7: ${botName} hi`)

      bot.push({
        chatId: 99,
        messageId: 1,
        senderId: 9,
        senderName: 'stranger',
        text: 'let me in',
      })
      bot.push({
        chatId: 2,
        messageId: 1,
        senderId: 2,
        senderName: 'Ming',
        text: 'hello in private',
      })
      const direct = await waitForEventCount(ravugram.client, 2)
      expect(eventText(direct[1])).toContain('"Ming" user=2: hello in private')
      expect(eventText(direct[1])).not.toContain('let me in')
    }
    finally {
      await ravugram.close()
    }
  })

  it('keeps an allowed group quiet until a ping, which carries the unread messages before it', async () => {
    const ravugram = await start({
      groupPingNames: ['Blue'],
    })
    try {
      pushGroup({
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
        text: 'hello everyone',
      })
      await waitForUnread(ravugram.client, '-1001', 1)
      pushGroup({
        messageId: 6,
        senderId: 3,
        senderName: 'Ming',
        text: 'me too',
      })
      await waitForUnread(ravugram.client, '-1001', 2)
      expect(resultText(await callTool(ravugram.client, 'snapshot'))).toMatch(/chat=-1001 "Ming" unread=2 from "Ming", "Lin" latest=#6 \d\d:\d\d "me too"/)
      expect(await events(ravugram.client)).toHaveLength(0)

      pushGroup({
        messageId: 2,
        senderId: 2,
        senderName: 'Lin',
        text: `${botName} are you there`,
      })
      const mentioned = await waitForEventCount(ravugram.client, 1)
      expect(eventText(mentioned[0])).toMatch(new RegExp(`^\\[notification\\] chat=-1001 #2 "Lin" user=2: ${botName} are you there\nUnread before it:\n#1 "Lin" user=2 \\d\\d:\\d\\d: hello everyone\n#6 "Ming" user=3 \\d\\d:\\d\\d: me too$`))
      expect(resultText(await callTool(ravugram.client, 'snapshot'))).not.toContain('unread=')
      expect(mentioned[0]._meta).toEqual({
        'ravu/people': ['2'],
        'ravu/scene': '-1001',
      })

      pushGroup({
        messageId: 3,
        senderId: 3,
        senderName: 'Ming',
        text: 'Blue look at this',
      })
      const named = await waitForEventCount(ravugram.client, 2)
      expect(eventText(named[1])).toBe('[notification] chat=-1001 #3 "Ming" user=3: Blue look at this')

      pushGroup({
        messageId: 4,
        replyToMessageId: 1,
        replyToSenderId: FAKE_BOT_ID,
        senderId: 2,
        senderName: 'Lin',
        text: 'what do you think',
      })
      const replied = await waitForEventCount(ravugram.client, 3)
      expect(eventText(replied[2])).toBe('[notification] chat=-1001 #4 "Lin" user=2: [reply to #1: "hello everyone"] what do you think')

      const opened = await callTool(ravugram.client, 'open', { chat_id: -1001 })
      expect(resultText(opened)).toContain('#1 "Lin" user=2')
      expect(resultText(opened)).toContain('hello everyone')
      expect(resultText(await callTool(ravugram.client, 'snapshot'))).not.toContain('unread=')

      pushGroup({
        messageId: 5,
        senderId: 2,
        senderName: 'Lin',
        text: `${botName} still there?`,
      })
      const live = await waitForEventCount(ravugram.client, 4)
      expect(eventText(live[3])).toBe(`chat=-1001 #5 "Lin" user=2: ${botName} still there?`)
    }
    finally {
      await ravugram.close()
    }
  })

  it('leaves a group that is not on the allow list, and leaves when added to one', async () => {
    const ravugram = await start({
      allowGroupIds: [-2001],
    })
    try {
      bot.push({
        chatId: -2002,
        chatType: 'supergroup',
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
        text: `${botName} hello`,
      })
      await vi.waitFor(() => expect(bot.leftChats).toContain(-2002), { timeout: 5000 })

      bot.pushMembership({
        chatId: -2003,
        chatType: 'supergroup',
        status: 'member',
      })
      await vi.waitFor(() => expect(bot.leftChats).toContain(-2003), { timeout: 5000 })

      expect(resultText(await callTool(ravugram.client, 'snapshot'))).toBe('No chats.')
      expect(await events(ravugram.client)).toHaveLength(0)
    }
    finally {
      await ravugram.close()
    }
  })

  it('gives each forum topic its own Scene, and sends to the topic by its scene id', async () => {
    const ravugram = await start()
    try {
      pushGroup({
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
        text: 'in five',
        threadId: 5,
      })
      pushGroup({
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
        text: 'in six',
        threadId: 6,
      })
      await waitForUnread(ravugram.client, '-1001:5', 1)
      await waitForUnread(ravugram.client, '-1001:6', 1)
      expect(await events(ravugram.client)).toHaveLength(0)

      pushGroup({
        messageId: 2,
        senderId: 2,
        senderName: 'Lin',
        text: `${botName} topic five`,
        threadId: 5,
      })
      const pinged = await waitForEventCount(ravugram.client, 1)
      expect(pinged[0]._meta).toEqual({
        'ravu/people': ['2'],
        'ravu/scene': '-1001:5',
      })
      expect(pinged[0].data).toMatchObject({ chatId: -1001 })

      const opened = await callTool(ravugram.client, 'open', { chat_id: '-1001:6' })
      expect(resultText(opened)).toContain('in six')
      expect(resultText(opened)).not.toContain('in five')
      expect(eventText(pinged[0])).toContain('in five')
      expect(eventText(pinged[0])).not.toContain('in six')
      expect(resultText(await callTool(ravugram.client, 'snapshot'))).toMatch(/^chat=-1001:5 "Lin"$/m)

      const sent = await callTool(ravugram.client, 'send', { chat_id: '-1001:5', text: 'here in five' })
      expect(sent.isError).not.toBe(true)
      expect(bot.sent.at(-1)).toMatchObject({
        chat_id: -1001,
        message_thread_id: 5,
        text: 'here in five',
      })

      const replied = await callTool(ravugram.client, 'send', {
        chat_id: -1001,
        reply_parameters: { message_id: 2 },
        text: 'answering in five',
      })
      expect(replied.isError).not.toBe(true)
      expect(bot.sent.at(-1)).toMatchObject({
        chat_id: -1001,
        message_thread_id: 5,
        reply_parameters: { message_id: 2 },
        text: 'answering in five',
      })
    }
    finally {
      await ravugram.close()
    }
  })

  it('opens a message by its t.me/c/ link, reading topic 1 as General', async () => {
    const ravugram = await start()
    try {
      pushGroup({
        messageId: 7,
        senderId: 2,
        senderName: 'Lin',
        text: 'in general',
      })
      pushGroup({
        messageId: 8,
        senderId: 2,
        senderName: 'Lin',
        text: 'in five',
        threadId: 5,
      })
      await waitForUnread(ravugram.client, '-1001:5', 1)

      expect(resultText(await callTool(ravugram.client, 'open', { link: 'https://t.me/c/1/1/7' }))).toContain('in general')
      expect(resultText(await callTool(ravugram.client, 'open', { link: 'https://t.me/c/1/5/8' }))).toContain('in five')
      expect(resultText(await callTool(ravugram.client, 'open', { link: 'https://t.me/c/1/7' }))).toContain('in general')

      const missing = await callTool(ravugram.client, 'open', { link: 'https://t.me/c/1/1/99' })
      expect(missing.isError).toBe(true)
      expect(resultText(missing)).toContain('Only the messages this bot received are kept')
      expect((await callTool(ravugram.client, 'open', { link: 'https://t.me/somegroup/7' })).isError).toBe(true)
    }
    finally {
      await ravugram.close()
    }
  })

  it('names the forwarder as the actor and states the origin separately', async () => {
    const ravugram = await start()
    try {
      bot.push({
        chatId: 7,
        forwardFrom: {
          id: 2,
          name: 'Lin',
          type: 'user',
        },
        messageId: 1,
        senderId: 1,
        senderName: 'RAVU',
        text: 'the library opens at nine',
      })
      const forwarded = await waitForEventCount(ravugram.client, 1)
      expect(eventText(forwarded[0]))
        .toBe('[notification] chat=7 #1 "RAVU" user=1 owner: [forwarded from "Lin" user=2] the library opens at nine')
    }
    finally {
      await ravugram.close()
    }
  })

  it('pushes an edit as an event naming its target, and keeps a quiet group edit unsent', async () => {
    const ravugram = await start()
    try {
      bot.push({
        chatId: 7,
        messageId: 1,
        senderId: 1,
        senderName: 'RAVU',
        text: 'the libary opens at nine',
      })
      await waitForEventCount(ravugram.client, 1)
      bot.pushEdit({
        chatId: 7,
        messageId: 1,
        senderId: 1,
        senderName: 'RAVU',
        text: 'the library opens at nine',
      })
      const edited = await waitForEventCount(ravugram.client, 2)
      expect(eventText(edited[1])).toBe('[notification] chat=7 #1 "RAVU" user=1 owner (edit): the library opens at nine')

      pushGroup({
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
        text: 'typo',
      })
      await waitForUnread(ravugram.client, '-1001', 1)
      bot.pushEdit({
        chatId: -1001,
        chatType: 'supergroup',
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
        text: 'fixed',
      })
      await vi.waitFor(async () => {
        const found = await callTool(ravugram.client, 'search', { chat_id: -1001, query: 'fixed' })
        expect(resultText(found)).toContain('fixed')
      }, { timeout: 5000 })
      expect(await events(ravugram.client)).toHaveLength(2)
      expect(resultText(await callTool(ravugram.client, 'open', { chat_id: -1001 }))).toContain('(edited)')
    }
    finally {
      await ravugram.close()
    }
  })

  it('coalesces an album into one event that carries every photo', async () => {
    const ravugram = await start({ quietWindowMs: 1000 })
    try {
      const lows = ['one', 'two', 'three'].map((name, index) => {
        const bytes = Buffer.from(`photo ${name}`)
        bot.addFile(`low-${index}`, bytes, 'image/jpeg')
        bot.addFile(`full-${index}`, bytes, 'image/jpeg')
        return bytes.toString('base64')
      })
      for (const [index] of lows.entries()) {
        bot.push({
          chatId: 7,
          mediaGroupId: 'album-1',
          messageId: index + 1,
          photo: {
            fileIds: [`low-${index}`, `full-${index}`],
          },
          senderId: 1,
          senderName: 'RAVU',
        })
      }
      const album = await waitForEventCount(ravugram.client, 1)
      expect(eventText(album[0])).toBe('[notification] (+2 earlier) chat=7 #3 "RAVU" user=1 owner: [photo]')
      expect((album[0].data as { content?: { data: string }[] }).content?.map(block => block.data)).toEqual(lows)
    }
    finally {
      await ravugram.close()
    }
  })

  it('caps the pings a block-list stranger can push', async () => {
    const ravugram = await start({
      allowUserIds: undefined,
      blockUserIds: [9],
      strangerPingsPerMinute: 2,
    })
    try {
      pushGroup({
        messageId: 1,
        senderId: 5,
        senderName: 'stranger',
        text: `${botName} one`,
      })
      await waitForEventCount(ravugram.client, 1)
      pushGroup({
        messageId: 2,
        senderId: 5,
        senderName: 'stranger',
        text: `${botName} two`,
      })
      await waitForEventCount(ravugram.client, 2)
      pushGroup({
        messageId: 3,
        senderId: 5,
        senderName: 'stranger',
        text: `${botName} three`,
      })
      await waitForUnread(ravugram.client, '-1001', 1)
      expect(await events(ravugram.client)).toHaveLength(2)
    }
    finally {
      await ravugram.close()
    }
  })

  it('pushes every message in an open group and marks it read, and stops non-pings when closed', async () => {
    const ravugram = await start({ chatIdleCloseMs: 600_000 })
    try {
      pushGroup({
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
        text: 'before opening',
      })
      await waitForUnread(ravugram.client, '-1001', 1)
      expect(await events(ravugram.client)).toHaveLength(0)

      await callTool(ravugram.client, 'open', { chat_id: -1001 })
      pushGroup({
        messageId: 2,
        senderId: 2,
        senderName: 'Lin',
        text: 'follow-up without ping',
      })
      const second = await waitForEventCount(ravugram.client, 1)
      expect(eventText(second[0])).toBe('chat=-1001 #2 "Lin" user=2: follow-up without ping')
      expect(resultText(await callTool(ravugram.client, 'snapshot'))).not.toContain('unread=')

      pushGroup({
        messageId: 3,
        senderId: 3,
        senderName: 'Ming',
        text: `${botName} ping while open`,
      })
      const third = await waitForEventCount(ravugram.client, 2)
      expect(eventText(third[1])).toBe(`chat=-1001 #3 "Ming" user=3: ${botName} ping while open`)
      expect(eventText(third[1])).not.toContain('Unread before it:')

      bot.push({
        chatId: 1,
        messageId: 1,
        senderId: 1,
        senderName: 'RAVU',
        text: 'private chat',
      })
      await waitForEventCount(ravugram.client, 3)
      await callTool(ravugram.client, 'open', { chat_id: 1 })
      pushGroup({
        messageId: 4,
        senderId: 2,
        senderName: 'Lin',
        text: 'after switching away',
      })
      await waitForUnread(ravugram.client, '-1001', 1)
      expect(await events(ravugram.client)).toHaveLength(3)

      await callTool(ravugram.client, 'open', { chat_id: -1001 })
      const db = openStoreDatabase(join(dir, 'ravugram.db'))
      try {
        db.run('PRAGMA busy_timeout = 5000')
        writeState(db, 'open_scene_used_at', Date.now() - 600_001)
      }
      finally {
        db.close()
      }
      pushGroup({
        messageId: 5,
        senderId: 2,
        senderName: 'Lin',
        text: 'after idle close',
      })
      await waitForUnread(ravugram.client, '-1001', 1)
      expect(await events(ravugram.client)).toHaveLength(3)
    }
    finally {
      await ravugram.close()
    }
  })

  it('opens the group she answers a ping in, so the next message without a ping arrives in full', async () => {
    const ravugram = await start()
    try {
      pushGroup({
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
        text: `${botName} which input method do you use`,
      })
      await waitForEventCount(ravugram.client, 1)
      const answered = await callTool(ravugram.client, 'send', {
        chat_id: -1001,
        reply_parameters: { message_id: 1 },
        text: 'pinyin',
      })
      expect(answered.isError).not.toBe(true)

      pushGroup({
        messageId: 3,
        senderId: 2,
        senderName: 'Lin',
        text: 'I thought of a German pun',
      })
      const next = await waitForEventCount(ravugram.client, 2)
      expect(eventText(next[1])).toBe('chat=-1001 #3 "Lin" user=2: I thought of a German pun')
    }
    finally {
      await ravugram.close()
    }
  })

  it('pushes every message in an open forum topic only, and still caps stranger pings outside it', async () => {
    const ravugram = await start({
      allowUserIds: undefined,
      blockUserIds: [9],
      strangerPingsPerMinute: 1,
    })
    try {
      pushGroup({
        messageId: 1,
        senderId: 5,
        senderName: 'stranger',
        text: 'open topic seed',
        threadId: 5,
      })
      await waitForUnread(ravugram.client, '-1001:5', 1)
      await callTool(ravugram.client, 'open', { chat_id: '-1001:5' })

      pushGroup({
        messageId: 2,
        senderId: 5,
        senderName: 'stranger',
        text: 'talking in open topic',
        threadId: 5,
      })
      pushGroup({
        messageId: 3,
        senderId: 5,
        senderName: 'stranger',
        text: `${botName} ping in open topic`,
        threadId: 5,
      })
      const openEvents = await waitForEventCount(ravugram.client, 2)
      expect(eventText(openEvents[0])).toBe('chat=-1001:5 #2 "stranger" user=5: talking in open topic')
      expect(eventText(openEvents[1])).toBe(`chat=-1001:5 #3 "stranger" user=5: ${botName} ping in open topic`)
      expect(resultText(await callTool(ravugram.client, 'snapshot'))).not.toContain('unread=')

      pushGroup({
        messageId: 1,
        senderId: 5,
        senderName: 'stranger',
        text: 'other topic non-ping',
        threadId: 6,
      })
      await waitForUnread(ravugram.client, '-1001:6', 1)

      pushGroup({
        messageId: 2,
        senderId: 5,
        senderName: 'stranger',
        text: `${botName} first outside ping`,
        threadId: 6,
      })
      await waitForEventCount(ravugram.client, 3)

      pushGroup({
        messageId: 3,
        senderId: 5,
        senderName: 'stranger',
        text: `${botName} second outside ping`,
        threadId: 6,
      })
      await waitForUnread(ravugram.client, '-1001:6', 1)
      expect(await events(ravugram.client)).toHaveLength(3)
    }
    finally {
      await ravugram.close()
    }
  })

  it('registers preview beside message, pushes followed group non-pings as collapsed previews without marking read, and stops on mute', async () => {
    const ravugram = await start({ quietWindowMs: 1200 })
    try {
      const listed = await ravugram.client.request({
        method: 'events/list',
        params: {},
      }, fromJsonSchema({ type: 'object' })) as { events: { description?: string, name: string }[] }
      expect(listed.events.map(event => event.name)).toEqual([
        'message',
        'preview',
      ])
      expect(listed.events.every(event => typeof event.description === 'string' && event.description.length > 0 && !event.description.includes('\n'))).toBe(true)

      pushGroup({
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
        text: 'muted by default',
      })
      await waitForUnread(ravugram.client, '-1001', 1)
      expect(await events(ravugram.client, 'preview')).toHaveLength(0)

      await callTool(ravugram.client, 'boundaries', { action: 'unmute', chat_id: -1001 })
      for (let index = 2; index <= 6; index++) {
        pushGroup({
          messageId: index,
          senderId: 2,
          senderName: 'Lin',
          text: `preview ${index}`,
        })
      }
      const previews = await waitForEventCount(ravugram.client, 3, 'preview')
      expect(previews.every(event => event.name === 'preview')).toBe(true)
      expect(eventText(previews[0])).toBe('[notification] (+2 earlier) chat=-1001 #4 "Lin" user=2: preview 4')
      expect(eventText(previews[2])).toBe('[notification] chat=-1001 #6 "Lin" user=2: preview 6')
      expect(await events(ravugram.client, 'message')).toHaveLength(0)
      expect(resultText(await callTool(ravugram.client, 'snapshot'))).toContain('chat=-1001 "Lin" unread=6')

      pushGroup({
        messageId: 7,
        senderId: 3,
        senderName: 'Ming',
        text: `${botName} look here`,
      })
      const ping = await waitForEventCount(ravugram.client, 1, 'message')
      expect(ping[0].name).toBe('message')
      expect(eventText(ping[0])).toContain(`chat=-1001 #7 "Ming" user=3: ${botName} look here\nUnread before it:`)
      expect(resultText(await callTool(ravugram.client, 'snapshot'))).not.toContain('unread=')

      await callTool(ravugram.client, 'boundaries', { action: 'mute', chat_id: -1001 })
      pushGroup({
        messageId: 8,
        senderId: 2,
        senderName: 'Lin',
        text: 'muted again',
      })
      await waitForUnread(ravugram.client, '-1001', 1)
      expect(await events(ravugram.client, 'preview')).toHaveLength(3)
    }
    finally {
      await ravugram.close()
    }
  })

  it('counts stranger previews against the same per-account rate cap as stranger pings', async () => {
    const ravugram = await start({
      allowUserIds: undefined,
      blockUserIds: [9],
      strangerPingsPerMinute: 2,
    })
    try {
      await callTool(ravugram.client, 'boundaries', { action: 'unmute', chat_id: -1001 })
      pushGroup({
        messageId: 1,
        senderId: 5,
        senderName: 'stranger',
        text: 'first preview',
      })
      await waitForEventCount(ravugram.client, 1, 'preview')

      pushGroup({
        messageId: 2,
        senderId: 5,
        senderName: 'stranger',
        text: `${botName} one ping`,
      })
      await waitForEventCount(ravugram.client, 1, 'message')

      pushGroup({
        messageId: 3,
        senderId: 5,
        senderName: 'stranger',
        text: 'capped preview',
      })
      await waitForUnread(ravugram.client, '-1001', 1)
      expect(await events(ravugram.client, 'preview')).toHaveLength(1)
      expect(await events(ravugram.client, 'message')).toHaveLength(1)
    }
    finally {
      await ravugram.close()
    }
  })

  it('keeps another bot and a blocked member invisible', async () => {
    const ravugram = await start({
      blockUserIds: [9],
    })
    try {
      pushGroup({
        isBot: true,
        messageId: 1,
        senderId: 5,
        senderName: 'otherbot',
        text: `${botName} hello`,
      })
      pushGroup({
        messageId: 2,
        senderId: 9,
        senderName: 'blocked',
        text: `${botName} hello`,
      })
      await vi.waitFor(() => expect(bot.offsets).toContain(3), { timeout: 5000 })
      expect(resultText(await callTool(ravugram.client, 'snapshot'))).toBe('No chats.')
      expect(await events(ravugram.client)).toHaveLength(0)
    }
    finally {
      await ravugram.close()
    }
  })
})
