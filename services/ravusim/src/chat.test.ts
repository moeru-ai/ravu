import type { PollResult } from '@ravu/mcp-events'

import { Client, fromJsonSchema, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { say, scripted } from '@ravu/core/testing'
import { parsePollResult } from '@ravu/mcp-events'
import { describe, expect, it } from 'vitest'

import { startSimChat } from './chat'
import { createSimClock } from './clock'

const MINUTE = 60_000
const HOUR = 3_600_000
const START = Date.UTC(2026, 10, 23, 0, 0)
const END = START + 24 * HOUR

const anyObject = fromJsonSchema({ type: 'object' })

const settle = async (): Promise<void> => {
  await Bun.sleep(100)
}

const open = async (url: string): Promise<Client> => {
  const client = new Client({ name: 'simchat-test', version: '0.0.0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(url)))
  return client
}

const poll = async (client: Client, cursor: null | string): Promise<PollResult> => {
  const raw = await client.request({
    method: 'events/poll',
    params: { cursor, name: 'message' },
  }, anyObject, { timeout: 10_000 })
  const parsed = parsePollResult(raw)
  if (parsed === null)
    throw new Error('simchat returned a malformed poll result')
  return parsed
}

const send = async (client: Client, text: string): Promise<void> => {
  const result = await client.callTool({
    arguments: { text },
    name: 'send',
  })
  expect(result.isError).not.toBe(true)
}

describe('simchat', () => {
  it('splits a JSON list sent as one string into bubbles, and asks the owner once', async () => {
    const clock = createSimClock(START)
    const owner = scripted(say('Morning.'))
    const chat = startSimChat({
      away: [],
      clock,
      messages: [],
      name: 'RAVU',
      owner: { model: owner.model, persona: 'A programmer who is tired in the evening.' },
      timeZone: 'UTC',
    })
    const client = await open(chat.url)
    try {
      const result = await client.callTool({
        arguments: { text: '["Morning", "safe travels"]' },
        name: 'send',
      })
      expect(result.content).toEqual([
        { text: 'sent', type: 'text' },
      ])
      clock.skip(END)
      await settle()
      expect(chat.ownerCalls()).toBe(1)
    }
    finally {
      await client.close()
      await chat.close()
    }
  })

  it('asks the owner once for each message she sends while the owner is present', async () => {
    const clock = createSimClock(START)
    const owner = scripted(say('I see.'), say('And then?'))
    const chat = startSimChat({
      away: [],
      clock,
      messages: [],
      name: 'RAVU',
      owner: { model: owner.model, persona: 'A programmer who is tired in the evening.' },
      timeZone: 'UTC',
    })
    const client = await open(chat.url)
    try {
      await send(client, 'first thing')
      expect(chat.ownerCalls()).toBe(0)

      clock.skip(END)
      await settle()
      expect(chat.ownerCalls()).toBe(1)

      await send(client, 'second thing')
      clock.skip(END)
      await settle()
      expect(chat.ownerCalls()).toBe(2)
      expect(JSON.stringify(owner.inputs[0])).toContain('first thing')
      expect(owner.inputs[0].find(message => message.role === 'system')?.content).toContain('A programmer who is tired in the evening.')
    }
    finally {
      await client.close()
      await chat.close()
    }
  })

  it('asks nothing while the owner is away, and reads the backlog once on return', async () => {
    const clock = createSimClock(START + HOUR + 5 * MINUTE)
    const owner = scripted(say('I am back.'))
    const chat = startSimChat({
      away: [
        { from: START + HOUR, to: START + 2 * HOUR },
      ],
      clock,
      messages: [],
      name: 'RAVU',
      owner: { model: owner.model, persona: 'A programmer who is tired in the evening.' },
      timeZone: 'UTC',
    })
    const client = await open(chat.url)
    try {
      await send(client, 'while you were out')
      expect(chat.ownerCalls()).toBe(0)

      clock.skip(END)
      await settle()
      expect(chat.ownerCalls()).toBe(1)
      expect(JSON.stringify(owner.inputs[0])).toContain('while you were out')
      expect(JSON.stringify(owner.inputs[0])).toContain('away from')
    }
    finally {
      await client.close()
      await chat.close()
    }
  })

  it('sends a fixed message at its time without asking the owner, marked as the owner', async () => {
    const clock = createSimClock(START)
    const owner = scripted()
    const chat = startSimChat({
      away: [],
      clock,
      messages: [
        { at: START + 5 * MINUTE, text: 'Morning, I am off to work' },
      ],
      name: 'RAVU',
      owner: { model: owner.model, persona: 'A programmer who is tired in the evening.' },
      timeZone: 'UTC',
    })
    const client = await open(chat.url)
    try {
      clock.skip(END)
      await settle()
      const { events } = await poll(client, null)
      expect(events).toHaveLength(1)
      expect(events[0].data).toMatchObject({ text: 'Morning, I am off to work' })
      expect(events[0]._meta).toMatchObject({
        'ravu/owners': ['1'],
        'ravu/people': ['1'],
      })
      expect(chat.ownerCalls()).toBe(0)
    }
    finally {
      await client.close()
      await chat.close()
    }
  })

  it('leaves no timer armed once closed', async () => {
    const clock = createSimClock(START)
    const chat = startSimChat({
      away: [
        { from: START + HOUR, to: START + 2 * HOUR },
      ],
      clock,
      messages: [
        { at: START + 3 * HOUR, text: 'later' },
      ],
      name: 'RAVU',
      timeZone: 'UTC',
    })
    await chat.close()
    expect(clock.skip(END)).toBe(END)
  })

  it('delivers a scripted group line with the group scene and its sender', async () => {
    const clock = createSimClock(START)
    const members = scripted(say(''))
    const chat = startSimChat({
      away: [],
      clock,
      group: {
        members: [
          { name: 'Lin', persona: 'A student.' },
        ],
        messages: [
          { at: START + 5 * MINUTE, from: 'Lin', text: 'anyone know a good terminal editor?' },
        ],
        model: members.model,
        name: 'Moeru',
      },
      messages: [],
      name: 'RAVU',
      timeZone: 'UTC',
    })
    const client = await open(chat.url)
    try {
      clock.skip(END)
      await settle()
      clock.skip(END)
      await settle()
      const { events } = await poll(client, null)
      expect(events).toHaveLength(1)
      expect(events[0]._meta).toMatchObject({
        'ravu/people': ['2'],
        'ravu/scene': 'simchat:group',
      })
      expect(events[0]._meta).not.toHaveProperty('ravu/owners')
      expect(events[0].data).toMatchObject({
        chatId: -1,
        groupTitle: 'Moeru',
        rawText: 'anyone know a good terminal editor?',
        senderId: 2,
        senderName: 'Lin',
      })
      expect(JSON.stringify(events[0].data.text)).toContain('Lin')
      expect(JSON.stringify(events[0].data.text)).toContain('Moeru')
      expect(chat.ownerCalls()).toBe(1)
    }
    finally {
      await client.close()
      await chat.close()
    }
  })

  it('sends her group message into the group and returns one member call as events', async () => {
    const clock = createSimClock(START)
    const members = scripted(say('Lin: I use Vim.\nKai: Neovim is nicer.'))
    const chat = startSimChat({
      away: [],
      clock,
      group: {
        members: [
          { name: 'Lin', persona: 'A student who likes memes.' },
          { name: 'Kai', persona: 'A designer who likes simple tools.' },
        ],
        messages: [],
        model: members.model,
        name: 'Moeru',
      },
      messages: [],
      name: 'RAVU',
      timeZone: 'UTC',
    })
    const client = await open(chat.url)
    try {
      const result = await client.callTool({
        arguments: { chat: 'group', text: 'What editor do you use?' },
        name: 'send',
      })
      expect(result.content).toEqual([
        { text: 'sent', type: 'text' },
      ])
      clock.skip(END)
      await settle()
      expect(chat.ownerCalls()).toBe(1)
      expect(JSON.stringify(members.inputs[0])).toContain('What editor do you use?')
      expect(JSON.stringify(members.inputs[0])).toContain('A designer who likes simple tools.')

      const { events } = await poll(client, null)
      expect(events).toHaveLength(2)
      expect(events.every(event => event._meta?.['ravu/scene'] === 'simchat:group')).toBe(true)
      expect(events.map(event => event.data.senderName)).toEqual(['Lin', 'Kai'])
      expect(events.map(event => event.data.rawText)).toEqual(['I use Vim.', 'Neovim is nicer.'])
      expect(events.every(event => event._meta?.['ravu/owners'] === undefined)).toBe(true)
    }
    finally {
      await client.close()
      await chat.close()
    }
  })

  it('lets the owner answer in the group only with a persona and after being away, while members still answer', async () => {
    const clock = createSimClock(START)
    const members = scripted(say('Lin: I am here.'))
    const owner = scripted(say('I am back.'))
    const chat = startSimChat({
      away: [
        { from: START, to: START + 2 * HOUR },
      ],
      clock,
      group: {
        members: [
          { name: 'Lin', persona: 'A student.' },
        ],
        messages: [
          { at: START + 5 * MINUTE, from: 'Lin', text: 'Anyone around?' },
        ],
        model: members.model,
        name: 'Moeru',
      },
      messages: [],
      name: 'RAVU',
      owner: { model: owner.model, persona: 'A developer.' },
      timeZone: 'UTC',
    })
    const client = await open(chat.url)
    try {
      clock.skip(END)
      await settle()
      clock.skip(END)
      await settle()
      expect(chat.ownerCalls()).toBe(1)
      expect(owner.inputs).toHaveLength(0)

      clock.skip(END)
      await settle()
      expect(chat.ownerCalls()).toBe(2)
      expect(owner.inputs).toHaveLength(1)
      expect(JSON.stringify(owner.inputs[0])).toContain('away from')

      const { events } = await poll(client, null)
      expect(events.map(event => event.data.senderName)).toEqual(['Lin', 'Lin', 'RAVU'])
      expect(events.at(-1)?._meta?.['ravu/owners']).toEqual(['1'])
    }
    finally {
      await client.close()
      await chat.close()
    }
  })

  it('never asks a scripted owner without a persona', async () => {
    const clock = createSimClock(START)
    const chat = startSimChat({
      away: [],
      clock,
      messages: [],
      name: 'RAVU',
      timeZone: 'UTC',
    })
    const client = await open(chat.url)
    try {
      await send(client, 'first thing')
      clock.skip(END)
      await settle()
      expect(chat.ownerCalls()).toBe(0)
    }
    finally {
      await client.close()
      await chat.close()
    }
  })
})
