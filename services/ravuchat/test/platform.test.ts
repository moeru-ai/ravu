import type { Message } from 'chat'

import type { RavuchatConfig } from '../src/config'

import { Buffer } from 'node:buffer'

import { describe, expect, it } from 'vitest'

import { openDatabase } from '../src/database'
import { createInbox } from '../src/inbox'
import { createPlatform } from '../src/platform'
import { createFakeAdapter, fakeMessage } from './helpers'

const ROOM = '!room:server'
const THREAD = `matrix:${ROOM}`

const start = async (options: {
  access?: RavuchatConfig['platforms']
  direct?: boolean
  ignoreMessage?: (message: Message) => boolean
} = {}) => {
  const db = openDatabase(':memory:')
  const access = options.access ?? {
    matrix: {
      allowServers: [ROOM],
      allowUsers: ['u1'],
    },
  }
  const inbox = createInbox(db, access)
  const fake = createFakeAdapter('matrix', { direct: options.direct })
  const platform = await createPlatform({
    access,
    db,
    inbox,
    platforms: [
      {
        adapter: fake.adapter,
        ...(options.ignoreMessage !== undefined && { ignoreMessage: options.ignoreMessage }),
        mentionReported: (message: Message) => message.isMention === true,
        serverOf: () => ROOM,
      },
    ],
  })
  return { fake, inbox, platform }
}

describe('an adapter that cannot name a direct message', () => {
  it('takes a two-person room as a direct message', async () => {
    const { fake, inbox } = await start({ direct: true })

    await fake.emit(THREAD, fakeMessage({ id: 'm1', text: 'hello', threadId: THREAD }))

    const poll = inbox.checkEvents(null)
    expect(poll.events).toHaveLength(1)
    expect(poll.events[0]._meta).toEqual({
      'ravu/people': ['matrix:u1'],
      'ravu/scene': THREAD,
    })
  })

  it('takes a two-person room even when allowServers is empty', async () => {
    const { fake, inbox } = await start({
      access: {
        matrix: {
          allowServers: [],
          allowUsers: ['u1'],
        },
      },
      direct: true,
    })

    await fake.emit(THREAD, fakeMessage({ id: 'm1', text: 'hello', threadId: THREAD }))

    expect(inbox.checkEvents(null).events).toHaveLength(1)
  })

  it('drops a message in a larger room that does not mention her', async () => {
    const { fake, inbox } = await start()

    await fake.emit(THREAD, fakeMessage({ id: 'm1', text: 'hello', threadId: THREAD }))

    expect(inbox.checkEvents(null).events).toHaveLength(0)
  })

  it('takes a mention in a room that is in allowServers', async () => {
    const { fake, inbox } = await start()

    await fake.emit(THREAD, fakeMessage({
      id: 'm1',
      isMention: true,
      text: 'hello',
      threadId: THREAD,
    }))

    const poll = inbox.checkEvents(null)
    expect(poll.events).toHaveLength(1)
    expect(poll.events[0]._meta).toEqual({
      'ravu/people': ['matrix:u1'],
      'ravu/scene': THREAD,
    })
  })

  it('takes a mention in a two-person room as a direct message', async () => {
    const { fake, inbox } = await start({
      access: {
        matrix: {
          allowServers: [],
          allowUsers: ['u1'],
        },
      },
      direct: true,
    })

    await fake.emit(THREAD, fakeMessage({
      id: 'm1',
      isMention: true,
      text: 'hello',
      threadId: THREAD,
    }))

    expect(inbox.checkEvents(null).events).toHaveLength(1)
  })

  it('drops a mention in a room that is not in allowServers', async () => {
    const { fake, inbox } = await start({
      access: {
        matrix: {
          allowServers: ['!other:server'],
          allowUsers: ['u1'],
        },
      },
    })

    await fake.emit(THREAD, fakeMessage({
      id: 'm1',
      isMention: true,
      text: 'hello',
      threadId: THREAD,
    }))

    expect(inbox.checkEvents(null).events).toHaveLength(0)
  })

  it('drops a person who is not in allowUsers', async () => {
    const { fake, inbox } = await start({ direct: true })

    await fake.emit(THREAD, fakeMessage({
      id: 'm1',
      senderId: 'u2',
      text: 'hello',
      threadId: THREAD,
    }))

    expect(inbox.checkEvents(null).events).toHaveLength(0)
  })

  it('lets the owner through without an allowUsers entry', async () => {
    const { fake, inbox } = await start({
      access: {
        matrix: {
          allowServers: [],
          allowUsers: [],
          ownerUserId: 'u2',
        },
      },
      direct: true,
    })

    await fake.emit(THREAD, fakeMessage({
      id: 'm1',
      senderId: 'u2',
      text: 'hello',
      threadId: THREAD,
    }))

    expect(inbox.checkEvents(null).events).toHaveLength(1)
  })

  it('keeps a message from a bot out', async () => {
    const { fake, inbox } = await start({ direct: true })

    await fake.emit(THREAD, fakeMessage({
      id: 'm1',
      isBot: true,
      text: 'hello',
      threadId: THREAD,
    }))

    expect(inbox.checkEvents(null).events).toHaveLength(0)
  })

  it('drops everyone when the platform has no config', async () => {
    const { fake, inbox } = await start({ access: {}, direct: true })

    await fake.emit(THREAD, fakeMessage({ id: 'm1', text: 'hello', threadId: THREAD }))

    expect(inbox.checkEvents(null).events).toHaveLength(0)
  })
})

