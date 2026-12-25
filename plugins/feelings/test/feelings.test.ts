import type { Entry } from '@ravu/journal'

import type { AppraisalData, FeelingKind } from '../src'

import { describe, expect, it } from 'vitest'

import { FEELING_KINDS, fold, initialState } from '../src'

const A = Date.parse('2026-11-10T09:00:00Z')
const HOUR = 3_600_000

const appraisal = (
  seq: number,
  at: number,
  probabilities: Partial<Record<FeelingKind, number>>,
  extra: Partial<AppraisalData> = {},
): Entry => ({
  at,
  data: {
    burst: [`message-${seq}`],
    probabilities: Object.fromEntries(FEELING_KINDS.map(kind => [kind, probabilities[kind] ?? 0])) as Record<FeelingKind, number>,
    quote: 'quoted',
    senderId: '1',
    ...extra,
  },
  id: `appraisal-${seq}`,
  kind: 'appraisal',
  seq,
  v: 1,
})

const at = (
  state: ReturnType<typeof initialState>,
  timestamp: number,
  entry?: Entry,
) => fold(state, { at: timestamp, entry })

describe('feelings', () => {
  it('forms one Feeling per kind at the threshold, at the rule magnitude', () => {
    const below = at(initialState(), A, appraisal(1, A, { slight: 0.49 }))
    const above = at(initialState(), A, appraisal(1, A, { slight: 0.5 }))
    const near = at(initialState(), A, appraisal(1, A, { slight: 0.99 }))

    expect(below.feelings).toEqual([])
    expect(above.feelings).toEqual([
      {
        burst: ['message-1'],
        expiresAt: A + 24 * HOUR,
        formedAt: A,
        kind: 'slight',
        magnitude: -2,
        occurredAt: undefined,
        quote: 'quoted',
        senderId: '1',
      },
    ])
    expect(near.feelings[0].magnitude).toBe(-2)
  })

  it('keeps both the time it happened and the time she read it', () => {
    const read = A + 12 * HOUR
    const formed = at(initialState(), read, appraisal(1, read, { slight: 0.9 }, { occurredAt: A }))

    expect(formed.feelings[0]).toMatchObject({
      formedAt: read,
      occurredAt: A,
    })
  })

  it('damps repeats per person, then stops at the stack and per-person limits', () => {
    const first = at(initialState(), A, appraisal(1, A, { slight: 1 }))
    const second = at(first, A + 1_000, appraisal(2, A + 1_000, { slight: 1 }))
    const third = at(second, A + 2_000, appraisal(3, A + 2_000, { slight: 1 }))
    const other = at(third, A + 3_000, appraisal(4, A + 3_000, { slight: 1 }, { senderId: '2' }))

    expect(first.feelings.map(feeling => feeling.magnitude)).toEqual([-2])
    expect(second.feelings.map(feeling => feeling.magnitude)).toEqual([-2, -1])
    expect(third.feelings.map(feeling => feeling.magnitude)).toEqual([-2, -1])
    expect(other.feelings.map(feeling => feeling.magnitude)).toEqual([-2, -1, -2])
  })

  it('expires a Feeling and lets Mood move back with inertia', () => {
    const formed = at(initialState(), A, appraisal(1, A, { slight: 1 }))
    const waiting = at(formed, A + 24 * HOUR - 15 * 60_000)
    const expired = at(waiting, A + 24 * HOUR)

    expect(formed.mood).toBe(-2)
    expect(waiting.feelings).toHaveLength(1)
    expect(expired.feelings).toEqual([])
    expect(expired.mood).toBeCloseTo(-2 * Math.exp(-1), 10)
  })
})
