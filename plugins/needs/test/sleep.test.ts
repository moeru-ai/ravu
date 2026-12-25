import type { Entry } from '@ravu/journal'

import type { Parameters } from '../src'

import { describe, expect, it } from 'vitest'

import { fold, initialState } from '../src'

const A = Date.parse('2026-11-10T09:00:00Z')
const HOUR = 3_600_000

const PARAMETERS: Parameters = {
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

describe('sleep and pressure wakes', () => {
  it('serves a pressure wake held at the end of sleep when she wakes on her own', () => {
    const bed = A + HOUR
    const awake = A + 9 * HOUR
    const asleep = fold(initialState(), {
      at: bed,
      entry: sleepStart(1, bed, awake),
    }, PARAMETERS)
    const held = fold({ ...asleep, nextPressureAt: awake }, { at: awake - 1 }, PARAMETERS)

    expect(held.nextPressureAt).toBe(awake)
    expect(fold(held, {
      at: awake,
      entry: sleepEnd(2, awake, 'time'),
    }, PARAMETERS).nextPressureAt).toBe(awake)
  })

  it('drops the held pressure wake when someone wakes her, and rolls the next one from then', () => {
    const bed = A + HOUR
    const awake = A + 9 * HOUR
    const early = A + 3 * HOUR
    const asleep = fold(initialState(), {
      at: bed,
      entry: sleepStart(1, bed, awake),
    }, PARAMETERS)
    const held = fold({ ...asleep, nextPressureAt: awake }, { at: early }, PARAMETERS)
    const woken = fold(held, {
      at: early,
      entry: sleepEnd(2, early, 'woken'),
    }, PARAMETERS)

    expect(woken.nextPressureAt).toBeGreaterThan(early)
    expect(woken.lastPressureAt).toBe(early)
  })

  it('keeps her Needs where they were while she slept', () => {
    const bed = A + 4 * HOUR
    const awake = bed + 8 * HOUR
    const before = fold(fold(initialState(), { at: A }, PARAMETERS), {
      at: bed,
      entry: sleepStart(1, bed, awake),
    }, PARAMETERS)
    const after = fold(before, {
      at: awake,
      entry: sleepEnd(2, awake, 'time'),
    }, PARAMETERS)

    expect(after.needs.connection).toBeCloseTo(before.needs.connection, 10)
    expect(after.needs.autonomy).toBeCloseTo(before.needs.autonomy, 10)
  })
})