describe('attachments', () => {
  it('forwards an audio attachment as an audio block', async () => {
    const { fake, inbox } = await start({ direct: true })
    const bytes = new Uint8Array([79, 103, 103, 83])

    await fake.emit(THREAD, fakeMessage({
      attachments: [
        {
          fetchData: async () => bytes.buffer,
          mimeType: 'audio/ogg',
          name: 'voice.ogg',
          type: 'audio',
        },
      ],
      id: 'm1',
      text: '',
      threadId: THREAD,
    }))

    const [event] = inbox.checkEvents(null).events
    expect((event.data as { content: unknown }).content).toEqual([
      {
        data: Buffer.from(bytes).toString('base64'),
        mimeType: 'audio/ogg',
        type: 'audio',
      },
    ])
  })

  it('adds an audio note for an audio attachment', async () => {
    const { fake, inbox } = await start({ direct: true })
    const bytes = new Uint8Array([79, 103, 103, 83])

    await fake.emit(THREAD, fakeMessage({
      attachments: [
        {
          fetchData: async () => bytes.buffer,
          mimeType: 'audio/ogg',
          name: 'voice.ogg',
          type: 'audio',
        },
      ],
      id: 'm1',
      text: '',
      threadId: THREAD,
    }))

    const [event] = inbox.checkEvents(null).events
    expect((event.data as { text: string }).text).toContain('[audio]')
  })

  it('adds a video note for a video attachment', async () => {
    const { fake, inbox } = await start({ direct: true })
    const bytes = new Uint8Array([1, 2, 3])

    await fake.emit(THREAD, fakeMessage({
      attachments: [
        {
          fetchData: async () => bytes.buffer,
          mimeType: 'video/mp4',
          name: 'clip.mp4',
          type: 'video',
        },
      ],
      id: 'm1',
      text: '',
      threadId: THREAD,
    }))

    const [event] = inbox.checkEvents(null).events
    expect((event.data as { text: string }).text).toContain('[video]')
  })

  it('adds a file note for an attachment without fetchable data', async () => {
    const { fake, inbox } = await start({ direct: true })

    await fake.emit(THREAD, fakeMessage({
      attachments: [
        {
          mimeType: 'application/pdf',
          name: 'report.pdf',
          type: 'file',
        },
      ],
      id: 'm1',
      text: 'look',
      threadId: THREAD,
    }))

    const [event] = inbox.checkEvents(null).events
    expect((event.data as { text: string }).text).toBe('chat=matrix:!room:server #m1 "Ada" user=u1: look [file: report.pdf]')
  })

  it('keeps an attachment note on an attachment-only message without fetchable data', async () => {
    const { fake, inbox } = await start({ direct: true })

    await fake.emit(THREAD, fakeMessage({
      attachments: [
        {
          mimeType: 'image/png',
          name: 'photo.png',
          type: 'image',
        },
      ],
      id: 'm1',
      text: '',
      threadId: THREAD,
    }))

    const [event] = inbox.checkEvents(null).events
    const text = (event.data as { text: string }).text
    expect(text).toContain('[photo]')
    expect(text).not.toContain('[no text]')
  })

  it('uses fullName for the sender, falling back to userName', async () => {
    const { fake, inbox } = await start({ direct: true })

    await fake.emit(THREAD, fakeMessage({
      id: 'm1',
      senderFullName: 'Ada Lovelace',
      senderUserName: 'ada',
      text: 'full',
      threadId: THREAD,
    }))
    await fake.emit(THREAD, fakeMessage({
      id: 'm2',
      senderFullName: '',
      senderUserName: 'ada',
      text: 'fallback',
      threadId: THREAD,
    }))

    const texts = inbox.checkEvents(null).events.map(event => (event.data as { text: string }).text)
    expect(texts[0]).toContain('"Ada Lovelace"')
    expect(texts[1]).toContain('"ada"')
  })

  it('ignores messages the platform filters out', async () => {
    const { fake, inbox } = await start({
      direct: true,
      ignoreMessage: message => (message.raw as { rel_type?: string }).rel_type === 'm.replace',
    })

    await fake.emit(THREAD, fakeMessage({
      id: 'm1',
      raw: { rel_type: 'm.replace' },
      text: 'edited elsewhere',
      threadId: THREAD,
    }))
    await fake.emit(THREAD, fakeMessage({
      id: 'm2',
      text: 'kept',
      threadId: THREAD,
    }))

    const events = inbox.checkEvents(null).events
    expect(events).toHaveLength(1)
    expect((events[0].data as { text: string }).text).toContain('kept')
  }, 10_000)
})

describe('a platform that does not start', () => {
  it('leaves the others running and retries', async () => {
    const db = openDatabase(':memory:')
    const inbox = createInbox(db, {})
    const healthy = createFakeAdapter('matrix', { direct: true })
    const broken = createFakeAdapter('slack')
    const brokenInitialize = broken.adapter.initialize.bind(broken.adapter)
    let attempts = 0
    broken.adapter.initialize = async (instance) => {
      attempts += 1
      if (attempts === 1)
        throw new Error('the homeserver is down')
      await brokenInitialize(instance)
    }
    const platform = await createPlatform({
      access: {
        matrix: {
          allowServers: [],
          allowUsers: ['u1'],
        },
      },
      db,
      inbox,
      platforms: [
        {
          adapter: healthy.adapter,
          mentionReported: () => false,
          serverOf: () => ROOM,
        },
        {
          adapter: broken.adapter,
          mentionReported: () => false,
          serverOf: () => undefined,
        },
      ],
    })

    await healthy.emit(THREAD, fakeMessage({ id: 'm1', text: 'hello', threadId: THREAD }))
    expect(inbox.checkEvents(null).events).toHaveLength(1)
    await expect.poll(() => attempts, { timeout: 7000 }).toBe(2)
    await platform.close()
  }, 10_000)
})
