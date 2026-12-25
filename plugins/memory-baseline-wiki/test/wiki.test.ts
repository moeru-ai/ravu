import type { PluginModule } from '@ravu/core'
import type { Entry, Journal } from '@ravu/journal'
import type { ExecutableTool, LanguageModel, Message, Tool } from '@xsai/text'

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import memoryModule from '@ravu/plugin-memory'
import memoryBaselineModule from '@ravu/plugin-memory-baseline'

import { noDecisionModel, systemClock } from '@ravu/core'
import { createFakeHost, say } from '@ravu/core/testing'
import { createSqliteJournal } from '@ravu/journal/sqlite'
import { expect, it } from 'vitest'

import wikiModule from '../src'

import { readWikiPages } from '../src/wiki'

interface Seen {
  inputs: Message[][]
  tools: readonly Tool[]
}

const module: PluginModule = (context) => {
  memoryModule(context)
  memoryBaselineModule(context)
  wikiModule(context)
}

const createHost = async ({ directory, journal, seen }: {
  directory: string
  journal: Journal
  seen: Seen
}) => {
  const model: LanguageModel = async (options) => {
    seen.inputs.push(options.input as Message[])
    seen.tools = options.tools ?? []
    return say('ok')(options)
  }
  return createFakeHost({
    clock: systemClock,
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

const textOf = (messages: Message[]): string => messages.map(message => typeof message.content === 'string'
  ? message.content
  : JSON.stringify(message.content)).join('\n')

const turn = async (host: Awaited<ReturnType<typeof createHost>>, text: string): Promise<void> => {
  await host.ravu.commit([
    {
      data: { capability: 'test', text },
      kind: 'event',
    },
  ])
  host.wake()
  await host.idle()
}

const search = (seen: Seen): ExecutableTool => seen.tools.find(({ name }) => name === 'search_memory') as ExecutableTool

it('treats only a missing directory as no pages', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-wiki-errors-'))
  try {
    expect(await readWikiPages(join(directory, 'missing'))).toEqual(new Map())

    mkdirSync(join(directory, 'wiki'))
    mkdirSync(join(directory, 'wiki', 'broken.md'))
    await expect(readWikiPages(join(directory, 'wiki'))).rejects.toThrow()
  }
  finally {
    rmSync(directory, { force: true, recursive: true })
  }
})

it('shows wiki/_index.md beside the Notebook, and says when it is over the limit', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-wiki-index-'))
  const journal = createSqliteJournal({
    path: join(directory, 'ravu.db'),
  })
  const seen: Seen = {
    inputs: [],
    tools: [],
  }
  mkdirSync(join(directory, 'wiki'))
  const indexPath = join(directory, 'wiki', '_index.md')
  writeFileSync(indexPath, '## Places\n- [[lighthouse]] — the light at the point, seen by the harbourmaster\n')

  try {
    const host = await createHost({
      directory,
      journal,
      seen,
    })
    await turn(host, 'anything')

    const first = textOf(seen.inputs.at(-1)!)
    expect(first).toContain('<system note="wiki">## Places\n- [[lighthouse]] — the light at the point, seen by the harbourmaster\n</system>')
    expect(first).toContain('Keep in MEMORY.md what you need every time')
    expect(first).toContain('link the two with [[slug]]')

    writeFileSync(indexPath, 'x'.repeat(4_001))
    await turn(host, 'anything else')

    const second = textOf(seen.inputs.at(-1)!)
    expect(second).toContain('wiki/_index.md is 4001 characters, over the 4000 limit.')
    await host.stop()
  }
  finally {
    await journal.close()
    rmSync(directory, { force: true, recursive: true })
  }
})

it('indexes a page with the entries it cites, and forgets a removed page', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-wiki-pages-'))
  const journal = createSqliteJournal({
    path: join(directory, 'ravu.db'),
  })
  mkdirSync(join(directory, 'wiki'))
  writeFileSync(join(directory, 'wiki', '_index.md'), '## Places\n- [[lighthouse]] — the light at the point\n')
  const [kept] = await journal.commit([
    {
      data: { capability: 'test', text: 'the keeper remembers the sea' },
      kind: 'event',
    },
  ]) as Entry<'event'>[]
  const pagePath = join(directory, 'wiki', 'lighthouse.md')
  writeFileSync(pagePath, `---\nname: The lighthouse\ndescription: The keeper and the light.\n---\n\n2026-11-13 — the lighthouse stood through the storm #${kept.seq}\n`)
  const seen: Seen = {
    inputs: [],
    tools: [],
  }

  try {
    const host = await createHost({
      directory,
      journal,
      seen,
    })
    await turn(host, 'what do you know')

    const found = await search(seen).execute({ query: 'lighthouse' })
    expect(found).toContain('wiki/lighthouse.md')
    expect(found).toContain(`#${kept.seq}`)
    expect(await search(seen).execute({ query: 'harbourmaster' })).toBe('This search found nothing. That does not mean it was never said. Try other words, or read around a known seq.')

    rmSync(pagePath)
    await turn(host, 'one more thing')

    expect(await search(seen).execute({ query: 'lighthouse' })).toBe('This search found nothing. That does not mean it was never said. Try other words, or read around a known seq.')
    await host.stop()
  }
  finally {
    await journal.close()
    rmSync(directory, { force: true, recursive: true })
  }
})

it('commits wiki/ when a turn changed it', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-wiki-commit-'))
  const journal = createSqliteJournal({
    path: join(directory, 'ravu.db'),
  })
  mkdirSync(join(directory, 'wiki'))
  writeFileSync(join(directory, 'wiki', '_index.md'), '## Places\n- [[lighthouse]] — the light at the point\n')
  writeFileSync(join(directory, 'wiki', 'lighthouse.md'), '---\nname: The lighthouse\ndescription: The keeper and the light.\n---\n')
  const seen: Seen = {
    inputs: [],
    tools: [],
  }

  try {
    const host = await createHost({
      directory,
      journal,
      seen,
    })
    await turn(host, 'anything')

    const [start] = await journal.query({
      kinds: ['turn'],
    })
    const log = Bun.spawnSync([
      'git',
      'log',
      '--format=%s',
      '-1',
    ], {
      cwd: directory,
    }).stdout.toString().trim()
    expect(log).toBe(`Turn ${start.seq}: wiki`)
    const files = Bun.spawnSync([
      'git',
      'show',
      '--name-only',
      '--format=',
    ], {
      cwd: directory,
    }).stdout.toString()
    expect(files).toContain('wiki/lighthouse.md')
    expect(files).toContain('wiki/_index.md')
    await host.stop()
  }
  finally {
    await journal.close()
    rmSync(directory, { force: true, recursive: true })
  }
})
