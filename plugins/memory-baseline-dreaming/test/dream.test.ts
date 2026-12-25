import type { Clock, PluginModule } from '@ravu/core'
import type { Entry, Journal } from '@ravu/journal'
import type { LanguageModel } from '@xsai/text'

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import memoryModule from '@ravu/plugin-memory'
import memoryBaselineModule from '@ravu/plugin-memory-baseline'
import wikiModule from '@ravu/plugin-memory-baseline-wiki'

import { noDecisionModel } from '@ravu/core'
import { createFakeHost, say, scripted, stream, toolCall } from '@ravu/core/testing'
import { createSqliteJournal } from '@ravu/journal/sqlite'
import { expect, it } from 'vitest'

import dreaming from '../src'

const createClock = (start: number) => {
  let now = start
  let nextId = 1
  const timers = new Map<number, { at: number, run: () => void }>()
  const clock: Clock = {
    clearTimeout: (handle) => {
      timers.delete(handle as number)
    },
    now: () => now,
    setTimeout: (run, delay) => {
      const id = nextId++
      timers.set(id, {
        at: now + delay,
        run,
      })
      return id
    },
  }
  const nextAt = (): number => Math.min(...[
    ...timers.values(),
  ].map(timer => timer.at))
  return {
    advance: (at: number) => {
      now = at
    },
    clock,
    fire: () => {
      const due = [
        ...timers.entries(),
      ].filter(([, timer]) => timer.at <= now).sort((left, right) => left[1].at - right[1].at)
      for (const [id, timer] of due) {
        timers.delete(id)
        timer.run()
      }
    },
    nextAt,
  }
}

const waitFor = async (check: () => boolean | Promise<boolean>): Promise<void> => {
  const deadline = Date.now() + 5_000
  while (!await check()) {
    if (Date.now() > deadline)
      throw new Error('timed out waiting for the dream.')
    await Bun.sleep(5)
  }
}

const HOUR = 3_600_000

const createHost = async ({ clock, deepAfter, directory, journal, model, withWiki }: {
  clock: Clock
  deepAfter?: number
  directory: string
  journal: Journal
  model: LanguageModel
  withWiki?: boolean
}) => {
  await journal.commit([
    {
      data: { phase: 'start', until: clock.now() + 8 * HOUR },
      kind: 'sleep',
    },
  ])
  const module: PluginModule = (context) => {
    memoryModule(context)
    memoryBaselineModule(context)
    if (withWiki === true)
      wikiModule(context)
    dreaming({
      ...context,
      options: deepAfter === undefined
        ? context.options
        : { deepAfter },
    })
  }
  return createFakeHost({
    clock,
    decision: noDecisionModel,
    journal,
    model,
    module,
    settings: {
      character: '',
      home: directory,
      timeZone: 'UTC',
      workspace: directory,
    },
  })
}

const dreams = async (journal: Journal): Promise<Entry<'dream'>[]> => journal.query({
  kinds: ['dream'],
})

const message = async (journal: Journal, text: string): Promise<Entry<'message'>> => {
  const [entry] = await journal.commit([
    {
      data: {
        content: text,
        role: 'assistant',
      },
      kind: 'message',
    },
  ]) as Entry<'message'>[]
  return entry
}

const write = (path: string, content: string) => () => stream({
  content: [
    toolCall('write_file', 'write-1', JSON.stringify({ content, path })),
  ],
  role: 'assistant',
}, 'tool_calls')

const textOf = (value: unknown): string => JSON.stringify(value)

const gitLog = (directory: string): string => Bun.spawnSync([
  'git',
  'log',
  '--format=%s',
], {
  cwd: directory,
}).stdout.toString()

