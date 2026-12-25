import type { Plugin, PluginModule } from '@ravu/core'
import type { Journal } from '@ravu/journal'
import type { SqliteMemory } from '@ravu/plugin-memory-baseline'

import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { commitPaths } from '@ravu/core'
import { memoryBaselineKey } from '@ravu/plugin-memory-baseline'
import { defineKey } from 'injeca'

import { citedSourceIds, isEnoent, readWikiPages, wikiIndexBlock } from './wiki'

export interface WikiPaths {
  directory: string
  index: string
}

export const wikiKey = defineKey<undefined | WikiPaths>('@ravu/plugin-memory-baseline-wiki')

const WIKI_INSTRUCTION = 'wiki/_index.md in your workspace is always shown to you. Keep in MEMORY.md what you need every time, write a subject with detail as its own page in wiki/, and link the two with [[slug]].'

const createWikiPlugin = ({ journal, memory, wiki }: {
  journal: Pick<Journal, 'query'>
  memory: SqliteMemory
  wiki: WikiPaths
}): Plugin => {
  let pages = new Map<string, string>()

  const sync = async (): Promise<void> => {
    const current = await readWikiPages(wiki.directory)
    for (const [slug, text] of current) {
      if (pages.get(slug) === text)
        continue
      await memory.putDocument({
        id: `wiki/${slug}.md`,
        sourceIds: await citedSourceIds(journal, text),
        text,
      })
    }
    for (const slug of pages.keys()) {
      if (!current.has(slug))
        await memory.removeDocument(`wiki/${slug}.md`)
    }
    pages = current
  }

  return {
    context: async () => {
      const index = await readFile(wiki.index, 'utf8').catch((error: unknown) => {
        if (isEnoent(error))
          return undefined
        throw error
      })
      return index === undefined
        ? WIKI_INSTRUCTION
        : `${wikiIndexBlock(index)}\n\n${WIKI_INSTRUCTION}`
    },
    name: 'ravu/memory-baseline-wiki',
    setup: async (ravu) => {
      await sync()
      return ravu.on('turn', async (entry) => {
        if (entry.data.phase !== 'end')
          return
        const start = (await journal.query({
          beforeSeq: entry.seq,
          kinds: ['turn'],
          limit: 1,
          order: 'desc',
        })).at(0)
        if (start === undefined)
          return
        commitPaths(dirname(wiki.directory), ['wiki'], `Turn ${start.seq}: wiki`)
        await sync()
      })
    },
  }
}

const wiki: PluginModule = ({ keys, provide }) => {
  provide(wikiKey, {
    build: ({ dependsOn }) => dependsOn.settings.workspace === undefined
      ? undefined
      : {
          directory: join(dependsOn.settings.workspace, 'wiki'),
          index: join(dependsOn.settings.workspace, 'wiki', '_index.md'),
        },
    dependsOn: { settings: keys.settings },
  })
  provide('@ravu/plugin-memory-baseline-wiki/plugin', {
    build: ({ dependsOn }) => dependsOn.wiki === undefined
      ? undefined
      : createWikiPlugin({
          journal: dependsOn.journal,
          memory: dependsOn.baseline,
          wiki: dependsOn.wiki,
        }),
    dependsOn: {
      baseline: memoryBaselineKey,
      journal: keys.journal,
      wiki: wikiKey,
    },
  })
}

export default wiki
