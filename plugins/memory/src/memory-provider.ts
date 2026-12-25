import type { Clock } from '@ravu/core'
import type { Entry, Journal } from '@ravu/journal'
import type { Message, Tool } from '@xsai/text'

import pTimeout from 'p-timeout'

import { errorMessageFrom } from '@moeru/std/error'
import { formatMoment, systemNoteLine } from '@ravu/core'
import { tool } from '@xsai/text'
import { escapeText } from 'entities'
import { z } from 'zod'

export interface Hit {
  sourceIds: string[]
  text: string
  type: 'derived' | 'raw'
}

export const interleaveHits = (derived: readonly Hit[], raw: readonly Hit[], limit?: number): Hit[] => {
  const hits = Array.from({
    length: Math.max(derived.length, raw.length),
  }, (_, index) => [
    ...derived.slice(index, index + 1),
    ...raw.slice(index, index + 1),
  ]).flat()
  return limit === undefined
    ? hits
    : hits.slice(0, limit)
}

export interface MemoryProvider {
  close?: () => Promise<void> | void
  /** Deletes everything kept for these entries, for Erase. */
  erase?: (ids: readonly string[]) => Promise<void>
  ingest: (entries: Entry[]) => Promise<void>
  ingestedThrough: () => Promise<number>
  search: (request: SearchRequest) => Promise<Hit[]>
  tools?: () => Tool[]
}

export interface SearchMemoryOptions {
  journal: Pick<Journal, 'query'>
  memory: Pick<MemoryProvider, 'search'>
  timeZone: string
}

export interface SearchRequest {
  limit?: number
  query: string
}

const RECALL_BUDGET_MS = 10_000
const RECALL_LIMIT = 5
const RECALL_MAX_CHARS = 4_000

export const messageText = (content: Message['content']): string => {
  if (typeof content === 'string')
    return content
  return content.flatMap((part) => {
    switch (part.type) {
      case 'audio':
      case 'file':
      case 'image':
      case 'provider':
        return []
      case 'reasoning':
        return [
          part.content.map(item => item.text).join('\n'),
        ]
      case 'refusal':
        return [part.refusal]
      case 'text':
        return [part.text]
      case 'tool-call':
        return [`${part.name} ${part.arguments}`]
      case 'tool-result':
        return [
          typeof part.output === 'string'
            ? part.output
            : part.output.map(item => item.type === 'text'
                ? item.text
                : '').join('\n'),
        ]
      default:
        return []
    }
  }).filter(text => text !== '').join('\n')
}

/** The text of a message as a Memory provider keeps it: what was said and her tool calls, with her lines dated, and no tool results, reasoning or attachment names. */
export const spokenText = ({ at, data }: Entry<'message'>, formatTime: Intl.DateTimeFormat): string => {
  const text = (typeof data.content === 'string'
    ? [data.content]
    : data.content.flatMap((part) => {
        switch (part.type) {
          case 'audio':
          case 'file':
          case 'image':
          case 'provider':
          case 'reasoning':
          case 'tool-result':
            return []
          case 'refusal':
            return [part.refusal]
          case 'text':
            return part.text.startsWith('attachment:')
              ? []
              : [part.text]
          case 'tool-call':
            return [`${part.name} ${part.arguments}`]
          default:
            return []
        }
      })).filter(line => line !== '').join('\n')
  return data.role === 'assistant' && text !== ''
    ? `[${formatTime.format(at)}] you: ${text}`
    : text
}

export const clockTimers = (clock: Clock) => ({
  clearTimeout: (handle?: unknown) => clock.clearTimeout(handle),
  setTimeout: (callback: () => void, delayMs?: number) => clock.setTimeout(callback, delayMs ?? 0),
} as {
  clearTimeout: typeof clearTimeout
  setTimeout: typeof setTimeout
})

const aroundText = async ({ after, around, before, formatTime, journal }: {
  after: number
  around: number
  before: number
  formatTime: Intl.DateTimeFormat
  journal: Pick<Journal, 'query'>
}): Promise<string> => {
  const messages = await journal.query({
    afterSeq: Math.max(around - before - 1, 0),
    beforeSeq: around + after + 1,
    kinds: ['message'],
  })
  if (messages.length === 0)
    return `No messages around #${around}.`
  return messages.map(entry => `#${entry.seq} ${formatTime.format(entry.at)}\n${messageText(entry.data.content)}`).join('\n\n')
}

