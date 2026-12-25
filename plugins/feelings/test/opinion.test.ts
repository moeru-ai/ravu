import type { Entry } from '@ravu/journal'

import type { AppraisalData, FeelingKind } from '../src'

import { describe, expect, it } from 'vitest'

import { FEELING_KINDS, fold, initialState } from '../src'

const A = Date.parse('2026-11-10T09:00:00Z')
const HOUR = 3_600_000
const DAY = 24 * HOUR

const appraisal = (
  seq: number,
  at: number,
  probabilities: Partial<Record<FeelingKind, number>>,
  senderId = '1',
): Entry => ({
  at,
  data: {
    burst: [`message-${seq}`],
    probabilities: Object.fromEntries(FEELING_KINDS.map(kind => [kind, probabilities[kind] ?? 0])) as Record<FeelingKind, number>,
    quote: 'quoted',
    senderId,
  } satisfies AppraisalData,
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

describe('the Opinion base', () => {
  it('keeps a fraction of a Feeling that expired, with what built it', () => {
    const formed = at(initialState(), A, appraisal(1, A, { kindness: 1 }, '7'))
    const expired = at(formed, A + 6 * HOUR + 1)

    expect(formed.feelings).toHaveLength(1)
    expect(expired.feelings).toEqual([])
    expect(expired.opinionBase['7']?.kindness).toBeCloseTo(0.25, 9)
  })

  it('counts a Feeling once, and repetition only across distinct events', () => {
    const formed = at(initialState(), A, appraisal(1, A, { kindness: 1 }, '7'))
    const expired = at(formed, A + 6 * HOUR + 1)
    const later = at(expired, A + 8 * HOUR)
    const again = at(later, A + 9 * HOUR, appraisal(2, A + 9 * HOUR, { kindness: 1 }, '7'))
    const twice = at(again, A + 15 * HOUR + 1)

    expect(later.opinionBase['7']?.kindness).toBeCloseTo(0.25, 2)
    expect(twice.opinionBase['7']?.kindness).toBeCloseTo(0.5, 2)
  })

  it('halves the Opinion base after its configured half-life', () => {
    const formed = at(initialState(), A, appraisal(1, A, { kindness: 1 }))
    const expired = at(formed, A + 6 * HOUR + 1)
    const faded = fold(expired, { at: A + 6 * HOUR + 1 + DAY }, 1)

    expect(faded.opinionBase['1']?.kindness).toBeCloseTo(0.125, 8)
  })

  it('gives the same base after a long tick or daily ticks, and keeps zero at zero', () => {
    const formed = at(initialState(), A, appraisal(1, A, { kindness: 1 }))
    const end = A + 10 * DAY
    const direct = at(formed, end)
    let daily = formed
    for (let day = 1; day <= 10; day += 1)
      daily = at(daily, A + day * DAY)
    const zero = fold({
      ...initialState(),
      lastAt: A,
      opinionBase: {
        1: {
          kindness: 0,
        },
      },
    }, { at: end })

    expect(direct.opinionBase['1']?.kindness).toBeCloseTo(daily.opinionBase['1']?.kindness ?? 0, 12)
    expect(zero.opinionBase).toEqual({
      1: {
        kindness: 0,
      },
    })
  })
})
