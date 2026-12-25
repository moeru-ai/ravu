import type { Journal } from '@ravu/journal'
import type { DecisionModel } from '@xsai/decide'
import type { LanguageModel, Message, TextEvent, Tool } from '@xsai/text'

import type { MemoryProvider } from '../src'

import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { systemClock } from '@ravu/core'
import { createFakeHost } from '@ravu/core/testing'
import { createSqliteJournal } from '@ravu/journal/sqlite'
import { expect, it } from 'vitest'

import { withProvider } from './fixtures/provider'
import { receive } from './fixtures/receive'

interface Seen {
  input?: readonly Message[]
  instructions?: string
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

const inputOf = (input: Message[] | string | undefined): readonly Message[] => typeof input === 'string'
  ? [
      { content: input, role: 'user' },
    ]
  : input ?? []

const noMemory: MemoryProvider = {
  ingest: async () => {},
  ingestedThrough: async () => 0,
  search: async () => [],
}

const recordingModel = (seen: Seen[]): LanguageModel => (options) => {
  seen.push({
    input: inputOf(options.input),
    instructions: typeof options.input === 'string'
      ? undefined
      : options.input.find(message => message.role === 'system')?.content as string | undefined,
  })
  return assistant('done')
}

const startMemoryHost = async ({ dir, journal, model, workspace }: {
  dir: string
  journal: Journal
  model: LanguageModel
  workspace?: string
}) => (createFakeHost({
  clock: systemClock,
  decision,
  model,
  ...withProvider(noMemory),
  journal,
  settings: {
    character: 'A card.',
    home: dir,
    timeZone: 'UTC',
  },
  workspace,
}))

const startWorkspaceHost = async (dir: string, model: LanguageModel, journal: Journal) => startMemoryHost({
  dir,
  journal,
  model,
  workspace: dir,
})

const memoryBlocks = (seen: Seen): string[] => (seen.input ?? []).flatMap((message) => {
  const content = typeof message.content === 'string' && message.content.startsWith('<context source="ravu/memory">')
    ? message.content
    : ''
  return [
    ...content.matchAll(/<system note="memory">.*?<\/system>/g),
  ].map(match => match[0])
})

it('appends MEMORY.md and recall after the events', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ravu-memory-order-'))
  const journal = createSqliteJournal({
    path: join(dir, 'ravu.db'),
  })
  const seen: Seen[] = []
  const model = recordingModel(seen)
  writeFileSync(join(dir, 'MEMORY.md'), 'The notebook.')
  const memory: MemoryProvider = {
    ingest: async () => {},
    ingestedThrough: async () => 0,
    search: async () => [
      { sourceIds: [], text: 'A remembered fact.', type: 'derived' },
    ],
  }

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
      workspace: dir,
    })
    await receive({ host: agent }, { text: 'fresh event' })
    await agent.idle()

    const contents = (seen[0].input ?? []).map(message => typeof message.content === 'string'
      ? message.content
      : '')
    const event = contents.findIndex(content => content.includes('fresh event'))
    const memoryContext = contents.findIndex(content => content.includes('<system note="memory">'))
    expect(event).toBeGreaterThanOrEqual(0)
    expect(memoryContext).toBeGreaterThan(event)
    const recallContext = contents.findIndex(content => content.startsWith('<context source="ravu/recall">') && content.includes('A remembered fact.'))
    expect(recallContext).toBeGreaterThan(memoryContext)
    await agent.stop()
  }
  finally {
    await journal.close()
    rmSync(dir, { force: true, recursive: true })
  }
})

it('shows MEMORY.md when it changes, not when it does not, and again after a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ravu-memory-file-'))
  const journal = createSqliteJournal({
    path: join(dir, 'ravu.db'),
  })
  const seen: Seen[] = []
  const model = recordingModel(seen)
  try {
    writeFileSync(join(dir, 'MEMORY.md'), 'first fact')
    const first = await startWorkspaceHost(dir, model, journal)
    await receive({ host: first }, { text: 'hello' })
    await first.idle()

    expect(JSON.stringify(seen[0].input)).toContain('MEMORY.md in your workspace is always shown to you.')
    expect(memoryBlocks(seen[0])).toEqual(['<system note="memory">first fact</system>'])

    await receive({ host: first }, { text: 'again' })
    await first.idle()
    expect(memoryBlocks(seen[1])).toHaveLength(1)
    expect(seen[1].input?.slice(0, seen[0].input?.length)).toEqual(seen[0].input)
    await first.stop()

    const restarted = await startWorkspaceHost(dir, model, journal)
    await receive({ host: restarted }, { text: 'after restart' })
    await restarted.idle()
    expect(memoryBlocks(seen[2])).toHaveLength(1)
    expect(seen[2].input?.slice(0, seen[1].input?.length)).toEqual(seen[1].input)

    writeFileSync(join(dir, 'MEMORY.md'), 'second fact')
    await receive({ host: restarted }, { text: 'changed' })
    await restarted.idle()
    expect(memoryBlocks(seen[3])).toHaveLength(2)
    expect(memoryBlocks(seen[3]).at(-1)).toBe('<system note="memory">second fact</system>')
    expect(seen[3].input?.slice(0, seen[2].input?.length)).toEqual(seen[2].input)
    await restarted.stop()
  }
  finally {
    await journal.close()
    rmSync(dir, { force: true, recursive: true })
  }
})

