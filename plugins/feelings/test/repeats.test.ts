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
  senderId = '7',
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

describe('repeats', () => {
  it('counts a capped appraisal per sender and kind', () => {
    const first = at(initialState(), A, appraisal(1, A, { slight: 1 }))
    const second = at(first, A + HOUR, appraisal(2, A + HOUR, { slight: 1 }))
    const capped = at(second, A + 2 * HOUR, appraisal(3, A + 2 * HOUR, { slight: 1 }))
    const other = at(capped, A + 3 * HOUR, appraisal(4, A + 3 * HOUR, { slight: 1 }, '8'))

    expect(capped.feelings).toHaveLength(2)
    expect(other.feelings).toHaveLength(3)
    expect(other.repeats).toEqual({
      7: {
        slight: { at: A + 2 * HOUR, count: 1 },
      },
    })
  })

  it('starts the count again after a quiet day of no such Feeling', () => {
    const first = at(initialState(), A, appraisal(1, A, { slight: 1 }))
    const second = at(first, A + HOUR, appraisal(2, A + HOUR, { slight: 1 }))
    const capped = at(second, A + 2 * HOUR, appraisal(3, A + 2 * HOUR, { slight: 1 }))
    const quiet = at(capped, A + 26 * HOUR, appraisal(4, A + 26 * HOUR, {}))
    const fresh = at(quiet, A + 27 * HOUR, appraisal(5, A + 27 * HOUR, { slight: 1 }))
    const freshToo = at(fresh, A + 28 * HOUR, appraisal(6, A + 28 * HOUR, { slight: 1 }))
    const cappedAgain = at(freshToo, A + 29 * HOUR, appraisal(7, A + 29 * HOUR, { slight: 1 }))

    expect(capped.repeats[7].slight).toEqual({ at: A + 2 * HOUR, count: 1 })
    expect(quiet.repeats[7]).toBeUndefined()
    expect(cappedAgain.repeats[7].slight).toEqual({ at: A + 29 * HOUR, count: 1 })
  })
})
