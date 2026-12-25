import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  callTool,
  createFakeBotApi,
  makeDirectory,
  removeDirectory,
  resultText,
  startRavugram,
} from './helpers'

describe('history and search', () => {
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

  const waitForUnread = async (client: Parameters<typeof callTool>[0], count: number): Promise<void> => {
    await vi.waitFor(async () => {
      const chats = resultText(await callTool(client, 'snapshot')).split('\n').filter(line => line.startsWith('chat='))
      const unread = chats.reduce((sum, line) => sum + Number.parseInt(/unread=(\d+)/.exec(line)?.[1] ?? '0', 10), 0)
      expect(unread).toBe(count)
    }, { timeout: 5000 })
  }

  it('finds a message in a chat she never opened, and the hit shows it', async () => {
    const ravugram = await start()
    try {
      bot.push({
        chatId: 456,
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
        text: 'the library opens at nine',
      })
      await waitForUnread(ravugram.client, 1)

      const found = await callTool(ravugram.client, 'search', { query: 'library' })
      expect(found.isError).not.toBe(true)
      expect(resultText(found)).toMatch(/^chat=456 #1 "Lin" user=2 \d{4}-\d{2}-\d{2} \d{2}:\d{2}: the library opens at nine$/)

      expect(resultText(await callTool(ravugram.client, 'snapshot'))).toContain('chat=456 "Lin" unread=1')
    }
    finally {
      await ravugram.close()
    }
  })

  it('never moves her reading position back when she looks at older messages', async () => {
    const ravugram = await start()
    try {
      const unread = async (): Promise<string | undefined> => resultText(await callTool(ravugram.client, 'snapshot'))
        .split('\n')
        .find(line => line.startsWith('chat=30 '))
        ?.match(/unread=(\d+)/)?.[1]

      for (let messageId = 1; messageId <= 3; messageId++) {
        bot.push({
          chatId: 30,
          messageId,
          senderId: 2,
          senderName: 'Lin',
          text: `early ${messageId}`,
        })
      }
      await waitForUnread(ravugram.client, 3)
      await callTool(ravugram.client, 'open', { chat_id: 30 })

      bot.push({
        chatId: 40,
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
        text: 'elsewhere',
      })
      await waitForUnread(ravugram.client, 1)
      await callTool(ravugram.client, 'open', { chat_id: 40 })

      bot.push({
        chatId: 30,
        messageId: 4,
        senderId: 2,
        senderName: 'Lin',
        text: 'late 4',
      })
      await waitForUnread(ravugram.client, 1)

      await callTool(ravugram.client, 'open', { chat_id: 30, message_id: 2 })
      await callTool(ravugram.client, 'scroll', { chat_id: 30, direction: 'older', from: 2 })
      await callTool(ravugram.client, 'scroll', { chat_id: 30, direction: 'newer', from: 2 })

      await callTool(ravugram.client, 'open', { chat_id: 40 })
      expect(await unread()).toBe('1')

      await callTool(ravugram.client, 'open', { chat_id: 30 })
      await callTool(ravugram.client, 'open', { chat_id: 40 })
      expect(await unread()).toBeUndefined()
    }
    finally {
      await ravugram.close()
    }
  })

  it('erases a message from the search index with it', async () => {
    const ravugram = await start()
    try {
      bot.push({
        chatId: 50,
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
        text: 'a library note',
      })
      bot.push({
        chatId: 50,
        messageId: 2,
        senderId: 2,
        senderName: 'Lin',
        text: 'a garden note',
      })
      await waitForUnread(ravugram.client, 2)
      expect(resultText(await callTool(ravugram.client, 'search', { query: 'library' }))).toContain('#1')

      await callTool(ravugram.client, 'erase_message', { chatId: 50, messageId: 1 })

      expect(resultText(await callTool(ravugram.client, 'search', { query: 'library' }))).toBe('No message matches "library".')
      expect(resultText(await callTool(ravugram.client, 'search', { query: 'garden' }))).toContain('#2')
    }
    finally {
      await ravugram.close()
    }
  })

  it('keeps no message it never received, and says where the record begins', async () => {
    const ravugram = await start()
    try {
      bot.push({
        chatId: 70,
        messageId: 5,
        senderId: 2,
        senderName: 'Lin',
        text: 'joined later',
      })
      await waitForUnread(ravugram.client, 1)

      const opened = resultText(await callTool(ravugram.client, 'open', { chat_id: 70 }))
      expect(opened).toMatch(/^#5 "Lin" user=2 \d{2}:\d{2}: joined later\nthe record of chat 70 begins at #5$/)
      expect(resultText(await callTool(ravugram.client, 'scroll', { chat_id: 70, direction: 'older', from: 5 })))
        .toBe('#5 is where the record of chat 70 begins.')

      const neverReceived = await callTool(ravugram.client, 'open', { chat_id: 70, message_id: 1 })
      expect(neverReceived.isError).toBe(true)
      expect(resultText(neverReceived)).toContain('no message #1')
    }
    finally {
      await ravugram.close()
    }
  })

  it('says what it cannot search, what it did not find and what it cannot read', async () => {
    const ravugram = await start()
    try {
      bot.push({
        chatId: 60,
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
        text: 'something',
      })
      await waitForUnread(ravugram.client, 1)

      const empty = await callTool(ravugram.client, 'search', { query: ' ... ' })
      expect(empty.isError).toBe(true)
      expect(resultText(empty)).toContain('no word to search for')

      expect(resultText(await callTool(ravugram.client, 'search', { query: 'nothing like it' })))
        .toBe('No message matches "nothing like it".')

      const withoutChat = await callTool(ravugram.client, 'search', { query: 'something', reply_to: 1 })
      expect(withoutChat.isError).toBe(true)
      expect(resultText(withoutChat)).toContain('chat_id')

      const badDate = await callTool(ravugram.client, 'search', { query: 'something', since: 'last tuesday' })
      expect(badDate.isError).toBe(true)
      expect(resultText(badDate)).toContain('Cannot read')

      const lostJump = await callTool(ravugram.client, 'open', { chat_id: 60, message_id: 99 })
      expect(lostJump.isError).toBe(true)
      expect(resultText(lostJump)).toContain('no message #99')
    }
    finally {
      await ravugram.close()
    }
  })

  it('opens at a reference and scrolls both ways, and says where the record begins', async () => {
    const ravugram = await start()
    try {
      for (let messageId = 1; messageId <= 6; messageId++) {
        bot.push({
          chatId: 20,
          messageId,
          senderId: 2,
          senderName: 'Lin',
          text: `line ${messageId}`,
        })
      }
      await waitForUnread(ravugram.client, 6)

      const refsOf = (text: string): string[] => text
        .split('\n')
        .filter(line => line.startsWith('#'))
        .map(line => line.split(' ')[0])

      const jumped = resultText(await callTool(ravugram.client, 'open', { chat_id: 20, message_id: 4 }))
      expect(refsOf(jumped)).toEqual(['#1', '#2', '#3', '#4'])
      expect(jumped.split('\n').at(-1)).toBe('the record of chat 20 begins at #1')

      const opened = resultText(await callTool(ravugram.client, 'open', { chat_id: 20 }))
      expect(refsOf(opened)).toEqual(['#1', '#2', '#3', '#4', '#5', '#6'])

      const newer = resultText(await callTool(ravugram.client, 'scroll', {
        chat_id: 20,
        direction: 'newer',
        from: 4,
        limit: 2,
      }))
      expect(refsOf(newer)).toEqual(['#5', '#6'])
      expect(newer.split('\n').at(-1)).toBe('the record of chat 20 begins at #1')

      const older = resultText(await callTool(ravugram.client, 'scroll', {
        chat_id: 20,
        direction: 'older',
        from: 6,
        limit: 2,
      }))
      expect(refsOf(older)).toEqual(['#4', '#5'])

      const atTheStart = resultText(await callTool(ravugram.client, 'scroll', {
        chat_id: 20,
        direction: 'older',
        from: 2,
        limit: 2,
      }))
      expect(refsOf(atTheStart)).toEqual(['#1'])
      expect(resultText(await callTool(ravugram.client, 'scroll', { chat_id: 20, direction: 'older', from: 1 })))
        .toBe('#1 is where the record of chat 20 begins.')

      expect(resultText(await callTool(ravugram.client, 'scroll', { chat_id: 20, direction: 'newer', from: 6 })))
        .toBe('#6 is the newest message in chat 20.')

      const defaulted = resultText(await callTool(ravugram.client, 'scroll', { direction: 'newer', from: 3, limit: 1 }))
      expect(refsOf(defaulted)).toEqual(['#4'])

      const lost = await callTool(ravugram.client, 'scroll', { chat_id: 20, direction: 'older', from: 99 })
      expect(lost.isError).toBe(true)
      expect(resultText(lost)).toContain('no message #99')
    }
    finally {
      await ravugram.close()
    }
  })

  it('finds an edited message by its old and new text, and shows it as edited', async () => {
    const ravugram = await start()
    try {
      bot.push({
        chatId: 5,
        messageId: 9,
        senderId: 2,
        senderName: 'Lin',
        text: 'first draft',
      })
      await waitForUnread(ravugram.client, 1)
      bot.pushEdit({
        chatId: 5,
        messageId: 9,
        senderId: 2,
        senderName: 'Lin',
        text: 'the final version',
      })
      await vi.waitFor(async () => {
        expect(resultText(await callTool(ravugram.client, 'search', { query: 'version' }))).toContain('#9')
      }, { timeout: 5000 })

      const old = resultText(await callTool(ravugram.client, 'search', { query: 'draft' }))
      expect(old).toMatch(/^chat=5 #9 "Lin" user=2 \d{4}-\d{2}-\d{2} \d{2}:\d{2} \(edited\): the final version$/)
      const recent = resultText(await callTool(ravugram.client, 'search', { query: 'version' }))
      expect(recent).toBe(old)

      expect(resultText(await callTool(ravugram.client, 'open', { chat_id: 5 })))
        .toMatch(/^#9 "Lin" user=2 \d{2}:\d{2} \(edited\): the final version\nthe record of chat 5 begins at #9$/)
    }
    finally {
      await ravugram.close()
    }
  })

  it('finds Japanese, Chinese and Korean words, and one Han form finds the others', async () => {
    const ravugram = await start()
    try {
      bot.push({
        chatId: 10,
        messageId: 1,
        senderId: 2,
        senderName: 'RAVU',
        text: '先週末、京都でラーメンを食べた',
      })
      bot.push({
        chatId: 10,
        messageId: 2,
        senderId: 2,
        senderName: 'RAVU',
        text: '圖書館は駅の前にある',
      })
      bot.push({
        chatId: 10,
        messageId: 3,
        senderId: 2,
        senderName: 'RAVU',
        text: '図書館は静かだった',
      })
      bot.push({
        chatId: 10,
        messageId: 4,
        senderId: 2,
        senderName: 'RAVU',
        text: '오늘 라멘을 먹었어요',
      })
      await waitForUnread(ravugram.client, 4)

      const refs = async (query: string): Promise<string[]> => {
        const text = resultText(await callTool(ravugram.client, 'search', { query }))
        return text.split('\n').map(line => line.split(' ')[1]).sort((a, b) => a.localeCompare(b))
      }

      expect(await refs('ラーメン')).toEqual(['#1'])
      expect(await refs('京都')).toEqual(['#1'])
      expect(await refs('라멘')).toEqual(['#4'])
      expect(await refs('图书馆')).toEqual(['#2', '#3'])
      expect(await refs('図書館')).toEqual(['#2', '#3'])
      expect(await refs('圖書館')).toEqual(['#2', '#3'])
    }
    finally {
      await ravugram.close()
    }
  })

  it('limits search by chat, by a name the sender used before, by date and by reply chain', async () => {
    const ravugram = await start({
      allowUserIds: [1, 2, 3],
    })
    try {
      const day = (value: string): number => Date.parse(value) / 1000
      bot.push({
        chatId: 100,
        date: day('2026-10-01T09:00:00Z'),
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
        text: 'library plan',
      })
      bot.push({
        chatId: 100,
        date: day('2026-11-05T09:00:00Z'),
        messageId: 2,
        senderId: 2,
        senderName: 'Linda',
        text: 'library plan again',
      })
      bot.push({
        chatId: 100,
        date: day('2026-11-05T10:00:00Z'),
        messageId: 3,
        replyToMessageId: 1,
        senderId: 3,
        senderName: 'Tanaka',
        text: 'library reply',
      })
      bot.push({
        chatId: 200,
        date: day('2026-11-05T11:00:00Z'),
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
        text: 'library elsewhere',
      })
      await waitForUnread(ravugram.client, 4)

      const all = resultText(await callTool(ravugram.client, 'search', { limit: 10, query: 'library' }))
      expect(all.split('\n').map(line => line.split(' ').slice(0, 2).join(' ')).sort((a, b) => a.localeCompare(b))).toEqual([
        'chat=100 #1',
        'chat=100 #2',
        'chat=100 #3',
        'chat=200 #1',
      ])

      const oneChat = resultText(await callTool(ravugram.client, 'search', { chat_id: 200, query: 'library' }))
      expect(oneChat.split('\n').map(line => line.split(' ')[0])).toEqual(['chat=200'])

      const oldName = resultText(await callTool(ravugram.client, 'search', { query: 'library', sender: 'Lin' }))
      expect(oldName.split('\n').map(line => line.split(' ').slice(0, 2).join(' ')).sort((a, b) => a.localeCompare(b))).toEqual(['chat=100 #1', 'chat=200 #1'])

      const dated = resultText(await callTool(ravugram.client, 'search', {
        query: 'library',
        since: '2026-11-05',
        until: '2026-11-05',
      }))
      expect(dated.split('\n').map(line => line.split(' ').slice(0, 2).join(' ')).sort((a, b) => a.localeCompare(b))).toEqual(['chat=100 #2', 'chat=100 #3', 'chat=200 #1'])

      const chain = resultText(await callTool(ravugram.client, 'search', { chat_id: 100, query: 'library', reply_to: 3 }))
      expect(chain.split('\n').map(line => line.split(' ').slice(0, 2).join(' ')).sort((a, b) => a.localeCompare(b))).toEqual(['chat=100 #1', 'chat=100 #3'])
    }
    finally {
      await ravugram.close()
    }
  })
})
