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

describe('softening', () => {
  it('shortens a sender\'s live slight when a kindness forms, and only that sender\'s', () => {
    const slight = at(initialState(), A, appraisal(1, A, { slight: 1 }))
    const withOther = at(slight, A + 1_000, appraisal(2, A + 1_000, { slight: 1 }, '8'))
    const softened = at(withOther, A + HOUR, appraisal(3, A + HOUR, { kindness: 1 }))

    expect(softened.feelings).toEqual([
      expect.objectContaining({ expiresAt: A + 12.5 * HOUR, kind: 'slight', senderId: '7' }),
      expect.objectContaining({ expiresAt: A + 24 * HOUR + 1_000, kind: 'slight', senderId: '8' }),
      expect.objectContaining({ expiresAt: A + 7 * HOUR, kind: 'kindness', senderId: '7' }),
    ])
  })

  it('still moves the Opinion base when a softened grievance expires', () => {
    const slight = at(initialState(), A, appraisal(1, A, { slight: 1 }))
    const softened = at(slight, A + HOUR, appraisal(2, A + HOUR, { kindness: 1 }))
    const ended = at(softened, A + 12.5 * HOUR + 1)

    expect(ended.feelings.map(feeling => feeling.kind)).toEqual([])
    expect(ended.opinionBase['7']?.slight).toBeCloseTo(-0.5, 8)
  })
})
