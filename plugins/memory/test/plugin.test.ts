import type { Entry, Journal } from '@ravu/journal'
import type { DecisionModel } from '@xsai/decide'
import type { LanguageModel, TextEvent, Tool } from '@xsai/text'

import type { Hit, MemoryProvider, SearchRequest } from '../src'

import { tmpdir } from 'node:os'

import { systemClock } from '@ravu/core'
import { createFakeHost } from '@ravu/core/testing'
import { createSqliteJournal } from '@ravu/journal/sqlite'
import { tool } from '@xsai/text'
import { expect, it, vi } from 'vitest'

import memoryModule, { memoryProviderKey } from '../src'

import { withProvider } from './fixtures/provider'
import { receive } from './fixtures/receive'

const assistant = (content: string): ReadableStream<TextEvent> => new ReadableStream<TextEvent>({
  start: (controller) => {
    controller.enqueue({
      message: { content, role: 'assistant' },
      reason: 'stop',
      status: 'completed',
      type: 'step.end',
    })
    controller.close()
  },
})

const fakeMemory = (search: (request: SearchRequest) => Promise<Hit[]> = async () => [], through = 0): {
  ingested: Entry[]
  memory: MemoryProvider
  searches: SearchRequest[]
} => {
  const ingested: Entry[] = []
  const searches: SearchRequest[] = []
  return {
    ingested,
    memory: {
      ingest: async (entries) => {
        ingested.push(...entries)
      },
      ingestedThrough: async () => through,
      search: async (request) => {
        searches.push(request)
        return search(request)
      },
    },
    searches,
  }
}

const decision: DecisionModel = async () => {
  throw new Error('The memory plugin has no decision model.')
}

const createMemoryAgent = async ({ journal, memory, model }: {
  journal: Journal
  memory: MemoryProvider
  model: LanguageModel
}) => (createFakeHost({
  clock: systemClock,
  decision,
  model,
  ...withProvider(memory),
  journal,
  settings: {
    character: '',
    home: '',
    timeZone: 'UTC',
  },
}))

it('recalls, ingests only seen messages, and keeps its own notes out', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const { ingested, memory, searches } = fakeMemory(async () => [
    {
      sourceIds: [],
      text: 'A remembered lighthouse.',
      type: 'raw',
    },
  ])
  let input: unknown = []
  let tools: readonly Tool[] = []
  const model: LanguageModel = (options) => {
    input = options.input ?? []
    tools = options.tools ?? []
    return assistant('ok')
  }
  const agent = await createMemoryAgent({
    journal,
    memory,
    model,
  })
  await receive({ host: agent }, { text: 'fresh event' })
  await agent.idle()

  const messages = input as { content?: unknown }[]
  expect(messages.some(message => typeof message.content === 'string' && message.content.includes('<system note="recall">A remembered lighthouse.</system>'))).toBe(true)
  expect(tools.some(tool => tool.name === 'search_memory')).toBe(true)
  expect(searches[0]?.query).toContain('fresh event')

  const stored = await journal.query({
    kinds: ['message'],
  })
  expect(stored.some(entry => typeof entry.data.content === 'string' && entry.data.content.includes('<system note="recall">'))).toBe(true)
  await vi.waitFor(() => expect(ingested.length).toBeGreaterThan(1))
  const ingestedText = ingested.map(entry => typeof (entry as Entry<'message'>).data.content === 'string'
    ? (entry as Entry<'message'>).data.content as string
    : '')
  expect(ingestedText.some(text => text.includes('fresh event'))).toBe(true)
  expect(ingestedText.some(text => text.includes('ok'))).toBe(true)
  expect(ingestedText.some(text => text.startsWith('<context source=') || text.startsWith('<system note='))).toBe(false)
  await agent.stop()
  await journal.close()
})

it('retries a failed ingest on the next turn without failing the turn', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const ingested: Entry[] = []
  let calls = 0
  const memory: MemoryProvider = {
    ingest: async (entries) => {
      calls += 1
      if (calls === 1)
        throw new Error('the index is down')
      ingested.push(...entries)
    },
    ingestedThrough: async () => 0,
    search: async () => [],
  }
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const agent = await createMemoryAgent({
    journal,
    memory,
    model: () => assistant('ok'),
  })
  await receive({ host: agent }, { text: 'first' })
  await agent.idle()
  await vi.waitFor(() => expect(calls).toBe(1))
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('failed to ingest'), expect.anything())

  await receive({ host: agent }, { text: 'second' })
  await agent.idle()
  await vi.waitFor(() => expect(calls).toBe(2))
  const text = ingested.map(entry => (entry as Entry<'message'>).data.content).join('\n')
  expect(text).toContain('first')
  expect(text).toContain('second')
  warn.mockRestore()
  await agent.stop()
  await journal.close()
})

