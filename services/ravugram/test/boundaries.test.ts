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

describe('boundaries', () => {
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
      allowUserIds: [1, 2, 3],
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

  it('mutes and unmutes a private chat, so a muted chat only raises its unread count', async () => {
    const ravugram = await start()
    try {
      bot.push({
        chatId: 2,
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
        text: 'before the mute',
      })
      await vi.waitFor(async () => {
        expect((await pollEvents(ravugram.client, null)).events).toHaveLength(1)
      })
      const muted = await callTool(ravugram.client, 'boundaries', { action: 'mute', chat_id: 2 })
      expect(muted.isError).not.toBe(true)
      expect(resultText(muted)).toContain('unread count')
      expect(resultText(await callTool(ravugram.client, 'boundaries', { action: 'list' }))).toContain('muted "Lin" user=2')

      bot.push({
        chatId: 2,
        messageId: 2,
        senderId: 2,
        senderName: 'Lin',
        text: 'while muted',
      })
      await vi.waitFor(() => expect(bot.offsets).toContain(3))
      await Bun.sleep(200)
      expect((await pollEvents(ravugram.client, '1')).events).toHaveLength(0)
      expect(resultText(await callTool(ravugram.client, 'snapshot'))).toContain('chat=2 "Lin" unread=2')

      const unmuted = await callTool(ravugram.client, 'boundaries', { action: 'unmute', chat_id: 2 })
      expect(unmuted.isError).not.toBe(true)
      bot.push({
        chatId: 2,
        messageId: 3,
        senderId: 2,
        senderName: 'Lin',
        text: 'after the unmute',
      })
      await vi.waitFor(async () => {
        const events = await pollEvents(ravugram.client, '1')
        expect(events.events).toHaveLength(1)
        expect(events.events[0].data).toMatchObject({ chatId: 2, messageId: 3 })
      })
    }
    finally {
      await ravugram.close()
    }
  })

  it('follows and unfollows a group with unmute and mute, while still refusing to block a group', async () => {
    const ravugram = await start()
    try {
      const followed = await callTool(ravugram.client, 'boundaries', { action: 'unmute', chat_id: -100 })
      expect(followed.isError).not.toBe(true)
      expect(resultText(followed)).toContain('followed chat=-100')
      expect(resultText(await callTool(ravugram.client, 'boundaries', { action: 'list' }))).toContain('followed chat=-100')

      const unfollowed = await callTool(ravugram.client, 'boundaries', { action: 'mute', chat_id: '-100:5' })
      expect(unfollowed.isError).not.toBe(true)
      expect(resultText(unfollowed)).toContain('muted chat=-100')
      expect(resultText(await callTool(ravugram.client, 'boundaries', { action: 'list' }))).toBe('No chat is muted and no one is blocked.')

      const blocked = await callTool(ravugram.client, 'boundaries', { action: 'block', chat_id: -100 })
      expect(blocked.isError).toBe(true)
      expect(resultText(blocked)).toContain('one person')
    }
    finally {
      await ravugram.close()
    }
  })

  it('blocks and unblocks an account, and a blocked account is neither stored nor pushed', async () => {
    const ravugram = await start({
      allowUserIds: undefined,
      blockUserIds: [99],
    })
    try {
      bot.push({
        chatId: 2,
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
        text: 'before the block',
      })
      await vi.waitFor(async () => {
        expect((await pollEvents(ravugram.client, null)).events).toHaveLength(1)
      })
      const blocked = await callTool(ravugram.client, 'boundaries', { action: 'block', chat_id: 2 })
      expect(blocked.isError).not.toBe(true)
      expect(resultText(blocked)).toContain('no longer stored or pushed')
      expect(resultText(await callTool(ravugram.client, 'boundaries', { action: 'list' }))).toContain('blocked "Lin" user=2')

      bot.push({
        chatId: 2,
        messageId: 2,
        senderId: 2,
        senderName: 'Lin',
        text: 'while blocked',
      })
      await vi.waitFor(() => expect(bot.offsets).toContain(3))
      await Bun.sleep(200)
      expect((await pollEvents(ravugram.client, '1')).events).toHaveLength(0)
      const whileBlocked = resultText(await callTool(ravugram.client, 'snapshot'))
      expect(whileBlocked).toContain('chat=2 "Lin" unread=1')
      expect(resultText(await callTool(ravugram.client, 'search', { query: 'while' }))).toBe('No message matches "while".')

      const unblocked = await callTool(ravugram.client, 'boundaries', { action: 'unblock', chat_id: 2 })
      expect(unblocked.isError).not.toBe(true)
      bot.push({
        chatId: 2,
        messageId: 3,
        senderId: 2,
        senderName: 'Lin',
        text: 'after the unblock',
      })
      await vi.waitFor(async () => {
        const events = await pollEvents(ravugram.client, '1')
        expect(events.events).toHaveLength(1)
        expect(events.events[0].data).toMatchObject({ chatId: 2, messageId: 3 })
      })
      expect(resultText(await callTool(ravugram.client, 'boundaries', { action: 'list' }))).toBe('No chat is muted and no one is blocked.')
    }
    finally {
      await ravugram.close()
    }
  })

  it('refuses to block the owner and says why', async () => {
    const ravugram = await start()
    try {
      const result = await callTool(ravugram.client, 'boundaries', { action: 'block', chat_id: 1 })
      expect(result.isError).toBe(true)
      expect(resultText(result)).toContain('owner')
      expect(resultText(await callTool(ravugram.client, 'boundaries', { action: 'list' }))).toBe('No chat is muted and no one is blocked.')
    }
    finally {
      await ravugram.close()
    }
  })

  it('lets the owner\'s allow list win over her block', async () => {
    const ravugram = await start({
      allowUserIds: [1, 2],
    })
    try {
      expect(resultText(await callTool(ravugram.client, 'boundaries', { action: 'block', chat_id: 2 })).startsWith('blocked')).toBe(true)
      bot.push({
        chatId: 2,
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
        text: 'still allowed',
      })
      await vi.waitFor(async () => {
        expect((await pollEvents(ravugram.client, null)).events).toHaveLength(1)
      })
      expect(resultText(await callTool(ravugram.client, 'snapshot'))).toContain('chat=2')
    }
    finally {
      await ravugram.close()
    }
  })

  it('lets the owner\'s block list win over her unblock', async () => {
    const ravugram = await start({
      allowUserIds: undefined,
      blockUserIds: [3],
    })
    try {
      expect(resultText(await callTool(ravugram.client, 'boundaries', { action: 'unblock', chat_id: 3 })).startsWith('unblocked')).toBe(true)
      bot.push({
        chatId: 3,
        messageId: 1,
        senderId: 3,
        senderName: 'Ming',
        text: 'blocked by the owner',
      })
      await vi.waitFor(() => expect(bot.offsets).toContain(2))
      await Bun.sleep(200)
      expect((await pollEvents(ravugram.client, null)).events).toHaveLength(0)
      expect(resultText(await callTool(ravugram.client, 'snapshot'))).toBe('No chats.')
    }
    finally {
      await ravugram.close()
    }
  })

  it('keeps the mute and the block across a restart', async () => {
    const first = await start({
      allowUserIds: undefined,
      blockUserIds: [99],
    })
    let second: Awaited<ReturnType<typeof start>> | undefined
    try {
      expect(resultText(await callTool(first.client, 'boundaries', { action: 'mute', chat_id: 2 })).startsWith('muted')).toBe(true)
      expect(resultText(await callTool(first.client, 'boundaries', { action: 'unmute', chat_id: -100 })).startsWith('followed')).toBe(true)
      expect(resultText(await callTool(first.client, 'boundaries', { action: 'block', chat_id: 3 })).startsWith('blocked')).toBe(true)
      await first.close()

      second = await start({
        allowUserIds: undefined,
        blockUserIds: [99],
      })
      expect(resultText(await callTool(second.client, 'boundaries', { action: 'list' }))).toBe('muted user=2\nfollowed chat=-100\nblocked user=3')

      bot.push({
        chatId: 2,
        messageId: 1,
        senderId: 2,
        senderName: 'Lin',
        text: 'to a muted chat after a restart',
      })
      bot.push({
        chatId: 3,
        messageId: 1,
        senderId: 3,
        senderName: 'Ming',
        text: 'from a blocked account after a restart',
      })
      await vi.waitFor(() => expect(bot.offsets).toContain(3))
      await Bun.sleep(200)
      expect((await pollEvents(second.client, null)).events).toHaveLength(0)
      const snapshot = resultText(await callTool(second.client, 'snapshot'))
      expect(snapshot).toContain('chat=2 "Lin" unread=1')
      expect(snapshot).not.toContain('chat=3')
    }
    finally {
      await first.close()
      await second?.close()
    }
  })
})
