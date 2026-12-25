import type { Entry } from '@ravu/journal'

import type { Parameters } from '../src'

import { describe, expect, it } from 'vitest'

import { fold, initialState } from '../src'

const A = Date.parse('2026-11-10T22:00:00Z')
const MINUTE = 60_000
const HOUR = 3_600_000

const PARAMETERS: Parameters = {
  repeatWakeCount: 3,
  rest: {
    plateau: 1,
    rate: 16 * HOUR,
    relief: 8 * HOUR,
  },
  timeZone: 'UTC',
}

const sleepStart = (seq: number, at: number, until: number): Entry => ({
  at,
  data: { phase: 'start', until },
  id: `sleep-${seq}`,
  kind: 'sleep',
  seq,
  v: 1,
})

const sleepEnd = (seq: number, at: number, reason: 'time' | 'wake' | 'woken'): Entry => ({
  at,
  data: { phase: 'end', reason },
  id: `sleep-${seq}`,
  kind: 'sleep',
  seq,
  v: 1,
})

const heard = (seq: number, at: number, senderId: number, owners: readonly string[] = []): Entry => ({
  at,
  data: {
    capability: 'test',
    data: { senderId },
    owners,
    people: [`test:${senderId}`],
    scene: 'test:7',
    text: 'Hello.',
  },
  id: `event-${seq}`,
  kind: 'event',
  seq,
  v: 1,
})

describe('sleep', () => {
  it('stays asleep for fewer messages than the repeat count', () => {
    const until = A + 8 * HOUR
    const state = [
      sleepStart(1, A, until),
      heard(2, A + HOUR, 7),
      heard(3, A + HOUR + MINUTE, 7),
    ].reduce((current, entry) => fold(current, { at: entry.at, entry }, PARAMETERS), initialState())

    expect(state.asleepUntil).toBe(until)
    expect(state.repeats).toBe(2)
  })

  it('wakes at the first message from the owner', () => {
    const state = [
      sleepStart(1, A, A + 8 * HOUR),
      heard(2, A + HOUR, 1, ['test:1']),
    ].reduce((current, entry) => fold(current, { at: entry.at, entry }, PARAMETERS), initialState())

    expect(state.woke).toBe('woken')
  })

  it('wakes when one person writes again, and keeps count per person', () => {
    const until = A + 8 * HOUR
    const state = [
      sleepStart(1, A, until),
      heard(2, A + HOUR, 7),
      heard(3, A + HOUR + MINUTE, 8),
      heard(4, A + HOUR + 2 * MINUTE, 8),
      heard(5, A + HOUR + 3 * MINUTE, 8),
      sleepEnd(6, A + HOUR + 4 * MINUTE, 'woken'),
    ].reduce((current, entry) => fold(current, { at: entry.at, entry }, PARAMETERS), initialState())

    expect(state.woke).toBeUndefined()
    expect(state.asleepUntil).toBeUndefined()
  })

  it('counts a sleep that ends just after its Wake as rest, not as fatigue', () => {
    const lenient: Parameters = {
      ...PARAMETERS,
      rest: {
        plateau: 1,
        rate: HOUR,
        relief: HOUR,
      },
    }
    const until = A + 8 * HOUR
    const slept = fold(fold(initialState(), { at: A }, lenient), {
      at: A,
      entry: sleepStart(1, A, until),
    }, lenient)
    const late = fold(slept, { at: until + 1 }, lenient)

    expect(late.rest).toBeLessThan(0.01)
  })

  it('falls asleep on a start entry and its Rest Need falls while it lasts', () => {
    const lenient: Parameters = {
      ...PARAMETERS,
      repeatWakeCount: 10,
      rest: {
        plateau: 1,
        rate: HOUR,
        relief: HOUR,
      },
    }
    const tired = fold(fold(initialState(), { at: A }, lenient), { at: A + HOUR }, lenient)
    const bed = fold(tired, {
      at: A + HOUR,
      entry: sleepStart(1, A + HOUR, A + 9 * HOUR),
    }, lenient)
    const night = fold(bed, { at: A + 2 * HOUR }, lenient)

    expect(bed.asleepUntil).toBe(A + 9 * HOUR)
    expect(bed.rest).toBe(1)
    expect(night.rest).toBe(0)
  })
})