it('dreams in deep sleep, records what it read, and commits the change', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-dream-commit-'))
  const clock = createClock(Date.parse('2026-11-13T05:00:00Z'))
  const journal = createSqliteJournal({
    now: clock.clock.now,
    path: join(directory, 'ravu.db'),
  })
  const seen = await message(journal, 'I learned that the lens is blue.')
  const content = `2026-11-13 — The lens is blue. #${seen.seq}\n`
  const { model } = scripted(
    write('MEMORY.md', content),
    say('done'),
    say('organized'),
  )

  try {
    const host = await createHost({
      clock: clock.clock,
      directory,
      journal,
      model,
    })
    const deep = Date.parse('2026-11-13T08:00:00Z')
    expect(clock.nextAt()).toBe(deep)

    clock.advance(deep)
    clock.fire()
    await waitFor(async () => (await dreams(journal)).some(entry => entry.data.phase === 'end'))

    expect(readFileSync(join(directory, 'MEMORY.md'), 'utf8')).toBe(content)
    const ends = (await dreams(journal)).filter(entry => entry.data.phase === 'end')
    expect(ends).toHaveLength(1)
    expect(ends[0].data).toMatchObject({
      changed: ['MEMORY.md'],
      phase: 'end',
      through: seen.seq,
    })
    expect((await dreams(journal)).some(entry => entry.data.phase === 'start')).toBe(true)
    expect(gitLog(directory)).toContain('Dream 2026-11-13')

    expect(clock.nextAt()).toBe(Number.POSITIVE_INFINITY)

    clock.advance(Date.parse('2026-11-14T00:00:00Z'))
    await host.ravu.commit([
      {
        data: {
          phase: 'start',
          until: Date.parse('2026-11-14T08:00:00Z'),
        },
        kind: 'sleep',
      },
    ])
    expect(clock.nextAt()).toBe(Date.parse('2026-11-14T03:00:00Z'))

    await host.stop()
  }
  finally {
    await journal.close()
    rmSync(directory, {
      force: true,
      recursive: true,
    })
  }
})

it('uses the deepAfter option', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-dream-deep-'))
  const clock = createClock(Date.parse('2026-11-13T05:00:00Z'))
  const journal = createSqliteJournal({
    now: clock.clock.now,
    path: join(directory, 'ravu.db'),
  })
  const { model } = scripted()

  try {
    const host = await createHost({
      clock: clock.clock,
      deepAfter: HOUR,
      directory,
      journal,
      model,
    })
    expect(clock.nextAt()).toBe(Date.parse('2026-11-13T06:00:00Z'))
    await host.stop()
  }
  finally {
    await journal.close()
    rmSync(directory, {
      force: true,
      recursive: true,
    })
  }
})

it('does not dream when she wakes before deep sleep', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-dream-woken-'))
  const clock = createClock(Date.parse('2026-11-13T05:00:00Z'))
  const journal = createSqliteJournal({
    now: clock.clock.now,
    path: join(directory, 'ravu.db'),
  })
  const { model } = scripted()

  try {
    const host = await createHost({
      clock: clock.clock,
      directory,
      journal,
      model,
    })
    expect(clock.nextAt()).toBe(Date.parse('2026-11-13T08:00:00Z'))
    await host.ravu.commit([
      {
        data: { phase: 'end', reason: 'woken' },
        kind: 'sleep',
      },
    ])
    expect(clock.nextAt()).toBe(Number.POSITIVE_INFINITY)
    await host.stop()
  }
  finally {
    await journal.close()
    rmSync(directory, {
      force: true,
      recursive: true,
    })
  }
})

it('dreams once per sleep, also across a restart', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-dream-restart-'))
  const clock = createClock(Date.parse('2026-11-13T05:00:00Z'))
  const journal = createSqliteJournal({
    now: clock.clock.now,
    path: join(directory, 'ravu.db'),
  })
  await message(journal, 'The lens is blue.')
  const { model } = scripted(
    write('MEMORY.md', '2026-11-13 — The lens is blue.\n'),
    say('done'),
    say('organized'),
  )

  try {
    const host = await createHost({
      clock: clock.clock,
      directory,
      journal,
      model,
    })
    clock.advance(Date.parse('2026-11-13T08:00:00Z'))
    clock.fire()
    await waitFor(async () => (await dreams(journal)).some(entry => entry.data.phase === 'end'))
    await host.stop()

    const again = await createFakeHost({
      clock: clock.clock,
      decision: noDecisionModel,
      journal,
      model,
      module: (context) => {
        memoryModule(context)
        memoryBaselineModule(context)
        dreaming(context)
      },
      settings: {
        character: '',
        home: directory,
        timeZone: 'UTC',
        workspace: directory,
      },
    })
    expect(clock.nextAt()).toBe(Number.POSITIVE_INFINITY)
    await again.stop()
  }
  finally {
    await journal.close()
    rmSync(directory, {
      force: true,
      recursive: true,
    })
  }
})

