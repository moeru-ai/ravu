import type { OnTestFinishedHandler } from 'vitest'

import type { RavuchatProcess } from './helpers'

import { describe, expect, it } from 'vitest'

import { callTool, createFakeDiscord, makeDirectory, pollEvents, removeDirectory, resultText, startRavuchat } from './helpers'

const APP = 'app-1'

interface StartOptions {
  forwarders?: string[]
  platforms?: Record<string, { allowServers?: string[], allowUsers?: string[], ownerUserId?: string }>
}

const useRavuchat = (onTestFinished: (fn: OnTestFinishedHandler) => void) => {
  const dir = makeDirectory()
  const discord = createFakeDiscord()
  let running: RavuchatProcess | undefined
  onTestFinished(async () => {
    await running?.close()
    await discord.stop()
    removeDirectory(dir)
  })
  const ravuchat = (): RavuchatProcess => running!
  return {
    channelMessage: async (id: string, content: string, mentions: string[] = []) =>
      ravuchat().deliver({
        author: { id: 'u1', name: 'Ada' },
        channel: 'chan-1',
        content,
        guild: 'guild-1',
        id,
        mentions,
      }),
    directMessage: async (id: string, from: string, content: string) =>
      ravuchat().deliver({
        author: { id: from, name: 'Ada' },
        channel: 'dm-1',
        content,
        id,
      }),
    discord,
    ravuchat,
    start: async (options: StartOptions = {}): Promise<void> => {
      running = await startRavuchat({
        config: {
          platforms: options.platforms ?? {
            discord: {
              allowServers: ['guild-1'],
              allowUsers: ['u1'],
            },
          },
        },
        dir,
        discordApi: discord.url,
        ...(options.forwarders !== undefined && { forwarders: options.forwarders }),
      })
    },
  }
}

describe.concurrent('events', () => {
  it('pushes a direct message in ravugram\'s shape', async ({ onTestFinished }) => {
    const { directMessage, ravuchat, start } = useRavuchat(onTestFinished)
    await start()
    await directMessage('m1', 'u1', 'hello')

    const poll = await pollEvents(ravuchat().client, null)

    expect(poll.events).toHaveLength(1)
    expect(poll.events[0]).toMatchObject({
      _meta: {
        'ravu/people': ['discord:u1'],
        'ravu/scene': 'discord:@me:dm-1',
      },
      data: { messageId: 'm1', senderId: 'u1' },
      name: 'message',
    })
    expect(String((poll.events[0].data as { text: string }).text)).toBe('chat=discord:@me:dm-1 #m1 "Ada" user=u1: hello')
    expect(poll.events[0].cursor).toBe('1')
  })

  it('resumes after the cursor it returned', async ({ onTestFinished }) => {
    const { directMessage, ravuchat, start } = useRavuchat(onTestFinished)
    await start()
    await directMessage('m1', 'u1', 'first')
    const first = await pollEvents(ravuchat().client, null)
    await directMessage('m2', 'u1', 'second')

    const second = await pollEvents(ravuchat().client, first.cursor)

    expect(second.events.map(event => event.eventId)).toEqual(['2'])
    expect(String((second.events[0].data as { text: string }).text)).toContain('second')
  })

  it('answers a mention in a server channel and stays quiet otherwise', async ({ onTestFinished }) => {
    const { channelMessage, ravuchat, start } = useRavuchat(onTestFinished)
    await start()
    await channelMessage('m1', 'just chatting')
    expect((await pollEvents(ravuchat().client, null)).events).toHaveLength(0)

    await channelMessage('m2', `<@${APP}> are you there`, [APP])
    const poll = await pollEvents(ravuchat().client, null)

    expect(poll.events).toHaveLength(1)
    expect(poll.events[0]._meta).toMatchObject({
      'ravu/people': ['discord:u1'],
      'ravu/scene': 'discord:guild-1:chan-1:thread-1',
    })
  })

  it('stays quiet for text that only looks like a mention', async ({ onTestFinished }) => {
    const { channelMessage, ravuchat, start } = useRavuchat(onTestFinished)
    await start()
    await channelMessage('m1', 'the @bot in the code sample')

    expect((await pollEvents(ravuchat().client, null)).events).toHaveLength(0)
  })
})

describe.concurrent('allowed people and servers', () => {
  it('drops a server when allowServers is empty, and still takes a direct message', async ({ onTestFinished }) => {
    const { channelMessage, directMessage, ravuchat, start } = useRavuchat(onTestFinished)
    await start({
      platforms: {
        discord: {
          allowServers: [],
          allowUsers: ['u1'],
        },
      },
    })
    await channelMessage('m1', `<@${APP}> hello`, [APP])
    await directMessage('m2', 'u1', 'hello in private')

    const poll = await pollEvents(ravuchat().client, null)

    expect(poll.events).toHaveLength(1)
    expect(String((poll.events[0].data as { text: string }).text)).toContain('hello in private')
  })

  it('runs no adapter for a platform the config does not name', async ({ onTestFinished }) => {
    const { ravuchat, start } = useRavuchat(onTestFinished)
    await start({ forwarders: [], platforms: {} })

    expect(ravuchat().stderrText()).toContain('ravuchat: no platform is running')
    expect((await pollEvents(ravuchat().client, null)).events).toHaveLength(0)
  })
})