const queryText = async ({ formatTime, journal, limit, memory, query }: {
  formatTime: Intl.DateTimeFormat
  journal: Pick<Journal, 'query'>
  limit: number
  memory: Pick<MemoryProvider, 'search'>
  query: string
}): Promise<string> => {
  const hits = await memory.search({ limit, query })
  if (hits.length === 0)
    return 'This search found nothing. That does not mean it was never said. Try other words, or read around a known seq.'
  const sources = await journal.query({
    ids: [
      ...new Set(hits.flatMap(hit => hit.sourceIds)),
    ],
  })
  const byId = new Map(sources.map(entry => [entry.id, entry]))
  return hits.map((hit) => {
    const source = hit.sourceIds.map(id => byId.get(id)).find(entry => entry != null)
    const position = source == null
      ? hit.sourceIds.join(', ')
      : `#${source.seq} ${formatTime.format(source.at)}`
    return `${position}\n${hit.text}`
  }).join('\n\n')
}

const searchMemoryInputSchema = z.strictObject({
  after: z.number().min(0).optional(),
  around: z.number().min(1).optional(),
  before: z.number().min(0).optional(),
  limit: z.number().min(1).max(50).optional(),
  query: z.string().optional(),
})

export const searchMemoryTool = ({ journal, memory, timeZone }: SearchMemoryOptions): Tool => {
  const formatTime = formatMoment(timeZone)

  return tool({
    description: 'Search what you have seen and judge whether the results answer the question. If not, search again with different words, a name, or a time, or read the messages around the seq of a hit.',
    execute: async ({ after = 3, around, before = 3, limit = 10, query }) => {
      if (query !== undefined && around === undefined) {
        return queryText({
          formatTime,
          journal,
          limit,
          memory,
          query,
        })
      }
      if (around !== undefined && query === undefined) {
        return aroundText({
          after,
          around,
          before,
          formatTime,
          journal,
        })
      }
      throw new Error('search_memory takes either query or around.')
    },
    inputSchema: searchMemoryInputSchema,
    name: 'search_memory',
  })
}

export type Recall = (request: RecallRequest) => Promise<string | undefined>

interface RecallRequest {
  input: readonly Message[]
  query: string
}

export const createRecall = ({ clock, journal, memory }: { clock: Clock, journal: Pick<Journal, 'query'>, memory: MemoryProvider }): Recall => {
  let late: Hit[] = []

  const searchWithinBudget = async (query: string): Promise<Hit[]> => {
    if (query.trim() === '')
      return []
    const pending = Promise.resolve()
      .then(async () => memory.search({ limit: RECALL_LIMIT, query }))
      .catch((error: unknown) => {
        console.warn('[ravu/memory] recall failed:', errorMessageFrom(error))
        return [] as Hit[]
      })
    const hits = await pTimeout(pending, {
      customTimers: clockTimers(clock),
      fallback: () => undefined,
      milliseconds: RECALL_BUDGET_MS,
    })
    if (hits !== undefined)
      return hits
    console.warn('[ravu/memory] recall timed out.')
    void pending.then((arrived) => {
      late = arrived
    })
    return []
  }

  return async ({ input, query }: RecallRequest): Promise<string | undefined> => {
    const arrivedLate = late
    late = []
    const hits = [
      ...new Map([
        ...arrivedLate,
        ...await searchWithinBudget(query),
      ].map(hit => [hit.text, hit])).values(),
    ]
    const context = input.map(message => messageText(message.content)).join('\n')
    const sources = await journal.query({
      ids: [
        ...new Set(hits.flatMap(hit => hit.sourceIds)),
      ],
    })
    const byId = new Map(sources.map(entry => [entry.id, entry]))
    const fresh = hits.filter((hit) => {
      const text = hit.text.trim()
      if (text === '')
        return false
      const entries = hit.sourceIds.flatMap((id) => {
        const entry = byId.get(id)
        return entry == null
          ? []
          : [entry]
      })
      if (hit.type === 'raw' && entries.length > 0 && entries.every(entry => entry.kind === 'message' && context.includes(messageText(entry.data.content))))
        return false
      return !context.includes(text)
    })
    const kept: string[] = []
    let remaining = RECALL_MAX_CHARS
    for (const { text } of fresh.slice(0, RECALL_LIMIT)) {
      if (text.length > remaining)
        continue
      kept.push(text)
      remaining -= text.length
    }
    if (kept.length === 0)
      return undefined
    return systemNoteLine('recall', escapeText(kept.join('\n\n')))
  }
}
