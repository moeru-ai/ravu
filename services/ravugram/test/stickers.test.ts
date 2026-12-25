import type { EventOccurrence } from '@ravu/mcp-events'

import { Buffer } from 'node:buffer'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  callTool,
  createFakeBotApi,
  makeDirectory,
  pollEvents,
  removeDirectory,
  resultText,
  startRavugram,
} from './helpers'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='

const eventText = (event: EventOccurrence): string => (event.data as { text: string }).text

describe('stickers, GIFs and reactions', () => {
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
      chatIdleCloseMs: 600_000,
      ownerUserId: 1,
      quietWindowCapMs: 5000,
      quietWindowMs: 500,
      sendPacingCapMs: 20,
      sendPacingMsPerChar: 1,
      sendTimeoutMs: 500,
      sendTypingIntervalMs: 20,
      ...config,
    },
    dir,
  })

  const events = async (client: Parameters<typeof pollEvents>[0]): Promise<EventOccurrence[]> =>
    (await pollEvents(client, null)).events

  const waitForEventCount = async (client: Parameters<typeof pollEvents>[0], count: number): Promise<EventOccurrence[]> => {
    let found: EventOccurrence[] = []
    await vi.waitFor(async () => {
      found = await events(client)
      expect(found).toHaveLength(count)
    }, { timeout: 5000 })
    return found
  }

  const pushSticker = (): void => {
    bot.addFile('cat-thumbnail', Buffer.from(png, 'base64'), 'image/jpeg')
    bot.addFile('cat-sticker', Buffer.from('webp'), 'image/webp')
    bot.addStickerSet('Cats', [
      {
        emoji: '🐱',
        fileId: 'cat-sticker',
        fileUniqueId: 'cat',
        setName: 'Cats',
        thumbnailFileId: 'cat-thumbnail',
      },
      {
        emoji: '🐶',
        fileId: 'dog-sticker',
        fileUniqueId: 'dog',
        setName: 'Cats',
      },
    ])
    bot.push({
      chatId: 7,
      messageId: 1,
      senderId: 1,
      senderName: 'RAVU',
      sticker: {
        emoji: '🐱',
        fileId: 'cat-sticker',
        fileUniqueId: 'cat',
        setName: 'Cats',
        thumbnailFileId: 'cat-thumbnail',
      },
    })
  }

  it('shows a received sticker with its emoji and set, and keeps it with her own words', async () => {
    const ravugram = await start()
    try {
      pushSticker()
      const [sticker] = await waitForEventCount(ravugram.client, 1)
      expect(eventText(sticker)).toBe('[notification] chat=7 #1 "RAVU" user=1 owner: [sticker 🐱 set="Cats"]')
      expect((sticker.data as { content: unknown }).content).toEqual([
        {
          data: Buffer.from('webp').toString('base64'),
          mimeType: 'image/webp',
          type: 'image',
        },
      ])

      expect(resultText(await callTool(ravugram.client, 'stickers'))).toBe('sticker=1 🐱 set="Cats"')

      const set = resultText(await callTool(ravugram.client, 'stickers', { set: 'Cats' }))
      expect(set).toContain('sticker=1 🐱 set="Cats"')
      expect(set).toMatch(/sticker=\d+ 🐶 set="Cats"/)

      const viewed = await callTool(ravugram.client, 'view', { sticker: 1 })
      expect(viewed.isError).not.toBe(true)
      expect(viewed.content).toContainEqual({
        data: Buffer.from('webp').toString('base64'),
        mimeType: 'image/webp',
        type: 'image',
      })

      const saved = await callTool(ravugram.client, 'stickers', {
        description: 'a round cat',
        sticker: 1,
      })
      expect(resultText(saved)).toBe('sticker=1 🐱 set="Cats" words="a round cat"')
      expect(resultText(await callTool(ravugram.client, 'stickers', { saved: true }))).toContain('words="a round cat"')
      expect(resultText(await callTool(ravugram.client, 'stickers', { query: 'round' }))).toContain('sticker=1')
      expect(resultText(await callTool(ravugram.client, 'stickers', { query: '🐱' }))).toContain('sticker=1')
      const opened = await callTool(ravugram.client, 'open', { chat_id: 7 })
      expect(resultText(opened)).toContain('[sticker 🐱 set="Cats"]')
      expect(opened.content).toContainEqual({
        data: Buffer.from('webp').toString('base64'),
        mimeType: 'image/webp',
        type: 'image',
      })
    }
    finally {
      await ravugram.close()
    }
  })

  it('shows a video sticker without a thumbnail as its first frame', async () => {
    const webm = Bun.spawnSync([
      'ffmpeg',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=red:s=8x8:d=0.2',
      '-c:v',
      'libvpx-vp9',
      '-f',
      'webm',
      'pipe:1',
    ]).stdout
    const ravugram = await start()
    try {
      bot.addFile('clip-sticker', Buffer.from(webm), 'video/webm')
      bot.push({
        chatId: 7,
        messageId: 1,
        senderId: 1,
        senderName: 'RAVU',
        sticker: {
          emoji: '🎬',
          fileId: 'clip-sticker',
          fileUniqueId: 'clip',
          isVideo: true,
          setName: 'Clips',
        },
      })
      const [sticker] = await waitForEventCount(ravugram.client, 1)
      expect((sticker.data as { content: { mimeType: string }[] }).content.map(block => block.mimeType)).toEqual(['image/png'])
      for (const viewed of [
        await callTool(ravugram.client, 'view', { sticker: 1 }),
        await callTool(ravugram.client, 'view', { chat_id: 7, message_id: 1 }),
      ])
        expect(viewed.content.map(block => block.type)).toEqual(['image'])
    }
    finally {
      await ravugram.close()
    }
  })

  it('erases a sticker message with its sticker', async () => {
    const ravugram = await start()
    try {
      pushSticker()
      await waitForEventCount(ravugram.client, 1)
      expect(resultText(await callTool(ravugram.client, 'stickers'))).toBe('sticker=1 🐱 set="Cats"')

      await callTool(ravugram.client, 'erase_message', { chatId: 7, messageId: 1 })

      expect(resultText(await callTool(ravugram.client, 'stickers'))).toBe('No sticker has arrived yet.')
    }
    finally {
      await ravugram.close()
    }
  })

  it('uses the thumbnail when she looks at an animated sticker', async () => {
    bot.addFile('wave-thumbnail', Buffer.from(png, 'base64'), 'image/jpeg')
    bot.addFile('wave-sticker', Buffer.from('webm'), 'video/webm')
    const ravugram = await start()
    try {
      bot.push({
        chatId: 7,
        messageId: 1,
        senderId: 1,
        senderName: 'RAVU',
        sticker: {
          emoji: '👋',
          fileId: 'wave-sticker',
          fileUniqueId: 'wave',
          isAnimated: true,
          setName: 'Waves',
          thumbnailFileId: 'wave-thumbnail',
        },
      })
      const [sticker] = await waitForEventCount(ravugram.client, 1)
      expect((sticker.data as { content: unknown }).content).toEqual([
        {
          data: Buffer.from(png, 'base64').toString('base64'),
          mimeType: 'image/jpeg',
          type: 'image',
        },
      ])
      expect((await callTool(ravugram.client, 'view', { sticker: 1 })).content).toContainEqual({
        data: Buffer.from(png, 'base64').toString('base64'),
        mimeType: 'image/jpeg',
        type: 'image',
      })
    }
    finally {
      await ravugram.close()
    }
  })

  it('sends a sticker from her list and refuses a sticker with text', async () => {
    const ravugram = await start()
    try {
      pushSticker()
      await waitForEventCount(ravugram.client, 1)
      const sent = await callTool(ravugram.client, 'send', { chat_id: 7, sticker: 1 })
      expect(sent.isError).not.toBe(true)
      expect(bot.methods).toContain('sendSticker')
      expect(bot.sent.at(-1)).toMatchObject({
        chat_id: 7,
        sticker: 'cat-sticker',
      })

      const both = await callTool(ravugram.client, 'send', { chat_id: 7, sticker: 1, text: 'hi' })
      expect(both.isError).toBe(true)
      expect(resultText(both)).toContain('A sticker or a GIF replaces text')

      const missing = await callTool(ravugram.client, 'send', { chat_id: 7, sticker: 9 })
      expect(missing.isError).toBe(true)
      expect(resultText(missing)).toContain('There is no sticker 9')
    }
    finally {
      await ravugram.close()
    }
  })

  it('reuses a GIF she received in another chat', async () => {
    bot.addFile('gif-thumbnail', Buffer.from(png, 'base64'), 'image/jpeg')
    bot.addFile('gif-file', Buffer.from('mp4'), 'video/mp4')
    const ravugram = await start()
    try {
      bot.push({
        animation: {
          fileId: 'gif-file',
          fileUniqueId: 'gif',
          thumbnailFileId: 'gif-thumbnail',
        },
        caption: 'haha',
        chatId: 7,
        messageId: 1,
        senderId: 1,
        senderName: 'RAVU',
      })
      const [gif] = await waitForEventCount(ravugram.client, 1)
      expect(eventText(gif)).toBe('[notification] chat=7 #1 "RAVU" user=1 owner: [gif] haha')
      expect((gif.data as { content: unknown }).content).toEqual([
        {
          data: Buffer.from(png, 'base64').toString('base64'),
          mimeType: 'image/jpeg',
          type: 'image',
        },
      ])

      const sent = await callTool(ravugram.client, 'send', {
        chat_id: 8,
        gif: {
          chat_id: 7,
          message_id: 1,
        },
      })
      expect(sent.isError).not.toBe(true)
      expect(bot.methods).toContain('sendAnimation')
      expect(bot.sent.at(-1)).toMatchObject({
        animation: 'gif-file',
        chat_id: 8,
      })

      const missing = await callTool(ravugram.client, 'send', {
        chat_id: 8,
        gif: {
          chat_id: 7,
          message_id: 2,
        },
      })
      expect(missing.isError).toBe(true)
      expect(resultText(missing)).toContain('Message 2 in chat 7 has no GIF')
    }
    finally {
      await ravugram.close()
    }
  })

  it('lists a set the config names before any of its stickers arrives', async () => {
    bot.addStickerSet('Cats', [
      {
        emoji: '🐱',
        fileId: 'cat-sticker',
        fileUniqueId: 'cat',
        setName: 'Cats',
      },
      {
        emoji: '🐶',
        fileId: 'dog-sticker',
        fileUniqueId: 'dog',
        setName: 'Cats',
      },
    ])
    const ravugram = await start({
      stickerSets: ['Cats'],
    })
    try {
      const listed = await callTool(ravugram.client, 'stickers', { set: 'Cats' })
      expect(listed.isError).not.toBe(true)
      expect(resultText(listed)).toBe([
        'sticker=1 🐱 set="Cats"',
        'sticker=2 🐶 set="Cats"',
      ].join('\n'))
      expect(resultText(await callTool(ravugram.client, 'stickers'))).toBe('No sticker has arrived yet.')

      const sent = await callTool(ravugram.client, 'send', { chat_id: 7, sticker: 2 })
      expect(sent.isError).not.toBe(true)
      expect(bot.sent.at(-1)).toMatchObject({
        chat_id: 7,
        sticker: 'dog-sticker',
      })

      const unknown = await callTool(ravugram.client, 'stickers', { set: 'Dogs' })
      expect(unknown.isError).toBe(true)
      expect(resultText(unknown)).toContain('There is no sticker set "Dogs"')
      expect(resultText(unknown)).toContain('"Cats"')
    }
    finally {
      await ravugram.close()
    }
  })

  it('shows a reaction under its message and never starts a turn for it', async () => {
    const ravugram = await start()
    try {
      bot.push({
        chatId: 123,
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
        text: 'look at this',
      })
      await waitForEventCount(ravugram.client, 1)
      bot.pushReaction({
        chatId: 123,
        emoji: '👍',
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
      })
      await vi.waitFor(async () => {
        const opened = await callTool(ravugram.client, 'open', { chat_id: 123 })
        expect(resultText(opened)).toContain('reactions: 👍 "Lin" user=2')
      }, { timeout: 5000 })
      expect(await events(ravugram.client)).toHaveLength(1)
    }
    finally {
      await ravugram.close()
    }
  })

  it('sends a reaction with call and reads out the allowed set when refused', async () => {
    bot.setChatReactions(123, ['👍'])
    const ravugram = await start()
    try {
      bot.push({
        chatId: 123,
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
        text: 'look at this',
      })
      await waitForEventCount(ravugram.client, 1)

      const refused = await callTool(ravugram.client, 'call', {
        method: 'setMessageReaction',
        params: {
          chat_id: 123,
          message_id: 1,
          reaction: [
            { emoji: '😢', type: 'emoji' },
          ],
        },
      })
      expect(refused.isError).toBe(true)
      expect(resultText(refused)).toContain('REACTION_INVALID')
      expect(resultText(refused)).toContain('The chat allows only 👍.')

      const sent = await callTool(ravugram.client, 'call', {
        method: 'setMessageReaction',
        params: {
          chat_id: 123,
          message_id: 1,
          reaction: [
            { emoji: '👍', type: 'emoji' },
          ],
        },
      })
      expect(sent.isError).not.toBe(true)
      expect(bot.reactionCalls.at(-1)).toMatchObject({
        chat_id: 123,
        message_id: 1,
      })

      const opened = await callTool(ravugram.client, 'open', { chat_id: 123 })
      expect(resultText(opened)).toContain('reactions: 👍 me')
      expect(resultText(opened)).not.toContain('😢 me')
    }
    finally {
      await ravugram.close()
    }
  })
})