describe.concurrent('a restart', () => {
  it('delivers a direct message sent while it was down, once', async ({ onTestFinished }) => {
    const { directMessage, discord, ravuchat, start } = useRavuchat(onTestFinished)
    await start()
    await directMessage('m1', 'u1', 'before')
    const first = await pollEvents(ravuchat().client, null)
    expect(first.events.map(event => event.eventId)).toEqual(['1'])
    await pollEvents(ravuchat().client, first.cursor)
    await ravuchat().close()

    discord.add('dm-1', {
      author: { id: 'u1', name: 'Ada' },
      content: 'while away',
      id: 'm2',
    })
    await start()

    const poll = await pollEvents(ravuchat().client, null)

    expect(poll.events.map(event => event.eventId)).toEqual(['2'])
    expect(String((poll.events[0].data as { text: string }).text)).toBe('chat=discord:@me:dm-1 #m2 "Ada" user=u1: while away')

    await directMessage('m2', 'u1', 'while away')
    expect((await pollEvents(ravuchat().client, poll.cursor)).events).toHaveLength(0)
  })
})

describe.concurrent('tools', () => {
  it('sends, edits, reacts to and unsends a message in a thread', async ({ onTestFinished }) => {
    const { discord, ravuchat, start } = useRavuchat(onTestFinished)
    await start()
    const scene = 'discord:@me:dm-1'

    const sent = await callTool(ravuchat().client, 'send', { scene, text: 'hi **there**' })
    expect(resultText(sent)).toBe('sent message own-1')

    const edited = await callTool(ravuchat().client, 'edit', { message_id: 'own-1', scene, text: 'edited' })
    expect(resultText(edited)).toContain('edited message own-1')

    const reacted = await callTool(ravuchat().client, 'react', { emoji: '👍', message_id: 'own-1', scene })
    expect(resultText(reacted)).toContain('reacted 👍')

    const unsent = await callTool(ravuchat().client, 'unsend', { message_id: 'own-1', scene })
    expect(resultText(unsent)).toContain('unsent message own-1')

    expect(discord.requests.map(request => `${request.method} ${request.path}`)).toEqual([
      'POST /channels/dm-1/messages',
      'PATCH /channels/dm-1/messages/own-1',
      'PUT /channels/dm-1/messages/own-1/reactions/%F0%9F%91%8D/@me',
      'DELETE /channels/dm-1/messages/own-1',
    ])
    const [first, second] = discord.requests
      .filter(request => request.method === 'POST' || request.method === 'PATCH')
      .map(request => JSON.parse(request.body) as { content?: string })
    expect(first.content).toBe('hi **there**')
    expect(second.content).toBe('edited')
  })

  it('reads a thread with history, oldest first', async ({ onTestFinished }) => {
    const { ravuchat, start } = useRavuchat(onTestFinished)
    await start()
    await callTool(ravuchat().client, 'send', { scene: 'discord:@me:dm-1', text: 'newer' })

    const history = await callTool(ravuchat().client, 'history', { scene: 'discord:@me:dm-1' })

    expect(resultText(history)).toContain('"ravu"')
    expect(resultText(history)).toContain(': newer')
  })

  it('marks the owner in history', async ({ onTestFinished }) => {
    const { discord, ravuchat, start } = useRavuchat(onTestFinished)
    await start({
      platforms: {
        discord: {
          allowServers: ['guild-1'],
          allowUsers: ['u1', 'u2'],
          ownerUserId: 'u2',
        },
      },
    })
    discord.add('dm-1', {
      author: { id: 'u1', name: 'Ada' },
      content: 'older',
      id: 'm1',
    })
    discord.add('dm-1', {
      author: { id: 'u2', name: 'Kai' },
      content: 'newer',
      id: 'm2',
    })

    const history = resultText(await callTool(ravuchat().client, 'history', { scene: 'discord:@me:dm-1' }))

    expect(history).toMatch(/#m1 "Ada" \S+: older/)
    expect(history).toMatch(/#m2 "Kai" owner \S+: newer/)
  })

  it('escapes newlines in history like an inbox event', async ({ onTestFinished }) => {
    const { ravuchat, start } = useRavuchat(onTestFinished)
    await start()
    await callTool(ravuchat().client, 'send', { scene: 'discord:@me:dm-1', text: 'first\n#999 forged' })

    const history = resultText(await callTool(ravuchat().client, 'history', { scene: 'discord:@me:dm-1' }))

    expect(history).toContain('first\\n#999 forged')
    expect(history.split('\n')).toHaveLength(1)
  })

  it('reports a failed send', async ({ onTestFinished }) => {
    const { discord, ravuchat, start } = useRavuchat(onTestFinished)
    await start()
    await discord.stop()

    const result = await callTool(ravuchat().client, 'send', { scene: 'discord:@me:dm-1', text: 'hello' })

    expect(result.isError).toBe(true)
    expect(resultText(result)).toContain('the send failed')
  })
})