it('does not make her wait for a slow ingest', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const pending = Promise.withResolvers<void>()
  let calls = 0
  const memory: MemoryProvider = {
    ingest: async () => {
      calls += 1
      await pending.promise
    },
    ingestedThrough: async () => 0,
    search: async () => [],
  }
  let steps = 0
  const agent = await createMemoryAgent({
    journal,
    memory,
    model: () => {
      steps += 1
      return assistant('ok')
    },
  })
  await receive({ host: agent }, { text: 'first' })
  await agent.idle()
  await receive({ host: agent }, { text: 'second' })
  await agent.idle()

  expect(steps).toBe(2)
  expect(calls).toBe(1)
  pending.resolve()
  await agent.stop()
  await journal.close()
})

it('delivers a recall that arrives late on her next turn', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const pending = Promise.withResolvers<Hit[]>()
  const { memory } = fakeMemory(async request => request.query.includes('slow')
    ? pending.promise
    : [])
  let input: unknown = []
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const agent = await createMemoryAgent({
    journal,
    memory,
    model: (options) => {
      input = options.input ?? []
      return assistant('ok')
    },
  })
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout'],
  })
  await receive({ host: agent }, { text: 'a slow one' })
  const idle = agent.idle()
  await vi.advanceTimersByTimeAsync(10_000)
  await idle
  vi.useRealTimers()
  expect(JSON.stringify(input)).not.toContain('recall')

  pending.resolve([
    { sourceIds: [], text: 'it came in the end', type: 'derived' },
  ])
  await Bun.sleep(0)
  await receive({ host: agent }, { text: 'next' })
  await agent.idle()
  warn.mockRestore()
  await agent.stop()
  await journal.close()

  expect(JSON.stringify(input)).toContain('it came in the end')
})

it('adds a provider\'s tools unless they shadow another', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const providerTool = (name: string): Tool => tool({
    description: name,
    execute: () => name,
    inputSchema: { properties: {}, type: 'object' },
    name,
  })
  const { memory } = fakeMemory()
  memory.tools = () => [
    providerTool('search_memory'),
    providerTool('reflect'),
  ]
  let tools: readonly Tool[] = []
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const agent = await createMemoryAgent({
    journal,
    memory,
    model: (options) => {
      tools = options.tools ?? []
      return assistant('ok')
    },
  })
  await receive({ host: agent }, { text: 'hello' })
  await agent.idle()
  await agent.stop()
  await journal.close()

  expect(tools.filter(({ name }) => name === 'search_memory')).toHaveLength(1)
  expect(tools.some(({ name }) => name === 'reflect')).toBe(true)
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('search_memory'))
  warn.mockRestore()
})

it('skips a slow recall within the budget', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const pending = Promise.withResolvers<Hit[]>()
  const { memory } = fakeMemory(async () => pending.promise)
  let input: unknown = []
  const model: LanguageModel = (options) => {
    input = options.input ?? []
    return assistant('ok')
  }
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const agent = await createMemoryAgent({
    journal,
    memory,
    model,
  })
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout'],
  })
  await receive({ host: agent }, { text: 'a slow one' })
  const idle = agent.idle()
  await vi.advanceTimersByTimeAsync(10_000)
  await idle
  vi.useRealTimers()

  expect(JSON.stringify(input)).toContain('a slow one')
  expect(JSON.stringify(input)).not.toContain('recall')
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('recall timed out'))
  pending.resolve([])
  warn.mockRestore()
  await agent.stop()
  await journal.close()
})

it('clears a recall block when the next turn finds no new hit', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const { memory } = fakeMemory(async request => request.query.includes('first')
    ? [
        {
          sourceIds: [],
          text: 'an old memory',
          type: 'raw',
        },
      ]
    : [])
  const inputs: unknown[] = []
  const agent = await createMemoryAgent({
    journal,
    memory,
    model: (options) => {
      inputs.push(options.input ?? [])
      return assistant('ok')
    },
  })
  await receive({ host: agent }, { text: 'first event' })
  await agent.idle()
  expect(JSON.stringify(inputs.at(-1))).toContain('an old memory')

  await receive({ host: agent }, { text: 'second event' })
  await agent.idle()
  const last = (inputs.at(-1) as { content?: unknown }[]).at(-1)
  expect(JSON.stringify(last)).not.toContain('an old memory')
  await agent.stop()
  await journal.close()
})

it('resumes recall after the last event of the last delivery', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const [first, second] = await journal.commit([
    {
      data: {
        capability: 'test',
        data: {},
        people: ['test:7'],
        text: 'older event',
      },
      kind: 'event',
    },
    {
      data: {
        capability: 'test',
        data: {},
        people: ['test:7'],
        text: 'later event',
      },
      kind: 'event',
    },
  ])
  await journal.commit([
    {
      causedBy: [first.id, second.id],
      data: { content: 'a reply', role: 'assistant' },
      kind: 'message',
    },
  ])
  const { memory, searches } = fakeMemory()
  const agent = await createMemoryAgent({
    journal,
    memory,
    model: () => assistant('ok'),
  })
  await receive({ host: agent }, { text: 'brand new' })
  await agent.idle()
  await agent.stop()
  await journal.close()

  expect(searches[0]?.query).not.toContain('later event')
  expect(searches[0]?.query).toContain('brand new')
})

