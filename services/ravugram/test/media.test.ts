import { Buffer } from 'node:buffer'
import { chmodSync, truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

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

describe('ravugram media', () => {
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

  const start = async () => startRavugram({
    apiRoot: bot.apiRoot,
    config: {
      ownerUserId: 1,
      quietWindowCapMs: 5000,
      quietWindowMs: 20,
      sendPacingCapMs: 20,
      sendPacingMsPerChar: 1,
      sendTimeoutMs: 500,
      sendTypingIntervalMs: 20,
    },
    dir,
  })

  it('puts the photo in the event and returns it from view', async () => {
    const full = Buffer.from(png, 'base64')
    bot.addFile('low', Buffer.from('a small photo'), 'image/jpeg')
    bot.addFile('full', full, 'image/jpeg')
    const ravugram = await start()
    try {
      bot.push({
        caption: 'look at this',
        chatId: 7,
        messageId: 1,
        photo: {
          fileIds: ['low', 'full'],
        },
        senderId: 1,
        senderName: 'RAVU',
      })
      await vi.waitFor(async () => {
        const events = await pollEvents(ravugram.client, null)
        expect(events.events).toHaveLength(1)
        const data = events.events[0].data as { content?: { data: string, mimeType: string, type: string }[] }
        expect(data.content).toEqual([
          {
            data: full.toString('base64'),
            mimeType: 'image/jpeg',
            type: 'image',
          },
        ])
      }, { timeout: 5000 })

      const view = await callTool(ravugram.client, 'view', { chat_id: 7, message_id: 1 })
      expect(view.isError).not.toBe(true)
      expect(view.content).toContainEqual({
        data: full.toString('base64'),
        mimeType: 'image/jpeg',
        type: 'image',
      })
    }
    finally {
      await ravugram.close()
    }
  })

  it('puts the full photo in the event and a reduced one of up to 800 pixels in later chat views', async () => {
    const mid = Buffer.from('an 800 pixel photo')
    const full = Buffer.from(png, 'base64')
    bot.addFile('thumb', Buffer.from('a thumbnail'), 'image/jpeg')
    bot.addFile('mid', mid, 'image/jpeg')
    bot.addFile('full', full, 'image/jpeg')
    const ravugram = await start()
    try {
      bot.push({
        chatId: 7,
        messageId: 1,
        photo: {
          fileIds: ['thumb', 'mid', 'full'],
          sizes: [90, 800, 1280],
        },
        senderId: 1,
        senderName: 'RAVU',
      })
      await vi.waitFor(async () => {
        const events = await pollEvents(ravugram.client, null)
        expect(events.events).toHaveLength(1)
        const data = events.events[0].data as { content?: { data: string }[] }
        expect(data.content?.[0].data).toBe(full.toString('base64'))
      }, { timeout: 5000 })
      const opened = await callTool(ravugram.client, 'open', { chat_id: 7 })
      expect(opened.content).toContainEqual({
        data: mid.toString('base64'),
        mimeType: 'image/jpeg',
        type: 'image',
      })
    }
    finally {
      await ravugram.close()
    }
  })

  it('puts a fetched file in the event and reports one over the fetch limit', async () => {
    const document = Buffer.from('a document')
    bot.addFile('document', document, 'text/plain')
    const ravugram = await start()
    try {
      bot.push({
        chatId: 7,
        document: {
          fileId: 'document',
          fileName: 'notes.txt',
          fileSize: document.length,
          mimeType: 'text/plain',
        },
        messageId: 1,
        senderId: 1,
        senderName: 'RAVU',
      })
      bot.push({
        chatId: 7,
        document: {
          fileId: 'huge',
          fileName: 'huge.bin',
          fileSize: 21 * 1024 * 1024,
          mimeType: 'application/octet-stream',
        },
        messageId: 2,
        senderId: 1,
        senderName: 'RAVU',
      })
      await vi.waitFor(async () => {
        const events = await pollEvents(ravugram.client, null)
        expect(events.events).toHaveLength(2)
        expect(events.events[0].data).toMatchObject({
          content: [
            {
              resource: {
                blob: document.toString('base64'),
                mimeType: 'text/plain',
                uri: 'file:///notes.txt',
              },
              type: 'resource',
            },
          ],
        })
        expect((events.events[1].data as { text: string }).text).toContain('too large to fetch')
      }, { timeout: 5000 })
    }
    finally {
      await ravugram.close()
    }
  })

  it('reports a photo and a file whose fetch fails in the event and on stderr', async () => {
    const ravugram = await start()
    try {
      bot.push({
        caption: 'look at this',
        chatId: 7,
        messageId: 1,
        photo: {
          fileIds: ['missing-low', 'missing-full'],
        },
        senderId: 1,
        senderName: 'RAVU',
      })
      bot.push({
        chatId: 7,
        document: {
          fileId: 'missing-document',
          fileName: 'notes.txt',
          fileSize: 10,
          mimeType: 'text/plain',
        },
        messageId: 2,
        senderId: 1,
        senderName: 'RAVU',
      })
      await vi.waitFor(async () => {
        const events = await pollEvents(ravugram.client, null)
        expect(events.events).toHaveLength(2)
        const photo = events.events[0].data as { content?: unknown, text: string }
        expect(photo.content).toBeUndefined()
        expect(photo.text).toContain('the photo could not be fetched')
        expect((events.events[1].data as { text: string }).text).toContain('the file notes.txt could not be fetched')
      }, { timeout: 5000 })
      expect(ravugram.stderrText()).toContain('ravugram: the photo could not be fetched')
      expect(ravugram.stderrText()).toContain('the file notes.txt could not be fetched')
    }
    finally {
      await ravugram.close()
    }
  })

  it('reports a photo that can no longer be fetched when the chat is opened', async () => {
    bot.addFile('low', Buffer.from('a small photo'), 'image/jpeg')
    bot.addFile('full', Buffer.from(png, 'base64'), 'image/jpeg')
    const ravugram = await start()
    try {
      bot.push({
        chatId: 7,
        messageId: 1,
        photo: {
          fileIds: ['low', 'full'],
        },
        senderId: 1,
        senderName: 'RAVU',
      })
      await vi.waitFor(async () => {
        const events = await pollEvents(ravugram.client, null)
        expect(events.events).toHaveLength(1)
      }, { timeout: 5000 })
      bot.removeFile('low')
      const opened = await callTool(ravugram.client, 'open', { chat_id: 7 })
      expect(opened.isError).not.toBe(true)
      expect(resultText(opened)).toContain('#1: photo.jpg could not be fetched')
      expect(ravugram.stderrText()).toContain('#1: photo.jpg could not be fetched')
    }
    finally {
      await ravugram.close()
    }
  })

  it('refuses a file by file:// URL without a file root, and sends one by data: URL', async () => {
    const bytes = Buffer.from(png, 'base64')
    const photo = join(dir, 'my_photo.png')
    writeFileSync(photo, bytes)
    const huge = join(dir, 'huge.bin')
    writeFileSync(huge, '')
    truncateSync(huge, 100 * 1024 * 1024)
    chmodSync(huge, 0o000)
    const bigData = `data:application/octet-stream;base64,${Buffer.alloc(5000, 0x41).toString('base64')}`
    const ravugram = await start()
    try {
      const byUrl = await callTool(ravugram.client, 'send', { chat_id: 7, text: pathToFileURL(photo).href })
      expect(byUrl.isError).toBe(true)
      expect(resultText(byUrl)).toContain('cannot be sent')
      expect(bot.methods).not.toContain('sendPhoto')

      bot.methods.length = 0
      const byData = await callTool(ravugram.client, 'send', { chat_id: 7, text: bigData })
      expect(byData.isError).not.toBe(true)
      expect(bot.methods).toContain('sendDocument')
      expect(bot.sent.at(-1)?.text).not.toContain('data:')

      bot.methods.length = 0
      const tooBig = await callTool(ravugram.client, 'send', { chat_id: 7, text: pathToFileURL(huge).href })
      expect(tooBig.isError).toBe(true)
      expect(resultText(tooBig)).toContain('cannot be sent')
      expect(bot.methods).not.toContain('sendDocument')
      expect(bot.methods).not.toContain('sendPhoto')

      const missingUrl = await callTool(ravugram.client, 'send', { chat_id: 7, text: pathToFileURL(join(dir, 'missing.png')).href })
      expect(missingUrl.isError).toBe(true)
      expect(bot.methods).not.toContain('sendMessage')

      const pathText = await callTool(ravugram.client, 'send', { chat_id: 7, text: photo })
      expect(pathText.isError).not.toBe(true)
      expect(bot.sent.at(-1)?.text).toBe(photo)

      const slashText = await callTool(ravugram.client, 'send', { chat_id: 7, text: '/start' })
      expect(slashText.isError).not.toBe(true)
      expect(bot.sent.at(-1)?.text).toBe('/start')
    }
    finally {
      await ravugram.close()
    }
  })

  it('forwards an audio message as audio content with its caption, and transcribes nothing', async () => {
    const audio = Buffer.from('a voice note')
    bot.addFile('note', audio, 'audio/ogg')
    const ravugram = await start()
    try {
      bot.push({
        audio: {
          duration: 12,
          fileId: 'note',
          mimeType: 'audio/ogg',
        },
        caption: 'listen',
        chatId: 7,
        messageId: 1,
        senderId: 1,
        senderName: 'RAVU',
      })
      await vi.waitFor(async () => {
        const events = await pollEvents(ravugram.client, null)
        expect(events.events).toHaveLength(1)
        const data = events.events[0].data as { content?: unknown, text: string }
        expect(data.content).toEqual([
          {
            data: audio.toString('base64'),
            mimeType: 'audio/ogg',
            type: 'audio',
          },
        ])
        expect(data.text).toContain('listen')
      }, { timeout: 5000 })
    }
    finally {
      await ravugram.close()
    }
  })

  it('keeps a voice note and its caption in the event text', async () => {
    const voice = Buffer.from('a voice note')
    bot.addFile('voice', voice, 'audio/ogg')
    const ravugram = await start()
    try {
      bot.push({
        caption: 'listen to this',
        chatId: 7,
        messageId: 1,
        senderId: 1,
        senderName: 'RAVU',
        voice: {
          duration: 5,
          fileId: 'voice',
          mimeType: 'audio/ogg',
        },
      })
      await vi.waitFor(async () => {
        const events = await pollEvents(ravugram.client, null)
        expect(events.events).toHaveLength(1)
        const data = events.events[0].data as { content?: unknown, text: string }
        expect(data.content).toEqual([
          {
            data: voice.toString('base64'),
            mimeType: 'audio/ogg',
            type: 'audio',
          },
        ])
        expect(data.text).toContain('[voice 0:05]')
        expect(data.text).toContain('listen to this')
      }, { timeout: 5000 })
    }
    finally {
      await ravugram.close()
    }
  })

  it('leaves a file out of a chat view, which carries photos only', async () => {
    const document = Buffer.from('a document')
    bot.addFile('document', document, 'text/plain')
    const ravugram = await start()
    try {
      bot.push({
        chatId: 7,
        document: {
          fileId: 'document',
          fileName: 'notes.txt',
          fileSize: document.length,
          mimeType: 'text/plain',
        },
        messageId: 1,
        senderId: 1,
        senderName: 'RAVU',
      })
      await vi.waitFor(async () => {
        const events = await pollEvents(ravugram.client, null)
        expect(events.events).toHaveLength(1)
      }, { timeout: 5000 })

      const opened = await callTool(ravugram.client, 'open', { chat_id: 7 })
      expect(opened.content).toHaveLength(1)
      expect(opened.content[0].type).toBe('text')
    }
    finally {
      await ravugram.close()
    }
  })

  it('refuses an audio file by file:// URL without a file root', async () => {
    const voice = join(dir, 'voice.ogg')
    writeFileSync(voice, Buffer.from('OggS a voice in Ogg Opus'))
    const ravugram = await start()
    try {
      const sent = await callTool(ravugram.client, 'send', { chat_id: 7, text: pathToFileURL(voice).href })
      expect(sent.isError).toBe(true)
      expect(resultText(sent)).toContain('cannot be sent')
      expect(bot.methods).not.toContain('sendVoice')
      expect(bot.voiceFiles).toHaveLength(0)
    }
    finally {
      await ravugram.close()
    }
  })

  it('writes a location, a venue, a contact, a poll and a dice roll as text', async () => {
    const location = { latitude: 35.68, longitude: 139.76 }
    const ravugram = await start()
    try {
      const sent = [
        { location },
        {
          location: { ...location, live_period: 900 },
        },
        {
          location,
          venue: { address: '1 Chiyoda', location, title: 'Imperial Palace' },
        },
        {
          contact: { first_name: 'Ana', last_name: 'Lee', phone_number: '+81 90 0000 0000' },
        },
        {
          poll: {
            id: 'theirs',
            is_anonymous: true,
            is_closed: false,
            options: [
              { text: 'tea', voter_count: 1 },
              { text: 'coffee', voter_count: 0 },
            ],
            question: 'Which?',
            total_voter_count: 1,
            type: 'regular',
          },
        },
        {
          dice: { emoji: '🎲', value: 4 },
        },
      ]
      for (const [index, fields] of sent.entries()) {
        bot.push({
          chatId: 7,
          fields,
          messageId: index + 1,
          senderId: 1,
          senderName: 'owner',
        })
      }
      await vi.waitFor(async () => {
        const view = resultText(await callTool(ravugram.client, 'open', { chat_id: 7 }))
        expect(view).toContain(': [location 35.68, 139.76]\n')
        expect(view).toContain(': [live location 35.68, 139.76]\n')
        expect(view).toContain(': [venue "Imperial Palace" "1 Chiyoda" 35.68, 139.76]\n')
        expect(view).toContain(': [contact "Ana Lee" +81 90 0000 0000]\n')
        expect(view).toContain(': [poll "Which?": "tea" 1, "coffee" 0; 1 voted]\n')
        expect(view).toContain(': [dice 🎲 4]\n')
      }, { timeout: 5000 })
    }
    finally {
      await ravugram.close()
    }
  })

  it('writes links, videos, group changes and other kinds as text', async () => {
    const thumbnail = Buffer.from('a video frame')
    bot.addFile('video-thumbnail', thumbnail, 'image/jpeg')
    const owner = { first_name: 'owner', id: 1 }
    const friend = { first_name: 'Lin', id: 2 }
    const ravugram = await start()
    try {
      const sent = [
        {
          entities: [
            {
              length: 4,
              offset: 4,
              type: 'text_link',
              url: 'https://example.com/a',
            },
          ],
          text: 'see this page',
        },
        {
          caption: 'our walk',
          video: {
            duration: 72,
            file_id: 'video',
            file_unique_id: 'video-unique',
            height: 10,
            thumbnail: {
              file_id: 'video-thumbnail',
              file_unique_id: 'thumbnail-unique',
              height: 10,
              width: 10,
            },
            width: 10,
          },
        },
        {
          video_note: {
            duration: 5,
            file_id: 'note',
            file_unique_id: 'note-unique',
            length: 10,
          },
        },
        {
          checklist: {
            tasks: [
              { completion_date: 1, id: 1, text: 'tickets' },
              { id: 2, text: 'hotel' },
            ],
            title: 'Trip',
          },
        },
        {
          story: {
            chat: { first_name: 'Lin', id: 2, type: 'private' },
            id: 3,
          },
        },
        {
          gift: {
            gift: {
              id: 'bear',
              star_count: 15,
              sticker: { emoji: '🧸' },
            },
            text: 'for you',
          },
        },
        {
          game: { description: '', photo: [], title: 'Snake' },
        },
        {
          new_chat_members: [owner],
        },
        {
          new_chat_members: [friend],
        },
        { left_chat_member: friend },
        { left_chat_member: owner },
        {
          pinned_message: {
            chat: { id: 7, type: 'private' },
            date: 0,
            message_id: 1,
          },
        },
        { new_chat_title: 'Weekend' },
        {
          forum_topic_created: { icon_color: 0, name: 'Plans' },
        },
      ]
      for (const [index, fields] of sent.entries()) {
        bot.push({
          chatId: 7,
          fields,
          messageId: index + 1,
          senderId: 1,
          senderName: 'owner',
        })
        if ('video' in fields) {
          await vi.waitFor(async () => {
            const { events } = await pollEvents(ravugram.client, null)
            expect(events.some(event => (event.data as { text: string }).text.includes('[video 1:12]'))).toBe(true)
          }, { timeout: 5000 })
        }
      }
      await vi.waitFor(async () => {
        const view = resultText(await callTool(ravugram.client, 'open', { chat_id: 7 }))
        expect(view).toContain(': see [this](https://example.com/a) page\n')
        expect(view).toContain(': [video 1:12] our walk\n')
        expect(view).toContain(': [video message 0:05]\n')
        expect(view).toContain(': [checklist "Trip": [x] "tickets", [ ] "hotel"]\n')
        expect(view).toContain(': [story from "Lin"]\n')
        expect(view).toContain(': [gift 🧸 "for you"]\n')
        expect(view).toContain(': [game "Snake"]\n')
        expect(view).toContain(': [joined the group]\n')
        expect(view).toContain(': [added "Lin" user=2]\n')
        expect(view).toContain(': [removed "Lin" user=2]\n')
        expect(view).toContain(': [left the group]\n')
        expect(view).toContain(': [pinned #1]\n')
        expect(view).toContain(': [renamed the group to "Weekend"]\n')
        expect(view).toContain(': [created the topic "Plans"]')
      }, { timeout: 5000 })
      const events = await pollEvents(ravugram.client, null)
      const video = events.events.find(event => (event.data as { text: string }).text.includes('[video 1:12]'))
      expect((video?.data as { content?: unknown }).content).toEqual([
        {
          data: thumbnail.toString('base64'),
          mimeType: 'image/jpeg',
          type: 'image',
        },
      ])
    }
    finally {
      await ravugram.close()
    }
  })

  it('writes what a reply answers: the message, the quoted part, or a message elsewhere', async () => {
    const ravugram = await start()
    try {
      bot.push({
        chatId: 7,
        messageId: 1,
        senderId: 1,
        senderName: 'owner',
        text: 'shall we see a film on Saturday or go to the sea',
      })
      bot.push({
        chatId: 7,
        messageId: 2,
        replyToMessageId: 1,
        senderId: 1,
        senderName: 'owner',
        text: 'well?',
      })
      bot.push({
        chatId: 7,
        fields: {
          quote: { position: 0, text: 'the sea' },
        },
        messageId: 3,
        replyToMessageId: 1,
        senderId: 1,
        senderName: 'owner',
        text: 'this one',
      })
      bot.push({
        chatId: 7,
        fields: {
          external_reply: {
            origin: {
              chat: { id: -100, title: 'News', type: 'channel' },
              date: 0,
              message_id: 9,
              type: 'channel',
            },
          },
          quote: { position: 0, text: 'rain tomorrow' },
        },
        messageId: 4,
        senderId: 1,
        senderName: 'owner',
        text: 'bring an umbrella',
      })
      bot.push({
        chatId: 7,
        fields: {
          reply_to_message: {
            chat: { id: 7, type: 'private' },
            date: 0,
            forum_topic_created: { icon_color: 0, name: 'Plans' },
            message_id: 5,
          },
        },
        messageId: 6,
        senderId: 1,
        senderName: 'owner',
        text: 'first idea',
        threadId: 5,
      })
      await vi.waitFor(async () => {
        expect(resultText(await callTool(ravugram.client, 'open', { chat_id: '7:5' }))).toContain(': first idea')
      }, { timeout: 5000 })
      await vi.waitFor(async () => {
        const view = resultText(await callTool(ravugram.client, 'open', { chat_id: 7 }))
        expect(view).toContain(': [reply to #1: "shall we see a film on Saturday or go to the sea"] well?\n')
        expect(view).toContain(': [reply to #1: quoting "the sea"] this one\n')
        expect(view).toContain(': [reply to a message from "News" chat=-100 quoting "rain tomorrow"] bring an umbrella')
      }, { timeout: 5000 })
    }
    finally {
      await ravugram.close()
    }
  })

  it('keeps the counts of a poll she sent current, without marking it edited', async () => {
    const ravugram = await start()
    try {
      const result = await callTool(ravugram.client, 'call', {
        method: 'sendPoll',
        params: {
          chat_id: 7,
          options: [
            { text: 'tea' },
            { text: 'coffee' },
          ],
          question: 'Which?',
        },
      })
      expect(result.isError).not.toBe(true)
      bot.pushPoll({
        id: 'poll-1',
        is_anonymous: true,
        is_closed: true,
        options: [
          { text: 'tea', voter_count: 0 },
          { text: 'coffee', voter_count: 2 },
        ],
        question: 'Which?',
        total_voter_count: 2,
        type: 'regular',
      })
      await vi.waitFor(async () => {
        const view = resultText(await callTool(ravugram.client, 'open', { chat_id: 7 }))
        expect(view).toMatch(/#1 me \d{2}:\d{2}: \[closed poll "Which\?": "tea" 0, "coffee" 2; 2 voted\]\n/)
      }, { timeout: 5000 })
    }
    finally {
      await ravugram.close()
    }
  })
})