it('refuses a write when she changed the file first, and keeps the part for the next night', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-dream-refused-'))
  const clock = createClock(Date.parse('2026-11-13T05:00:00Z'))
  const journal = createSqliteJournal({
    now: clock.clock.now,
    path: join(directory, 'ravu.db'),
  })
  await message(journal, 'The lens is blue.')
  const path = join(directory, 'MEMORY.md')
  const { model } = scripted(
    () => {
      writeFileSync(path, 'her version')
      return write('MEMORY.md', 'the dream version')()
    },
    say('done'),
  )

  try {
    const host = await createHost({
      clock: clock.clock,
      directory,
      journal,
      model,
    })
    clock.advance(Date.parse('2026-11-13T08:00:00Z'))
    clock.fire()
    await waitFor(async () => (await dreams(journal)).some(entry => entry.data.phase === 'end'))

    expect(readFileSync(path, 'utf8')).toBe('her version')
    const end = (await dreams(journal)).find(entry => entry.data.phase === 'end')
    expect(end?.data.phase).toBe('end')
    if (end?.data.phase === 'end') {
      expect(end.data.changed).toEqual([])
      expect(end.data.failure).toContain('changed since the dream read it')
      expect(end.data.through).toBe(0)
    }
    expect(gitLog(directory)).not.toContain('Dream')

    await host.stop()
  }
  finally {
    await journal.close()
    rmSync(directory, {
      force: true,
      recursive: true,
    })
  }
})

it('refuses a path outside MEMORY.md without the wiki', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-dream-scope-'))
  const clock = createClock(Date.parse('2026-11-13T05:00:00Z'))
  const journal = createSqliteJournal({
    now: clock.clock.now,
    path: join(directory, 'ravu.db'),
  })
  await message(journal, 'The lighthouse is at the point.')
  const { inputs, model } = scripted(
    write('wiki/lighthouse.md', 'the light at the point'),
    say('done'),
    say('organized'),
  )

  try {
    const host = await createHost({
      clock: clock.clock,
      directory,
      journal,
      model,
    })
    clock.advance(Date.parse('2026-11-13T08:00:00Z'))
    clock.fire()
    await waitFor(async () => (await dreams(journal)).some(entry => entry.data.phase === 'end'))

    expect(existsSync(join(directory, 'wiki', 'lighthouse.md'))).toBe(false)
    expect(inputs.some(input => textOf(input).includes('outside this dream'))).toBe(true)
    await host.stop()
  }
  finally {
    await journal.close()
    rmSync(directory, {
      force: true,
      recursive: true,
    })
  }
})

it('writes wiki pages when the wiki is present', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-dream-wiki-'))
  const clock = createClock(Date.parse('2026-11-13T05:00:00Z'))
  const journal = createSqliteJournal({
    now: clock.clock.now,
    path: join(directory, 'ravu.db'),
  })
  await message(journal, 'The lighthouse is at the point.')
  const page = '---\nname: The lighthouse\ndescription: The light at the point.\n---\n\n2026-11-13 — The light is at the point.\n'
  const { model } = scripted(
    write('wiki/lighthouse.md', page),
    write('wiki/_index.md', '## Places\n- [[lighthouse]] — the light at the point\n'),
    say('done'),
    say('organized'),
  )

  try {
    const host = await createHost({
      clock: clock.clock,
      directory,
      journal,
      model,
      withWiki: true,
    })
    clock.advance(Date.parse('2026-11-13T08:00:00Z'))
    clock.fire()
    await waitFor(async () => (await dreams(journal)).some(entry => entry.data.phase === 'end'))

    expect(readFileSync(join(directory, 'wiki', 'lighthouse.md'), 'utf8')).toBe(page)
    const end = (await dreams(journal)).find(entry => entry.data.phase === 'end')
    expect(end?.data.phase).toBe('end')
    if (end?.data.phase === 'end')
      expect(end.data.changed).toEqual(['wiki/_index.md', 'wiki/lighthouse.md'])
    await host.stop()
  }
  finally {
    await journal.close()
    rmSync(directory, {
      force: true,
      recursive: true,
    })
  }
})

it('waits for a running turn to end', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-dream-turn-'))
  const clock = createClock(Date.parse('2026-11-13T05:00:00Z'))
  const journal = createSqliteJournal({
    now: clock.clock.now,
    path: join(directory, 'ravu.db'),
  })
  await message(journal, 'I learned that the lens is blue.')
  const { model } = scripted(
    write('MEMORY.md', '2026-11-13 — The lens is blue.\n'),
    say('done'),
    say('organized'),
  )

  try {
    const host = await createHost({
      clock: clock.clock,
      directory,
      journal,
      model,
    })
    clock.advance(Date.parse('2026-11-13T08:00:00Z'))
    await host.ravu.commit([
      {
        data: { phase: 'start' },
        kind: 'turn',
      },
    ])
    clock.fire()
    await Bun.sleep(50)
    expect(await dreams(journal)).toHaveLength(0)

    await host.ravu.commit([
      {
        data: { phase: 'end', status: 'done' },
        kind: 'turn',
      },
    ])
    await waitFor(async () => (await dreams(journal)).some(entry => entry.data.phase === 'end'))
    expect(readFileSync(join(directory, 'MEMORY.md'), 'utf8')).toBe('2026-11-13 — The lens is blue.\n')
    await host.stop()
  }
  finally {
    await journal.close()
    rmSync(directory, {
      force: true,
      recursive: true,
    })
  }
})