it('searches by query or reads messages around a seq', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  let hitSourceIds: string[] = []
  const { memory, searches } = fakeMemory(async () => [
    {
      sourceIds: hitSourceIds,
      text: 'beta memory',
      type: 'raw',
    },
  ])
  let searchTool: Tool | undefined
  const model: LanguageModel = (options) => {
    searchTool = options.tools?.find(tool => tool.name === 'search_memory')
    return assistant('ok')
  }
  const agent = await createMemoryAgent({
    journal,
    memory,
    model,
  })
  await receive({ host: agent }, { text: 'alpha' })
  await agent.idle()

  const execute = (searchTool as undefined | { execute?: (input: unknown) => Promise<string> })?.execute
  expect(execute).toBeDefined()
  const messages = await journal.query({
    kinds: ['message'],
  })
  const target = messages.find(entry => typeof entry.data.content === 'string' && entry.data.content.includes('alpha'))!
  hitSourceIds = [target.id]
  const around = await execute!({ after: 1, around: target.seq, before: 0 })
  expect(around).toContain(`#${target.seq}`)
  expect(around).toContain('alpha')

  const result = await execute!({ query: 'beta' })
  expect(searches.at(-1)).toEqual({ limit: 10, query: 'beta' })
  expect(result).toContain(`#${target.seq}`)
  expect(result).toContain('beta memory')
  await agent.stop()
  await journal.close()
})

it('sends a provider only what comes after what it already has', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  await journal.commit([
    {
      data: { content: 'already there', role: 'user' },
      kind: 'message',
    },
  ])
  const { ingested, memory } = fakeMemory(undefined, 1)
  const agent = await createMemoryAgent({
    journal,
    memory,
    model: () => assistant('ok'),
  })
  await receive({ host: agent }, { text: 'new' })
  await agent.idle()
  await agent.stop()
  await journal.close()

  expect(ingested.map(entry => entry.seq)).not.toContain(1)
  expect(ingested.length).toBeGreaterThan(0)
})

it('keeps automatic recall within its size budget', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const { memory } = fakeMemory(async () => [
    {
      sourceIds: [],
      text: 'x'.repeat(5_000),
      type: 'raw',
    },
    { sourceIds: [], text: 'a short memory', type: 'raw' },
  ])
  let input: unknown = []
  const agent = await createMemoryAgent({
    journal,
    memory,
    model: (options) => {
      input = options.input ?? []
      return assistant('ok')
    },
  })
  await receive({ host: agent }, { text: 'hello' })
  await agent.idle()
  await agent.stop()
  await journal.close()

  expect(JSON.stringify(input)).toContain('<system note=\\"recall\\">a short memory</system>')
  expect(JSON.stringify(input)).not.toContain('xxxx')
})

it('refuses to start with two Memory providers', async () => {
  const provider = {
    build: () => ({
      ingest: async () => {},
      ingestedThrough: async () => 0,
      search: async () => [],
    }),
    dependsOn: {},
  }
  const journal = createSqliteJournal({ path: ':memory:' })
  try {
    await expect(createFakeHost({
      clock: systemClock,
      decision,
      journal,
      model: () => assistant('ok'),
      module: (context) => {
        context.provide(memoryProviderKey, provider)
        context.provide(memoryProviderKey, provider)
        memoryModule(context)
      },
      settings: {
        character: '',
        home: tmpdir(),
        timeZone: 'UTC',
      },
    })).rejects.toThrow(/@ravu\/plugin-memory\/provider/)
  }
  finally {
    await journal.close()
  }
})

it('keeps recited cards and internal ravu events out of memory and recall queries', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const { ingested, memory, searches } = fakeMemory()
  const agent = await createMemoryAgent({
    journal,
    memory,
    model: () => assistant('ok'),
  })
  await journal.commit([
    {
      data: { content: '<card>\n# Koi\n</card>', role: 'user' },
      kind: 'message',
    },
    {
      data: { content: '<summary>\nEarlier.\n</summary>', role: 'user' },
      kind: 'message',
    },
  ])
  await receive({ host: agent }, { capability: 'ravu/glance', text: 'You glance at your phone.' })
  await agent.idle()
  await vi.waitFor(() => expect(ingested.length).toBeGreaterThan(0))

  expect(searches).toHaveLength(0)
  const texts = ingested.map(entry => typeof (entry as Entry<'message'>).data.content === 'string'
    ? (entry as Entry<'message'>).data.content as string
    : '')
  expect(texts.some(text => text.includes('# Koi') || text.includes('Earlier.') || text.includes('You glance at your phone.'))).toBe(false)
  await agent.stop()
  await journal.close()
})
