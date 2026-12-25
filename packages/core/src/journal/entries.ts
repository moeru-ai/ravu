import type { Entry, Journal } from '@ravu/journal'
import type { FinishReason, Message, StepStatus, ToolResultPartContent, Usage, UserMessageContent } from '@xsai/text'

import type { TurnEndStatus } from '../loop/types'

import { escapeText } from 'entities'

declare module '@ravu/journal' {
  interface EntryMap {
    compaction: CompactionData
    defer: DeferData
    erase: EraseData
    event: EventData
    step: StepData
    turn: TurnData
  }
}

export interface CompactionData {
  firstKeptSeq: number
  summary: string
}

export interface DeferData {
  eventName?: string
  reason: string
  until: number
}

export interface EraseData {
  target: string
}

export interface EventData {
  capability?: string
  content?: readonly ToolResultPartContent[]
  cursor?: null | string
  data?: unknown
  eventId?: string
  eventName?: string
  occurredAt?: number
  owners?: readonly string[]
  people?: readonly string[]
  scene?: string
  text: string
}

export type EventFormat = (entry: Entry<'event'>, previous: Entry<'event'> | undefined) => Message

export type PersonEvent = Entry<'event'> & { data: EventData & { people: readonly [string, ...string[]] } }

export const fromPerson = (entry: Entry): entry is PersonEvent =>
  entry.kind === 'event' && entry.data.people?.[0] !== undefined

export interface StepData {
  model?: string
  reason?: FinishReason
  status: StepStatus
  usage?: Usage
}

export type TurnData
  = | { error?: string, phase: 'end', status: 'interrupted' | TurnEndStatus }
    | { phase: 'start' }

export type WakeEntry = Entry<'turn'> & { data: Extract<TurnData, { phase: 'start' }> }

export const isWake = (entry: Entry): entry is WakeEntry =>
  entry.kind === 'turn' && entry.data.phase === 'start'

const formatGap = (at: number, previousAt: number, timeZone: string): string | undefined => {
  if (at - previousAt < 60_000)
    return undefined
  const duration = Temporal.Instant.fromEpochMilliseconds(previousAt)
    .toZonedDateTimeISO(timeZone)
    .until(Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(timeZone), { largestUnit: 'year' })
  const units: [number, string][] = [
    [duration.years, 'year'],
    [duration.months, 'month'],
    [duration.days, 'day'],
    [duration.hours, 'hour'],
    [duration.minutes, 'minute'],
  ]
  for (const [value, unit] of units) {
    if (value > 0) {
      const label = value === 1
        ? unit
        : `${unit}s`
      return `${value} ${label}`
    }
  }
  return undefined
}

export const createEventFormat = (timeZone: string): EventFormat => {
  const format = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    hour: '2-digit',
    hourCycle: 'h23',
    minute: '2-digit',
    month: 'short',
    timeZone,
    weekday: 'short',
    year: 'numeric',
  })

  return (entry, previous) => {
    const at = entry.data.occurredAt ?? entry.at
    const previousAt = previous == null
      ? undefined
      : previous.data.occurredAt ?? previous.at
    const gap = previousAt == null
      ? undefined
      : formatGap(at, previousAt, timeZone)
    const time = gap == null
      ? format.format(at)
      : `${format.format(at)}, ${gap} later`
    const text = entry.data.capability === undefined
      ? `<system time="${time}">${escapeText(entry.data.text)}</system>`
      : `<event source="${entry.data.capability}" time="${time}">${escapeText(entry.data.text)}</event>`
    if (entry.data.content === undefined)
      return { content: text, role: 'user' }
    const content: UserMessageContent[] = [
      { text, type: 'text' },
      ...entry.data.content,
    ]
    return { content, role: 'user' }
  }
}

export const erasedIds = async (journal: Pick<Journal, 'query'>, target: string): Promise<string[]> => {
  const [entry] = await journal.query({
    ids: [target],
  })
  if (entry == null)
    return []
  const caused = await journal.query({ afterSeq: entry.seq, hasCause: true })
  return [
    entry.id,
    ...caused.flatMap(candidate => candidate.causedBy?.includes(entry.id)
      ? [candidate.id]
      : []),
  ]
}
