import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  callTool,
  createFakeBotApi,
  makeDirectory,
  removeDirectory,
  resultText,
  startRavugram,
} from './helpers'

describe('speech through the MCP interface', () => {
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

  const openChat = async (client: Parameters<typeof callTool>[0]) => {
    bot.push({
      chatId: 123,
      messageId: 1,
      senderId: 1,
      senderName: 'RAVU',
      text: 'hello',
    })
    await vi.waitFor(async () => {
      const view = resultText(await callTool(client, 'open', { chat_id: 123 }))
      expect(view).toContain('#1')
    })
  }

  it('takes one or more bubbles, splits only at the length limit, and reports the message ids', async () => {
    const ravugram = await start()
    try {
      await openChat(ravugram.client)
      const sent = await callTool(ravugram.client, 'send', {
        text: ['first', 'second'],
      })
      expect(sent.isError).not.toBe(true)
      await vi.waitFor(() => expect(bot.sent).toHaveLength(2))
      expect(bot.sent.map(message => message.text)).toEqual(['first', 'second'])
      expect(resultText(sent)).toBe('sent messages 1, 2')

      const long = await callTool(ravugram.client, 'send', {
        text: 'x'.repeat(5000),
      })
      expect(long.isError).not.toBe(true)
      await vi.waitFor(() => expect(bot.sent).toHaveLength(4))
      expect(bot.sent.slice(2).map(message => message.text.length)).toEqual([4096, 904])
    }
    finally {
      await ravugram.close()
    }
  })

  it('takes bubbles given as a JSON array in a string, as some models send them', async () => {
    const ravugram = await start()
    try {
      await openChat(ravugram.client)
      const sent = await callTool(ravugram.client, 'send', {
        text: '["Hey, you.", "Go change into something dry."]',
      })
      expect(sent.isError).not.toBe(true)
      await vi.waitFor(() => expect(bot.sent).toHaveLength(2))
      expect(bot.sent.map(message => message.text)).toEqual(['Hey, you.', 'Go change into something dry.'])
    }
    finally {
      await ravugram.close()
    }
  })

  it('sends formatting as entities and leaves a stray marker alone', async () => {
    const ravugram = await start()
    try {
      await openChat(ravugram.client)
      const formatted = '**bold** and `code` and ~~strike~~ and *italic* and [link](https://example.com)'
      const sent = await callTool(ravugram.client, 'send', { text: formatted })
      expect(sent.isError).not.toBe(true)
      await vi.waitFor(() => expect(bot.sent).toHaveLength(1))
      const body = bot.sent[0]
      const text = body.text
      expect(body.parse_mode).toBeUndefined()
      expect(text).toBe('bold and code and strike and italic and link')
      expect(body.entities).toEqual([
        {
          length: 4,
          offset: text.indexOf('bold'),
          type: 'bold',
        },
        {
          length: 4,
          offset: text.indexOf('code'),
          type: 'code',
        },
        {
          length: 6,
          offset: text.indexOf('strike'),
          type: 'strikethrough',
        },
        {
          length: 6,
          offset: text.indexOf('italic'),
          type: 'italic',
        },
        {
          length: 4,
          offset: text.indexOf('link'),
          type: 'text_link',
          url: 'https://example.com',
        },
      ])

      const stray = await callTool(ravugram.client, 'send', { text: 'cost * 2 and foo_bar_baz' })
      expect(stray.isError).not.toBe(true)
      await vi.waitFor(() => expect(bot.sent).toHaveLength(2))
      expect(bot.sent[1]).toMatchObject({ entities: [], text: 'cost * 2 and foo_bar_baz' })

      const empty = await callTool(ravugram.client, 'send', { text: '****' })
      expect(empty.isError).not.toBe(true)
      await vi.waitFor(() => expect(bot.sent).toHaveLength(3))
      expect(bot.sent[2]).toMatchObject({ entities: [], text: '****' })
    }
    finally {
      await ravugram.close()
    }
  })

  it('splits after parsing so a bold span keeps its words across the limit', async () => {
    const ravugram = await start()
    try {
      await openChat(ravugram.client)
      const prefix = 'x'.repeat(4094)
      const sent = await callTool(ravugram.client, 'send', { text: `${prefix} **bold**` })
      expect(sent.isError).not.toBe(true)
      await vi.waitFor(() => expect(bot.sent).toHaveLength(2))

      const [first, second] = bot.sent
      expect(first.text).toBe(`${prefix} b`)
      expect(first.text).not.toContain('*')
      expect(first.entities).toEqual([
        { length: 1, offset: 4095, type: 'bold' },
      ])
      expect(second.text).toBe('old')
      expect(second.text).not.toContain('*')
      expect(second.entities).toEqual([
        { length: 3, offset: 0, type: 'bold' },
      ])
    }
    finally {
      await ravugram.close()
    }
  })

  it('paces each bubble with renewed typing, and sends at once when generation already took long enough', async () => {
    const ravugram = await start({
      sendPacingCapMs: 1000,
      sendPacingMsPerChar: 50,
      sendTypingIntervalMs: 50,
    })
    try {
      await openChat(ravugram.client)
      expect(bot.chatActions).toHaveLength(0)

      const first = await callTool(ravugram.client, 'send', {
        text: [
          '1'.repeat(20),
          '1234567890',
        ],
      })
      expect(first.isError).not.toBe(true)
      expect(bot.sent).toHaveLength(2)
      const pacedCalls = bot.methods.filter(method => method === 'sendChatAction' || method === 'sendMessage')
      const firstSend = pacedCalls.indexOf('sendMessage')
      const secondSend = pacedCalls.lastIndexOf('sendMessage')
      expect(firstSend).toBeGreaterThan(0)
      expect(pacedCalls.slice(firstSend + 1, secondSend)).toContain('sendChatAction')
      expect(bot.chatActions.length).toBeGreaterThanOrEqual(2)
      expect(bot.chatActions.every(action => action.action === 'typing')).toBe(true)

      bot.push({
        chatId: 123,
        messageId: 2,
        senderId: 1,
        senderName: 'RAVU',
        text: 'later',
      })
      await vi.waitFor(async () => {
        const view = resultText(await callTool(ravugram.client, 'open', { chat_id: 123 }))
        expect(view).toContain('#2')
      })
      await Bun.sleep(500)
      const typingBefore = bot.chatActions.length
      const second = await callTool(ravugram.client, 'send', { text: 'ok' })
      expect(second.isError).not.toBe(true)
      expect(bot.chatActions).toHaveLength(typingBefore)
    }
    finally {
      await ravugram.close()
    }
  })

  it('sends every bubble even when a new message arrives', async () => {
    const ravugram = await start({
      sendPacingCapMs: 600,
      sendPacingMsPerChar: 20,
      sendTypingIntervalMs: 50,
    })
    try {
      await openChat(ravugram.client)
      const pending = callTool(ravugram.client, 'send', {
        text: [
          'a',
          'b'.repeat(100),
          'c'.repeat(100),
        ],
      })
      await vi.waitFor(() => expect(bot.sent).toHaveLength(1), { timeout: 3000 })

      bot.push({
        chatId: 123,
        messageId: 2,
        senderId: 1,
        senderName: 'RAVU',
        text: 'hold on',
      })
      const result = await pending
      expect(result.isError).not.toBe(true)
      expect(resultText(result)).toBe('sent messages 1, 2, 3')
      expect(bot.sent).toHaveLength(3)
    }
    finally {
      await ravugram.close()
    }
  })

  it('waits for retry_after and retries the bubble', async () => {
    await bot.stop()
    bot = createFakeBotApi({ rateLimitOnce: 1 })
    const ravugram = await start({ sendTimeoutMs: 300 })
    try {
      await openChat(ravugram.client)
      const result = await callTool(ravugram.client, 'send', { text: 'again' })
      expect(result.isError).not.toBe(true)
      expect(bot.attempts()).toBe(2)
      expect(bot.attemptTimes).toHaveLength(2)
      expect(bot.attemptTimes[1] - bot.attemptTimes[0]).toBeGreaterThanOrEqual(900)
      expect(bot.sent).toHaveLength(1)
      expect(resultText(result)).toBe('sent message 1')
    }
    finally {
      await ravugram.close()
    }
  })

  it('replies with reply_parameters and returns Telegram’s error when the quote is not an exact substring', async () => {
    const ravugram = await start()
    try {
      await openChat(ravugram.client)
      const quoted = await callTool(ravugram.client, 'send', {
        reply_parameters: { message_id: 1, quote: 'hell' },
        text: 'answer',
      })
      expect(quoted.isError).not.toBe(true)
      await vi.waitFor(() => expect(bot.sent).toHaveLength(1))
      expect(bot.sent[0].reply_parameters).toEqual({ message_id: 1, quote: 'hell' })

      const missing = await callTool(ravugram.client, 'send', {
        reply_parameters: { message_id: 1, quote: 'not there' },
        text: 'answer',
      })
      expect(missing.isError).toBe(true)
      expect(resultText(missing)).toContain('QUOTE_NOT_FOUND')
      expect(bot.sent).toHaveLength(1)
    }
    finally {
      await ravugram.close()
    }
  })

  it('edits a message it sent', async () => {
    const ravugram = await start()
    try {
      await openChat(ravugram.client)
      await callTool(ravugram.client, 'send', { text: 'before' })
      await vi.waitFor(() => expect(bot.sent).toHaveLength(1))

      const edited = await callTool(ravugram.client, 'edit', { message_id: 1, text: '**after**' })
      expect(edited.isError).not.toBe(true)
      await vi.waitFor(() => expect(bot.edits).toHaveLength(1))
      expect(bot.edits[0]).toMatchObject({ chat_id: 123, message_id: 1, text: 'after' })
      expect(bot.edits[0].entities).toEqual([
        { length: 5, offset: 0, type: 'bold' },
      ])

      const view = resultText(await callTool(ravugram.client, 'open', { chat_id: 123 }))
      expect(view).toContain('after')
      expect(view).not.toContain('before')
    }
    finally {
      await ravugram.close()
    }
  })

  it('unsends a message it sent', async () => {
    const ravugram = await start()
    try {
      await openChat(ravugram.client)
      await callTool(ravugram.client, 'send', { text: 'remove me' })
      await vi.waitFor(() => expect(bot.sent).toHaveLength(1))

      const unsent = await callTool(ravugram.client, 'unsend', { message_id: 1 })
      expect(unsent.isError).not.toBe(true)
      await vi.waitFor(() => expect(bot.deletions).toHaveLength(1))
      expect(bot.deletions[0]).toMatchObject({ chat_id: 123, message_id: 1 })

      const view = resultText(await callTool(ravugram.client, 'open', { chat_id: 123 }))
      expect(view).not.toContain('remove me')
    }
    finally {
      await ravugram.close()
    }
  })

  it('sends to a named chat, forwards Bot API parameters and drops parse_mode', async () => {
    const ravugram = await start()
    try {
      const sent = await callTool(ravugram.client, 'send', {
        chat_id: 456,
        disable_notification: true,
        entities: [
          { length: 4, offset: 0, type: 'code' },
        ],
        link_preview_options: { is_disabled: true },
        parse_mode: 'HTML',
        protect_content: true,
        text: '**forwarded**',
      })
      expect(sent.isError).not.toBe(true)
      expect(bot.sent).toHaveLength(1)
      expect(bot.sent[0]).toMatchObject({
        chat_id: 456,
        disable_notification: true,
        link_preview_options: { is_disabled: true },
        protect_content: true,
        text: 'forwarded',
      })
      expect(bot.sent[0].parse_mode).toBeUndefined()
      expect(bot.sent[0].entities).toEqual([
        { length: 9, offset: 0, type: 'bold' },
      ])

      const snapshot = resultText(await callTool(ravugram.client, 'snapshot'))
      expect(snapshot).toContain('chat=456 ""')
      expect(snapshot).not.toContain('null')
    }
    finally {
      await ravugram.close()
    }
  })

  it('edits and unsends by chat_id without an open chat', async () => {
    const ravugram = await start()
    try {
      const sent = await callTool(ravugram.client, 'send', { chat_id: 123, text: 'before' })
      expect(sent.isError).not.toBe(true)

      const edited = await callTool(ravugram.client, 'edit', { chat_id: 123, message_id: 1, text: 'after' })
      expect(edited.isError).not.toBe(true)
      expect(bot.edits[0]).toMatchObject({ chat_id: 123, message_id: 1, text: 'after' })

      const unsent = await callTool(ravugram.client, 'unsend', { chat_id: 123, message_id: 1 })
      expect(unsent.isError).not.toBe(true)
      expect(bot.deletions[0]).toMatchObject({ chat_id: 123, message_id: 1 })
    }
    finally {
      await ravugram.close()
    }
  })

  it('returns Telegram’s error for an unknown message unchanged', async () => {
    const ravugram = await start()
    try {
      const result = await callTool(ravugram.client, 'edit', { chat_id: 123, message_id: 999, text: 'changed' })
      expect(result.isError).toBe(true)
      expect(resultText(result)).toContain('Bad Request: message to edit not found')
    }
    finally {
      await ravugram.close()
    }
  })

  it('calls a Bot API method and returns its result as JSON', async () => {
    const ravugram = await start()
    try {
      const result = await callTool(ravugram.client, 'call', {
        method: 'getChat',
        params: { chat_id: 456 },
      })
      expect(result.isError).not.toBe(true)
      expect(JSON.parse(resultText(result))).toEqual({ id: 456, type: 'private' })
    }
    finally {
      await ravugram.close()
    }
  })

  it('refuses a call method that would break its update loop', async () => {
    const ravugram = await start()
    try {
      const result = await callTool(ravugram.client, 'call', { method: 'logOut' })
      expect(result.isError).toBe(true)
      expect(resultText(result)).toContain('update loop')
      expect(bot.methods).not.toContain('logOut')
    }
    finally {
      await ravugram.close()
    }
  })

  it('writes a message returned by call to the store and updates it instead of duplicating it', async () => {
    const ravugram = await start()
    try {
      const sent = await callTool(ravugram.client, 'call', {
        method: 'sendMessage',
        params: { chat_id: 456, text: 'from call' },
      })
      expect(sent.isError).not.toBe(true)
      const message = JSON.parse(resultText(sent)) as { chat: { id: number }, message_id: number, text: string }
      expect(message).toMatchObject({
        chat: { id: 456 },
        text: 'from call',
      })

      const view = resultText(await callTool(ravugram.client, 'open', { chat_id: 456 }))
      expect(view).toContain(`#${message.message_id}`)
      expect(view).toContain('from call')

      const edited = await callTool(ravugram.client, 'call', {
        method: 'editMessageText',
        params: { chat_id: 456, message_id: message.message_id, text: 'edited through call' },
      })
      expect(edited.isError).not.toBe(true)

      const after = resultText(await callTool(ravugram.client, 'open', { chat_id: 456 }))
      expect(after).toContain('edited through call')
      expect(after).not.toContain('from call')
      expect(after.split('\n').filter(line => line.startsWith(`#${message.message_id} `))).toHaveLength(1)
    }
    finally {
      await ravugram.close()
    }
  })
})