it('keeps its first read when a later read sees her change', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-dream-snapshot-'))
  const clock = createClock(Date.parse('2026-11-13T05:00:00Z'))
  const journal = createSqliteJournal({
    now: clock.clock.now,
    path: join(directory, 'ravu.db'),
  })
  await message(journal, 'The lens is blue.')
  const path = join(directory, 'MEMORY.md')
  writeFileSync(path, 'the original')
  const { model } = scripted(
    () => {
      writeFileSync(path, 'her version')
      return stream({
        content: [
          toolCall('read_file', 'read-1', JSON.stringify({ path: 'MEMORY.md' })),
          toolCall('write_file', 'write-1', JSON.stringify({ content: 'the dream version', path: 'MEMORY.md' })),
        ],
        role: 'assistant',
      }, 'tool_calls')
    },
    say('done'),
  )

  try {
    const host = await createHost({
      clock: clock.clock,
      directory,
      journal,
      model,
    })
    clock.advance(Date.parse('2026-11-13T08:00:00Z'))
    clock.fire()
    await waitFor(async () => (await dreams(journal)).some(entry => entry.data.phase === 'end'))

    expect(readFileSync(path, 'utf8')).toBe('her version')
    const end = (await dreams(journal)).find(entry => entry.data.phase === 'end')
    expect(end?.data.phase).toBe('end')
    if (end?.data.phase === 'end')
      expect(end.data.failure).toContain('changed since the dream read it')

    await host.stop()
  }
  finally {
    await journal.close()
    rmSync(directory, {
      force: true,
      recursive: true,
    })
  }
})

it('aborts a running dream when it is removed', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-dream-stop-'))
  const clock = createClock(Date.parse('2026-11-13T05:00:00Z'))
  const journal = createSqliteJournal({
    now: clock.clock.now,
    path: join(directory, 'ravu.db'),
  })
  await message(journal, 'The lens is blue.')
  let signal: AbortSignal | undefined
  const model: LanguageModel = (options) => {
    signal = options.signal
    return new ReadableStream({
      start: () => {},
    })
  }

  try {
    const host = await createHost({
      clock: clock.clock,
      directory,
      journal,
      model,
    })
    clock.advance(Date.parse('2026-11-13T08:00:00Z'))
    clock.fire()
    await waitFor(() => signal !== undefined)

    await host.stop()

    expect(signal?.aborted).toBe(true)
    expect((await dreams(journal)).filter(entry => entry.data.phase === 'end')).toEqual([])
  }
  finally {
    await journal.close()
    rmSync(directory, {
      force: true,
      recursive: true,
    })
  }
})

it('refuses a write that cites an unknown Journal seq, and accepts a real one', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-dream-cite-'))
  const clock = createClock(Date.parse('2026-11-13T05:00:00Z'))
  const journal = createSqliteJournal({
    now: clock.clock.now,
    path: join(directory, 'ravu.db'),
  })
  const seen = await message(journal, 'The lens is green.')
  const valid = `2026-11-13 — The lens is green. #${seen.seq}\n`
  const { inputs, model } = scripted(
    write('MEMORY.md', '2026-11-13 — Invented fact. #9999\n'),
    write('MEMORY.md', valid),
    say('done'),
    say('organized'),
  )

  try {
    const host = await createHost({
      clock: clock.clock,
      directory,
      journal,
      model,
    })
    clock.advance(Date.parse('2026-11-13T08:00:00Z'))
    clock.fire()
    await waitFor(async () => (await dreams(journal)).some(entry => entry.data.phase === 'end'))

    expect(textOf(inputs[1])).toContain('unknown Journal citation #9999')
    expect(readFileSync(join(directory, 'MEMORY.md'), 'utf8')).toBe(valid)
    await host.stop()
  }
  finally {
    await journal.close()
    rmSync(directory, {
      force: true,
      recursive: true,
    })
  }
})
