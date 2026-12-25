import type { Entry } from '@ravu/journal'

import type { WakeData } from '../src/state'

import { describe, expect, it } from 'vitest'

import { dueRun, foldWakes, status } from '../src/state'

const at = Date.UTC(2026, 2, 7, 14)
const DAY = 86_400_000

const entry = (data: WakeData, seq: number): Entry<'wake'> => ({
  at,
  data,
  id: `entry-${seq}`,
  kind: 'wake',
  seq,
  v: 1,
})

const daily = (extra: Partial<WakeData> = {}): WakeData => ({
  id: 'w-1',
  nextAt: at,
  note: 'check the inbox',
  phase: 'set',
  repeat: 'daily 09:00',
  timeZone: 'America/New_York',
  ...extra,
} as WakeData)

describe('foldWakes', () => {
  it('carries a Cron forward from its set entry through a firing to its next time', () => {
    const states = foldWakes([
      entry(daily({ check: 'git status --short' }), 1),
      entry({
        id: 'w-1',
        occurrence: at,
        phase: 'fired',
        source: 'on-time',
      }, 2),
      entry(daily({
        check: 'git status --short',
        lastOutput: 'clean',
        nextAt: at + DAY,
      }), 3),
    ])

    expect(states).toEqual([
      {
        check: 'git status --short',
        id: 'w-1',
        lastFiredAt: at,
        lastOutput: 'clean',
        nextAt: at + DAY,
        note: 'check the inbox',
        phase: 'pending',
        repeat: 'daily 09:00',
        timeZone: 'America/New_York',
      },
    ])
  })

  it('ends a one-shot Wake at its firing and a cancelled one as cancelled', () => {
    const states = foldWakes([
      entry({
        id: 'w-1',
        nextAt: at,
        note: 'drink water',
        phase: 'set',
        timeZone: 'UTC',
      }, 1),
      entry({
        id: 'w-1',
        occurrence: at,
        phase: 'fired',
        source: 'missed',
      }, 2),
      entry({
        id: 'w-2',
        nextAt: at,
        note: 'stretch',
        phase: 'set',
        timeZone: 'UTC',
      }, 3),
      entry({ id: 'w-2', phase: 'cancelled' }, 4),
    ])

    expect(states).toEqual([
      { id: 'w-1', lastFiredAt: at, phase: 'fired' },
      { id: 'w-2', phase: 'cancelled' },
    ])
  })
})

describe('dueRun', () => {
  it('leaves a Wake that is not due alone', () => {
    const [wake] = foldWakes([
      entry(daily(), 1),
    ])

    expect(wake.phase === 'pending' && dueRun(wake, at - 1, 'America/New_York', 'once')).toBeUndefined()
  })

  it('fires a one-shot Wake once, at its own time', () => {
    const [wake] = foldWakes([
      entry({
        id: 'w-1',
        nextAt: at,
        note: 'drink water',
        phase: 'set',
        timeZone: 'UTC',
      }, 1),
    ])

    expect(wake.phase === 'pending' && dueRun(wake, at + 60_000, 'UTC', 'once')).toEqual({
      fire: true,
      missedRuns: 0,
      occurrence: at,
    })
  })

  it('keeps the local time across a daylight saving change', () => {
    const [wake] = foldWakes([
      entry(daily(), 1),
    ])
    const run = wake.phase === 'pending' && dueRun(wake, Date.UTC(2026, 2, 7, 15), 'America/New_York', 'once')

    expect(run).toEqual({
      fire: true,
      missedRuns: 0,
      nextAt: Date.UTC(2026, 2, 8, 13),
      occurrence: at,
    })
  })

  it('fires once for the latest run missed under once, and counts the rest', () => {
    const [wake] = foldWakes([
      entry(daily(), 1),
    ])

    expect(wake.phase === 'pending' && dueRun(wake, Date.UTC(2026, 2, 10, 14), 'America/New_York', 'once')).toEqual({
      fire: true,
      missedRuns: 3,
      nextAt: Date.UTC(2026, 2, 11, 13),
      occurrence: Date.UTC(2026, 2, 10, 13),
    })
  })

  it('waits for the next run under skip, and counts every missed run', () => {
    const [wake] = foldWakes([
      entry(daily(), 1),
    ])

    expect(wake.phase === 'pending' && dueRun(wake, Date.UTC(2026, 2, 10, 14), 'America/New_York', 'skip')).toEqual({
      fire: false,
      missedRuns: 4,
      nextAt: Date.UTC(2026, 2, 11, 13),
    })
  })

  it('counts an interval from the time it last came due', () => {
    const [once] = foldWakes([
      entry(daily({
        nextAt: Date.UTC(2026, 2, 7, 14),
        repeat: 'every 2h',
        timeZone: 'UTC',
      }), 1),
    ])
    const [skip] = foldWakes([
      entry(daily({
        nextAt: Date.UTC(2026, 2, 7, 14),
        repeat: 'every 2h',
        timeZone: 'UTC',
      }), 1),
    ])
    const now = Date.UTC(2026, 2, 7, 19)

    expect(once.phase === 'pending' && dueRun(once, now, 'UTC', 'once')).toEqual({
      fire: true,
      missedRuns: 2,
      nextAt: Date.UTC(2026, 2, 7, 20),
      occurrence: Date.UTC(2026, 2, 7, 18),
    })
    expect(skip.phase === 'pending' && dueRun(skip, now, 'UTC', 'skip')).toEqual({
      fire: false,
      missedRuns: 3,
      nextAt: Date.UTC(2026, 2, 7, 20),
    })
  })
})

describe('status', () => {
  it('keeps the owner status line with the next Wakes and Cron count', () => {
    const states = [
      entry(daily({ id: 'w-2', nextAt: at + DAY, note: 'later' }), 1),
      entry(daily({ id: 'w-1', nextAt: at, note: 'sooner' }), 2),
      entry(daily({
        id: 'w-3',
        nextAt: at,
        note: 'later still',
      }), 3),
    ]

    const format = new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      hour: '2-digit',
      hourCycle: 'h23',
      minute: '2-digit',
      month: 'short',
      timeZone: 'America/New_York',
      weekday: 'short',
      year: 'numeric',
    })
    const first = format.format(at)
    const second = format.format(at + DAY)
    expect(status(states)).toBe(`Next Wakes: w-1 at ${first}, w-3 at ${first}, w-2 at ${second} · 3 Crons`)
  })

  it('says when nothing is next', () => {
    expect(status([])).toBe('No next Wakes')
  })
})
