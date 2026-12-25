import type { PluginModule } from '@ravu/core'
import type { MemoryProvider } from '@ravu/plugin-memory'
import type { DecisionModel } from '@xsai/decide'
import type { LanguageModel, Message, TextEvent, Tool } from '@xsai/text'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import memoryModule, { memoryProviderKey } from '@ravu/plugin-memory'

import { systemClock } from '@ravu/core'
import { createFakeHost } from '@ravu/core/testing'
import { createSqliteJournal } from '@ravu/journal/sqlite'
import { embeddings } from '@xsai/embed'
import { expect, it, vi } from 'vitest'

import { createSqliteMemory } from '../src/sqlite'

interface Seen {
  input?: readonly Message[]
  tools?: readonly Tool[]
}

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

const decision: DecisionModel = async () => {
  throw new Error('The memory plugin has no decision model.')
}

const hitsOf = (hits: { sourceIds: string[], text: string }[]): { sourceIds: string[], text: string }[] => hits.map(hit => ({ sourceIds: hit.sourceIds, text: hit.text }))

const inputOf = (input: Message[] | string | undefined): readonly Message[] => typeof input === 'string'
  ? [
      { content: input, role: 'user' },
    ]
  : input ?? []

const recordingModel = (seen: Seen[]): LanguageModel => (options) => {
  seen.push({
    input: inputOf(options.input),
  })
  return assistant('done')
}

const withProvider = (memory: MemoryProvider): { module: PluginModule } => ({
  module: (context) => {
    context.provide(memoryProviderKey, {
      build: () => memory,
      dependsOn: {},
    })
    memoryModule(context)
  },
})

it('replays the Journal into a rebuilt index and keeps unseen text and its own notes out', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ravu-memory-host-'))
  const storagePath = join(dir, 'ravu.db')
  const memoryPath = join(dir, 'memory.db')
  const journal = createSqliteJournal({ path: storagePath })
  const endpoint = Bun.serve({
    fetch: async (request) => {
      const { input } = await request.json() as { input: string[] }
      return Response.json({
        data: input.map((text, index) => ({
          embedding: text.includes('lighthouse')
            ? [1, 0]
            : text.includes('unseen')
              ? [0, 1]
              : [0, 0],
          index,
        })),
      })
    },
    port: 0,
  })
  const embedding = {
    model: embeddings({ baseURL: endpoint.url, model: 'fake' }),
    name: 'fake',
  }
  const requests: Seen[] = []
  const model: LanguageModel = (options) => {
    requests.push({
      input: inputOf(options.input),
      tools: options.tools,
    })
    return assistant('ok')
  }
  const create = async (memory: MemoryProvider) => createFakeHost({
    clock: systemClock,
    decision,
    model,
    ...withProvider(memory),
    journal,
    settings: {
      character: '',
      home: dir,
      timeZone: 'UTC',
    },
  })

  try {
    const firstMemory = createSqliteMemory({ embedding, path: memoryPath, timeZone: 'UTC' })
    const first = await create(firstMemory)
    await first.ravu.commit([
      {
        data: { capability: 'test', text: 'the lighthouse keeper remembers the sea' },
        kind: 'event',
      },
    ])
    first.wake()
    await first.idle()

    const before = await firstMemory.search({ query: 'lighthouse' })
    expect(before).toHaveLength(1)
    expect(before[0].text).toContain('lighthouse')
    expect(await firstMemory.search({ query: 'chat list' })).toEqual([])
    await first.stop()

    rmSync(memoryPath, { force: true })

    const secondMemory = createSqliteMemory({ embedding, path: memoryPath, timeZone: 'UTC' })
    const second = await create(secondMemory)

    await vi.waitFor(async () => expect(hitsOf(await secondMemory.search({ query: 'lighthouse' }))).toEqual(hitsOf(before)))

    await journal.commit([
      {
        data: { capability: 'test', text: 'unseen secret' },
        kind: 'event',
      },
    ])
    await Bun.sleep(100)
    expect(JSON.stringify(requests)).not.toContain('unseen secret')
    expect(await secondMemory.search({ query: 'unseen secret' })).toEqual([])

    await second.stop()
    secondMemory.close()
  }
  finally {
    await journal.close()
    await endpoint.stop(true)
    rmSync(dir, { force: true, recursive: true })
  }
})

it('deletes what Erase names from its own store', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ravu-memory-erase-'))
  const journal = createSqliteJournal({
    path: join(dir, 'ravu.db'),
  })
  const memory = createSqliteMemory({
    path: join(dir, 'memory.db'),
    timeZone: 'UTC',
  })
  const seen: Seen[] = []
  const model = recordingModel(seen)

  try {
    const agent = await createFakeHost({
      clock: systemClock,
      decision,
      model,
      ...withProvider(memory),
      journal,
      settings: {
        character: 'A card.',
        home: dir,
        timeZone: 'UTC',
      },
    })
    const [event] = await agent.ravu.commit([
      {
        data: { capability: 'test', text: 'the lighthouse keeper remembers the sea' },
        kind: 'event',
      },
    ])
    await agent.idle()
    expect((await memory.search({ query: 'lighthouse' })).length).toBeGreaterThan(0)

    await agent.ravu.commit([
      {
        data: { target: event.id },
        kind: 'erase',
      },
    ])

    expect(await memory.search({ query: 'lighthouse' })).toEqual([])
    await agent.stop()
  }
  finally {
    memory.close()
    await journal.close()
    rmSync(dir, { force: true, recursive: true })
  }
})
