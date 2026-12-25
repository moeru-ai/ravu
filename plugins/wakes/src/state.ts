import type { Entry } from '@ravu/journal'

import { firingsOf, parseRepeat, wakeTimeFormat } from './time'

declare module '@ravu/journal' {
  interface EntryMap {
    wake: WakeData
  }
}

export type DueRun
  = | { fire: false, missedRuns: number, nextAt: number }
    | { fire: true, missedRuns: number, nextAt?: number, occurrence: number }

export type MissedRule = 'once' | 'skip'

export interface PendingWake {
  check?: string
  id: string
  lastFiredAt?: number
  lastOutput?: string
  missedRuns?: number
  nextAt: number
  note: string
  repeat?: string
  timeZone: string
}

export type WakeData
  = | { check?: string, id: string, lastOutput?: string, missedRuns?: number, nextAt: number, note: string, phase: 'set', repeat?: string, timeZone: string }
    | { id: string, occurrence: number, phase: 'fired', source: 'missed' | 'on-time' }
    | { id: string, phase: 'cancelled' }

export type WakeSetData = Extract<WakeData, { phase: 'set' }>

export type WakeState
  = | (PendingWake & { phase: 'pending' })
    | { id: string, lastFiredAt: number, phase: 'fired' }
    | { id: string, phase: 'cancelled' }

export const foldWakes = (entries: readonly Entry<'wake'>[]): WakeState[] => {
  const states = new Map<string, WakeState>()
  for (const { data } of entries) {
    const current = states.get(data.id)
    const lastFiredAt = current === undefined || current.phase === 'cancelled'
      ? undefined
      : current.lastFiredAt
    if (data.phase === 'set') {
      states.set(data.id, {
        ...(data.check !== undefined && { check: data.check }),
        id: data.id,
        ...(lastFiredAt !== undefined && { lastFiredAt }),
        ...(data.lastOutput !== undefined && { lastOutput: data.lastOutput }),
        ...(data.missedRuns !== undefined && { missedRuns: data.missedRuns }),
        nextAt: data.nextAt,
        note: data.note,
        phase: 'pending',
        ...(data.repeat !== undefined && { repeat: data.repeat }),
        timeZone: data.timeZone,
      })
      continue
    }
    states.set(data.id, data.phase === 'fired'
      ? { id: data.id, lastFiredAt: data.occurrence, phase: 'fired' }
      : { id: data.id, phase: 'cancelled' })
  }
  return [
    ...states.values(),
  ]
}

export const status = (entries: readonly Entry[]): string => {
  const pending = foldWakes(entries.filter((entry): entry is Entry<'wake'> => entry.kind === 'wake'))
    .filter((state): state is Extract<WakeState, { phase: 'pending' }> => state.phase === 'pending')
  const crons = pending.filter(wake => wake.repeat !== undefined)
  const upcoming = pending
    .toSorted((left, right) => left.nextAt - right.nextAt)
    .slice(0, 3)
    .map(wake => `${wake.id} at ${wakeTimeFormat(wake.timeZone).format(wake.nextAt)}`)
  const cronNoun = crons.length === 1
    ? 'Cron'
    : 'Crons'
  return [
    upcoming.length === 0
      ? 'No next Wakes'
      : `Next Wakes: ${upcoming.join(', ')}`,
    ...(crons.length === 0
      ? []
      : [`${crons.length} ${cronNoun}`]),
  ].join(' · ')
}

export const dueRun = (wake: PendingWake, now: number, timeZone: string, missed: MissedRule): DueRun | undefined => {
  if (wake.nextAt > now)
    return undefined
  if (wake.repeat === undefined)
    return { fire: true, missedRuns: 0, occurrence: wake.nextAt }
  const repeat = parseRepeat(wake.repeat)
  const next = firingsOf(repeat, timeZone)
  let occurrence = wake.nextAt
  let due = 1
  let nextAt = next(occurrence)
  while (nextAt <= now) {
    due += 1
    occurrence = nextAt
    nextAt = next(occurrence)
  }
  return missed === 'skip'
    ? { fire: false, missedRuns: due, nextAt }
    : {
        fire: true,
        missedRuns: due - 1,
        nextAt,
        occurrence,
      }
}
