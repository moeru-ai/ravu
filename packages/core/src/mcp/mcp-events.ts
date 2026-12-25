import type { Journal, NewEntry } from '@ravu/journal'
import type { EventOccurrence, EventsSink } from '@ravu/mcp-events'
import type { ToolResultPartContent } from '@xsai/text'

import type { EventData } from '../journal/entries'

import { z } from 'zod'

export interface McpSinkContext {
  capability: string
  commit: (entries: NewEntry[]) => Promise<unknown>
  content: (data: unknown) => Promise<{ content?: readonly ToolResultPartContent[], data: unknown }>
  journal: Pick<Journal, 'query'>
}

const textSchema = z.object({
  text: z.string(),
})

const fallbackText = (data: unknown): string => {
  const parsed = textSchema.safeParse(data)
  return parsed.success
    ? parsed.data.text
    : JSON.stringify(data ?? null)
}

const occurrenceToEvent = (capability: string, deliveryCursor: null | string, occurrence: EventOccurrence): EventData => {
  const occurredAt = Date.parse(occurrence.timestamp)
  const meta = occurrence._meta ?? {}
  const scene = typeof meta['ravu/scene'] === 'string'
    ? meta['ravu/scene']
    : undefined
  const people = Array.isArray(meta['ravu/people'])
    ? meta['ravu/people']
        .filter((person): person is string => typeof person === 'string')
    : undefined
  const personIds = new Set(people ?? [])
  const owners = Array.isArray(meta['ravu/owners'])
    ? meta['ravu/owners']
        .filter((owner): owner is string => typeof owner === 'string' && personIds.has(owner))
        .map(owner => `${capability}:${owner}`)
    : undefined
  return {
    capability,
    cursor: occurrence.cursor ?? deliveryCursor,
    data: occurrence.data,
    eventId: occurrence.eventId,
    eventName: occurrence.name,
    occurredAt: Number.isNaN(occurredAt)
      ? undefined
      : occurredAt,
    ...(people !== undefined && people.length > 0 && {
      people: people.map(person => `${capability}:${person}`),
    }),
    ...(owners !== undefined && owners.length > 0 && { owners }),
    ...(scene !== undefined && { scene }),
    text: fallbackText(occurrence.data),
  }
}

const CURSOR_SCAN_LIMIT = 200

export const createMcpSink = (ctx: McpSinkContext): EventsSink => ({
  deliver: async (delivery) => {
    if (delivery.type === 'active')
      return
    const { subscription } = delivery
    const scope = `${ctx.capability}:${subscription.name}`
    const entries: NewEntry<'event'>[] = []
    if (delivery.type === 'events') {
      for (const occurrence of delivery.events) {
        const { content, data } = await ctx.content(occurrence.data)
        entries.push({
          data: {
            ...occurrenceToEvent(ctx.capability, delivery.cursor, occurrence),
            data,
            ...(content !== undefined && content.length > 0 && { content }),
          },
          key: `${ctx.capability}:${occurrence.eventId}`,
          kind: 'event',
        })
      }
    }
    else {
      entries.push({
        data: {
          capability: ctx.capability,
          cursor: delivery.type === 'gap'
            ? delivery.cursor
            : undefined,
          eventName: subscription.name,
          text: delivery.type === 'gap'
            ? `${ctx.capability}: '${subscription.name}' may have skipped events.`
            : `${ctx.capability}: '${subscription.name}' ended (${delivery.reason}).`,
        },
        key: delivery.type === 'gap'
          ? `${scope}:gap:${delivery.cursor ?? ''}`
          : undefined,
        kind: 'event',
      })
    }
    if (entries.length === 0)
      return
    await ctx.commit(entries)
  },
  resume: async (subscription) => {
    let beforeSeq: number | undefined
    while (true) {
      const entries = await ctx.journal.query({
        beforeSeq,
        kinds: ['event'],
        limit: CURSOR_SCAN_LIMIT,
        order: 'desc',
      })
      for (const entry of entries) {
        if (entry.kind === 'event'
          && entry.data.capability === ctx.capability
          && entry.data.eventName === subscription.name
          && entry.data.cursor !== undefined) {
          return { cursor: entry.data.cursor }
        }
      }
      if (entries.length < CURSOR_SCAN_LIMIT)
        return undefined
      beforeSeq = entries.at(-1)?.seq
    }
  },
})
