import type { Entry } from '@ravu/journal'
import type { Message } from '@xsai/text'

import type { Parameters } from '../src'

import { describe, expect, it } from 'vitest'

import { fold, initialState, PRESSURE_CAPABILITY, PRESSURE_TEXT } from '../src'

const A = Date.parse('2026-11-10T09:00:00Z')
const MINUTE = 60_000

const PARAMETERS: Parameters = {
  timeZone: 'UTC',
}

const pressure = (seq: number, at: number): Entry => ({
  at,
  data: {
    capability: PRESSURE_CAPABILITY,
    text: PRESSURE_TEXT,
  },
  id: `event-${seq}`,
  kind: 'event',
  seq,
  v: 1,
})

const call = (seq: number, at: number, name: string): Entry => ({
  at,
  data: {
    content: [
      {
        arguments: '{}',
        callId: `call-${seq}`,
        name,
        type: 'tool-call',
      },
    ],
    role: 'assistant',
  } satisfies Message,
  id: `message-${seq}`,
  kind: 'message',
  seq,
  v: 1,
})

const wake = (seq: number, at: number): Entry => ({
  at,
  data: { phase: 'start' },
  id: `turn-${seq}`,
  kind: 'turn',
  seq,
  v: 1,
})

const endTurn = (seq: number, at: number): Entry => ({
  at,
  data: { phase: 'end', status: 'done' },
  id: `turn-${seq}`,
  kind: 'turn',
  seq,
  v: 1,
})

describe('pressure wakes', () => {
  it('doubles the wait after a wake that only idles, and a real action resets it', () => {
    const start = fold(initialState(), { at: A }, PARAMETERS)
    const due = start.nextPressureAt!
    const fired = fold(start, {
      at: due,
      entry: pressure(1, due),
    }, PARAMETERS)
    const gap = fired.nextPressureAt! - fired.lastPressureAt!
    const woken = fold(fired, {
      at: due + MINUTE,
      entry: wake(2, due + MINUTE),
    }, PARAMETERS)
    const idled = fold(woken, {
      at: due + 2 * MINUTE,
      entry: call(3, due + 2 * MINUTE, 'idle'),
    }, PARAMETERS)
    const empty = fold(idled, {
      at: due + 2 * MINUTE,
      entry: endTurn(3, due + 2 * MINUTE),
    }, PARAMETERS)

    expect(empty.emptyWakes).toBe(1)
    expect(empty.nextPressureAt! - fired.nextPressureAt!).toBeCloseTo(gap)

    const again = fold(empty, {
      at: due + 3 * MINUTE,
      entry: wake(4, due + 3 * MINUTE),
    }, PARAMETERS)
    const acted = fold(again, {
      at: due + 4 * MINUTE,
      entry: call(5, due + 4 * MINUTE, 'search_memory'),
    }, PARAMETERS)
    const done = fold(acted, {
      at: due + 5 * MINUTE,
      entry: endTurn(6, due + 5 * MINUTE),
    }, PARAMETERS)

    expect(done.emptyWakes).toBe(0)
    expect(done.nextPressureAt).toBeCloseTo(fired.nextPressureAt!)
  })

  it('keeps doubling across empty wakes in a row', () => {
    const start = fold(initialState(), { at: A }, PARAMETERS)
    const due = start.nextPressureAt!
    const gapAfter = (emptyWakes: number): number => {
      const fired = fold({ ...start, emptyWakes }, {
        at: due,
        entry: pressure(1, due),
      }, PARAMETERS)
      return fired.nextPressureAt! - due
    }

    expect(gapAfter(2) / gapAfter(0)).toBeCloseTo(4)
  })
})
