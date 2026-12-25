import type { Entry } from '@ravu/journal'

import type { FeelingKind } from '../src'

import { describe, expect, it } from 'vitest'

import { FEELING_KINDS, fold, initialState } from '../src'

const A = Date.parse('2026-11-10T09:00:00Z')
const HOUR = 3_600_000

const appraisal = (seq: number, at: number, kind?: FeelingKind): Entry => ({
  at,
  data: {
    burst: [`message-${seq}`],
    probabilities: Object.fromEntries(FEELING_KINDS.map(candidate => [
      candidate,
      candidate === kind
        ? 1
        : 0,
    ])) as Record<FeelingKind, number>,
    quote: 'quoted',
    senderId: 'owner',
  },
  id: `appraisal-${seq}`,
  kind: 'appraisal',
  seq,
  v: 1,
})

describe('feeling replay invariants', () => {
  it('expires every Feeling at its lifespan and advances in time order', () => {
    let state = initialState()
    const times = [
      A,
      A + HOUR,
      A + 7 * HOUR,
      A + 13 * HOUR,
      A + 25 * HOUR,
    ]
    const entries = [
      appraisal(1, times[0], 'kindness'),
      appraisal(2, times[1], 'slight'),
      appraisal(3, times[2], 'help'),
      appraisal(4, times[3], 'broken promise'),
      appraisal(5, times[4], 'shared fun'),
    ]

    for (const [index, at] of times.entries()) {
      expect(at).toBeGreaterThanOrEqual(state.lastAt ?? at)
      state = fold(state, { at, entry: entries[index] })
      expect(state.feelings.every(feeling => feeling.expiresAt > at)).toBe(true)
      for (const feeling of state.feelings) {
        expect(feeling.expiresAt).toBeLessThanOrEqual(feeling.formedAt + ({
          'broken promise': 48 * HOUR,
          'help': 12 * HOUR,
          'kindness': 6 * HOUR,
          'shared fun': 8 * HOUR,
          'slight': 24 * HOUR,
        } satisfies Record<FeelingKind, number>)[feeling.kind])
      }
    }
  })
})
