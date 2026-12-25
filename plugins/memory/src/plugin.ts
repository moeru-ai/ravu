import type { Clock, Plugin, PluginModule } from '@ravu/core'
import type { Journal } from '@ravu/journal'
import type { Tool } from '@xsai/text'

import type { MemoryProvider } from './memory-provider'

import pTimeout from 'p-timeout'

import { errorMessageFrom } from '@moeru/std/error'
import { erasedIds, isNote } from '@ravu/core'
import { defineKey, optional } from 'injeca'

import { readMemory } from './memory'
import { memoryFileBlock } from './memory-file'
import { clockTimers, createRecall, messageText, searchMemoryTool } from './memory-provider'

export interface MemoryPluginOptions {
  clock: Clock
  journal: Pick<Journal, 'query'>
  memory: MemoryProvider | undefined
  timeZone: string
  workspace?: string
}

export interface MemoryPlugins {
  memory: Plugin
  recall: Plugin | undefined
}

export const memoryProviderKey = defineKey<MemoryProvider>('@ravu/plugin-memory/provider')
const memoryPluginsKey = defineKey<MemoryPlugins>('@ravu/plugin-memory/memory-plugins')

const DRAIN_MS = 5_000
const MEMORY_INSTRUCTION = 'MEMORY.md in your workspace is always shown to you. It holds what you have worked out and could not read again later.'

export const createMemoryPlugins = ({ clock, journal, memory, timeZone, workspace }: MemoryPluginOptions): MemoryPlugins => {
  const recall = memory == null
    ? undefined
    : createRecall({ clock, journal, memory })
  const search = memory == null
    ? undefined
    : searchMemoryTool({ journal, memory, timeZone })
  let cursor: number | undefined
  let delivered = 0
  let queued = false
  let stopped = false
  let tail = Promise.resolve()

  const catchUp = async (): Promise<void> => {
    if (memory == null || stopped)
      return
    try {
      cursor ??= await memory.ingestedThrough()
      const entries = await journal.query({
        afterSeq: cursor,
        kinds: ['message'],
      })
      if (entries.length === 0)
        return
      const fresh = entries.filter((entry) => {
        const text = messageText(entry.data.content)
        return !isNote(text) && !text.startsWith('<event source="ravu/')
      })
      if (fresh.length > 0 && !stopped)
        await memory.ingest(fresh)
      cursor = entries.at(-1)!.seq
    }
    catch (error) {
      console.warn('[ravu/memory] failed to ingest:', errorMessageFrom(error))
    }
  }

  const scheduleCatchUp = (): void => {
    if (queued || stopped)
      return
    queued = true
    tail = tail.then(async () => {
      queued = false
      await catchUp()
    })
  }

  const ownTools = (): Tool[] => {
    const names = new Set(search == null
      ? []
      : [search.name])
    return [
      ...(search == null
        ? []
        : [search]),
      ...(memory?.tools?.() ?? []).filter(({ name }) => {
        if (names.has(name)) {
          console.warn(`[ravu/memory] the provider's tool '${name}' shadows another tool and is ignored.`)
          return false
        }
        names.add(name)
        return true
      }),
    ]
  }

  const memoryPlugin: Plugin = {
    context: async () => {
      const notebook = await readMemory(workspace)
      const parts = [
        ...(notebook === undefined
          ? []
          : [
              memoryFileBlock(notebook),
            ]),
        ...(workspace === undefined
          ? []
          : [MEMORY_INSTRUCTION]),
      ]
      return parts.length === 0
        ? undefined
        : parts.join('\n\n')
    },
    name: 'ravu/memory',
    setup: async (ravu) => {
      const [lastDelivery] = await journal.query({
        hasCause: true,
        kinds: ['message'],
        limit: 1,
        order: 'desc',
      })
      const deliveredEvents = lastDelivery?.causedBy == null
        ? []
        : await journal.query({
            ids: lastDelivery.causedBy,
            kinds: ['event'],
          })
      delivered = Math.max(0, ...deliveredEvents.map(entry => entry.seq))
      if (memory != null) {
        ravu.on('erase', async (entry) => {
          await memory.erase?.(await erasedIds(journal, entry.data.target))
        })
        ravu.on('turn', (entry) => {
          if (entry.data.phase !== 'end')
            return
          scheduleCatchUp()
        })
        scheduleCatchUp()
      }
      return async () => {
        stopped = true
        await pTimeout(tail, {
          customTimers: clockTimers(clock),
          fallback: () => console.warn('[ravu/memory] the last ingest did not finish before shutdown.'),
          milliseconds: DRAIN_MS,
        })
        await memory?.close?.()
      }
    },
    tools: ownTools,
  }

  let recalled: string | undefined
  const recallPlugin: Plugin | undefined = recall == null
    ? undefined
    : {
        context: async (messages) => {
          const waiting = await journal.query({
            afterSeq: delivered,
            kinds: ['event'],
          })
          delivered = waiting.at(-1)?.seq ?? delivered
          recalled = await recall({
            input: messages,
            query: waiting
              .filter(entry => !entry.data.capability?.startsWith('ravu/'))
              .map(entry => entry.data.text)
              .join('\n'),
          }) ?? recalled
          return recalled
        },
        name: 'ravu/recall',
        setup: (ravu) => {
          ravu.on('turn', (entry) => {
            if (entry.data.phase !== 'start')
              return
            recalled = undefined
          })
        },
      }

  return { memory: memoryPlugin, recall: recallPlugin }
}

const memory: PluginModule = ({ keys, provide }) => {
  provide(memoryPluginsKey, {
    build: ({ dependsOn }) => createMemoryPlugins({
      clock: dependsOn.clock,
      journal: dependsOn.journal,
      memory: dependsOn.provider?.value,
      timeZone: dependsOn.settings.timeZone,
      workspace: dependsOn.settings.workspace,
    }),
    dependsOn: {
      clock: keys.clock,
      journal: keys.journal,
      provider: optional(memoryProviderKey),
      settings: keys.settings,
    },
  })
  provide('@ravu/plugin-memory', {
    build: ({ dependsOn }) => dependsOn.plugins.memory,
    dependsOn: { plugins: memoryPluginsKey },
  })
  provide('@ravu/plugin-memory/recall', {
    build: ({ dependsOn }) => dependsOn.plugins.recall,
    dependsOn: { plugins: memoryPluginsKey },
  })
}

export default memory
