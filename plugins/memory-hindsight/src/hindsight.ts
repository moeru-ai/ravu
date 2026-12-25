import type { Entry, Journal } from '@ravu/journal'
import type { Hit, MemoryProvider, SearchRequest } from '@ravu/plugin-memory'

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { formatMoment } from '@ravu/core'
import { interleaveHits, spokenText } from '@ravu/plugin-memory'
import { HindsightClient } from '@vectorize-io/hindsight-client'
import { z } from 'zod'

export interface HindsightMemoryOptions {
  apiKey?: string
  bank: string
  baseUrl: string
  dataDir: string
  journal: Pick<Journal, 'query'>
  timeZone: string
}

const MARKER_FILE = 'ingested.json'
const RECALL_MAX_TOKENS = 4_096
const RETAIN_CONTEXT = 'A conversation between her and the people she talks to. Lines that start with "you:" are hers.'

const markerSchema = z.object({
  through: z.number().int().nonnegative(),
})

export const createHindsightMemory = ({ apiKey, bank, baseUrl, dataDir, journal, timeZone }: HindsightMemoryOptions): MemoryProvider => {
  const client = new HindsightClient({ apiKey, baseUrl })
  const markerPath = join(dataDir, MARKER_FILE)
  const formatTime = formatMoment(timeZone)

  const ingestedThrough = async (): Promise<number> => {
    if (!existsSync(markerPath))
      return 0
    try {
      return markerSchema.parse(JSON.parse(readFileSync(markerPath, 'utf8'))).through
    }
    catch (error) {
      throw new Error(`the Hindsight ingest marker at ${markerPath} could not be read: ${String(error)}`)
    }
  }

  const ingest = async (entries: Entry[]): Promise<void> => {
    const through = await ingestedThrough()
    const fresh = entries.filter(entry => entry.seq > through)
    if (fresh.length === 0)
      return
    const items = fresh.flatMap((entry) => {
      if (entry.kind !== 'message')
        return []
      const text = spokenText(entry, formatTime)
      return text === ''
        ? []
        : [
            {
              content: text,
              context: RETAIN_CONTEXT,
              document_id: entry.id,
              timestamp: new Date(entry.at).toISOString(),
            },
          ]
    })
    if (items.length > 0)
      await client.retainBatch(bank, items, { async: true })
    const next = Math.max(through, ...fresh.map(entry => entry.seq))
    mkdirSync(dirname(markerPath), { recursive: true })
    writeFileSync(markerPath, `${JSON.stringify({ through: next })}\n`)
  }

  const search = async ({ limit, query }: SearchRequest): Promise<Hit[]> => {
    const { chunks, results, source_facts } = await client.recall(bank, query, {
      budget: 'mid',
      includeChunks: true,
      includeSourceFacts: true,
      maxChunkTokens: RECALL_MAX_TOKENS,
      maxTokens: RECALL_MAX_TOKENS,
      queryTimestamp: new Date().toISOString(),
      types: ['observation'],
    })
    const facts = results.map(({ source_fact_ids }) => (source_fact_ids ?? []).flatMap(id => source_facts?.[id] ?? []))
    const derived = results.flatMap(({ text }, index): Hit[] => {
      const sourceIds = [
        ...new Set(facts[index].flatMap(fact => fact.document_id ?? [])),
      ]
      return sourceIds.length === 0
        ? []
        : [
            { sourceIds, text, type: 'derived' },
          ]
    })
    const raw = [
      ...new Map(facts.flat().flatMap(({ chunk_id, document_id }) => {
        const chunk = chunk_id == null
          ? undefined
          : chunks?.[chunk_id]
        return chunk == null || document_id == null
          ? []
          : [
              [
                chunk.id,
{
  sourceIds: [document_id],
  text: chunk.text,
  type: 'raw',
} satisfies Hit,
              ] as const,
            ]
      })).values(),
    ]
    return interleaveHits(derived, raw, limit)
  }

  const erase = async (ids: readonly string[]): Promise<void> => {
    for (const entry of await journal.query({
      ids,
      kinds: ['message'],
    })) {
      if (spokenText(entry, formatTime) !== '')
        await client.deleteDocument(bank, entry.id)
    }
  }

  return {
    erase,
    ingest,
    ingestedThrough,
    search,
  }
}