it('keeps the last version within 4,000 characters and notes a changed size', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ravu-memory-file-'))
  const journal = createSqliteJournal({
    path: join(dir, 'ravu.db'),
  })
  const seen: Seen[] = []
  const model = recordingModel(seen)
  try {
    writeFileSync(join(dir, 'MEMORY.md'), 'small')
    const agent = await startWorkspaceHost(dir, model, journal)
    await receive({ host: agent }, { text: 'hello' })
    await agent.idle()
    expect(memoryBlocks(seen[0])).toEqual(['<system note="memory">small</system>'])

    writeFileSync(join(dir, 'MEMORY.md'), 'y'.repeat(4001))
    await receive({ host: agent }, { text: 'grow' })
    await agent.idle()
    expect(memoryBlocks(seen[1])).toHaveLength(2)
    expect(memoryBlocks(seen[1])[1]).toContain('4001 characters')
    expect(memoryBlocks(seen[1])[1]).toContain('Tidy it')
    expect(JSON.stringify(seen[1].input)).not.toContain('yyyy')

    await receive({ host: agent }, { text: 'same size' })
    await agent.idle()
    expect(memoryBlocks(seen[2])).toHaveLength(2)

    writeFileSync(join(dir, 'MEMORY.md'), 'y'.repeat(4200))
    await receive({ host: agent }, { text: 'bigger' })
    await agent.idle()
    expect(memoryBlocks(seen[3])).toHaveLength(3)
    expect(memoryBlocks(seen[3])[2]).toContain('4200 characters')
    await agent.stop()
  }
  finally {
    await journal.close()
    rmSync(dir, { force: true, recursive: true })
  }
})

it('does not read a MEMORY.md that links outside the workspace', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ravu-memory-file-'))
  const journal = createSqliteJournal({
    path: join(dir, 'ravu.db'),
  })
  const seen: Seen[] = []
  const model = recordingModel(seen)
  const outside = join(dir, 'outside.md')
  writeFileSync(outside, 'not hers')
  symlinkSync(outside, join(dir, 'MEMORY.md'))

  try {
    const agent = await startMemoryHost({
      dir,
      journal,
      model,
      workspace: dir,
    })
    await receive({ host: agent }, { text: 'hello' })
    await agent.idle()

    expect(memoryBlocks(seen[0])).toEqual([])
    expect(JSON.stringify(seen[0].input)).not.toContain('not hers')
    await agent.stop()
  }
  finally {
    await journal.close()
    rmSync(dir, { force: true, recursive: true })
  }
})

it('has no L1 and does not fail when the workspace is off', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ravu-memory-file-'))
  const journal = createSqliteJournal({
    path: join(dir, 'ravu.db'),
  })
  const seen: Seen[] = []
  const model = recordingModel(seen)
  writeFileSync(join(dir, 'MEMORY.md'), 'invisible')

  try {
    const agent = await startMemoryHost({
      dir,
      journal,
      model,
    })
    await receive({ host: agent }, { text: 'hello' })
    await agent.idle()

    expect(memoryBlocks(seen[0])).toEqual([])
    expect(seen[0].instructions).not.toContain('MEMORY.md')
    await agent.stop()
  }
  finally {
    await journal.close()
    rmSync(dir, { force: true, recursive: true })
  }
})

it('carries the latest MEMORY.md forward across a compaction', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ravu-memory-compaction-'))
  const journal = createSqliteJournal({
    path: join(dir, 'ravu.db'),
  })
  const seen: Seen[] = []
  const model = recordingModel(seen)
  writeFileSync(join(dir, 'MEMORY.md'), 'before the compaction')

  try {
    const agent = await createFakeHost({
      clock: systemClock,
      contextWindow: 30_000,
      decision,
      model,
      ...withProvider(noMemory),
      journal,
      settings: {
        character: 'A card.',
        home: dir,
        timeZone: 'UTC',
      },
      workspace: dir,
    })
    await agent.ravu.commit(Array.from({ length: 13 }, (_, index) => ({
      data: {
        content: `${index}:`.padEnd(8_000, 'x'),
        role: 'user' as const,
      },
      kind: 'message' as const,
    })))
    writeFileSync(join(dir, 'MEMORY.md'), 'after the compaction')
    await receive({ host: agent }, { text: 'go' })
    await agent.idle()

    expect(seen).toHaveLength(2)
    expect(memoryBlocks(seen[1])).toEqual(['<system note="memory">after the compaction</system>'])
    expect(seen[1].input?.findLast(message => typeof message.content === 'string' && message.content.startsWith('<context source="ravu/memory">'))?.content).toContain('after the compaction')
    expect(seen[1].input?.[1].content).toContain('<summary>')
    await agent.stop()
  }
  finally {
    await journal.close()
    rmSync(dir, { force: true, recursive: true })
  }
})
