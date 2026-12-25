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
  extra: Partial<AppraisalData> = {},
): Entry => ({
  at,
  data: {
    burst: [`message-${seq}`],
    probabilities: Object.fromEntries(FEELING_KINDS.map(kind => [kind, probabilities[kind] ?? 0])) as Record<FeelingKind, number>,
    quote: `quote-${seq}`,
    senderId: '7',
    ...extra,
  },
  id: `appraisal-${seq}`,
  kind: 'appraisal',
  seq,
  v: 1,
})

describe('lasting memories and opinion caps', () => {
  it('caps repeated kindness in the Opinion base below warm', () => {
    let state = initialState()
    for (let index = 0; index < 12; index += 1) {
      const at = A + index * 7 * HOUR
      state = fold(state, {
        at,
        entry: appraisal(index + 1, at, { kindness: 0.9 }),
      })
    }
    state = fold(state, { at: A + 12 * 7 * HOUR })

    expect(state.opinionBase['7']?.kindness).toBeLessThanOrEqual(1.5)
    expect(state.opinionBase['7']?.kindness).toBeGreaterThan(1.2)
  })

  it('keeps at most two positive and two negative lasting memories per person, preferring stronger ones', () => {
    let state = initialState()
    state = fold(state, {
      at: A,
      entry: appraisal(1, A, { kindness: 0.6 }, { quote: 'small kindness' }),
    })
    state = fold(state, {
      at: A + HOUR,
      entry: appraisal(2, A + HOUR, { 'shared fun': 0.8 }, { quote: 'fun chat' }),
    })
    state = fold(state, {
      at: A + 2 * HOUR,
      entry: appraisal(3, A + 2 * HOUR, { help: 0.95 }, { quote: 'fixed docker' }),
    })
    state = fold(state, {
      at: A + 3 * HOUR,
      entry: appraisal(4, A + 3 * HOUR, { slight: 0.9 }, { quote: 'rude remark' }),
    })

    const memories = state.memories['7'] ?? []
    expect(memories).toHaveLength(3)
    expect(memories.map(memory => memory.quote)).toEqual([
      'fixed docker',
      'rude remark',
      'fun chat',
    ])
  })

  it('relives the strongest memory after a day apart with a milder mood lift, cooldown, and decay without changing opinion', () => {
    let state = initialState()
    state = fold(state, {
      at: A,
      entry: appraisal(1, A, { help: 1 }, { quote: 'fixed docker' }),
    })
    state = fold(state, { at: A + 13 * HOUR })
    const baseBefore = state.opinionBase['7']?.help ?? 0

    state = fold(state, {
      at: A + 25 * HOUR,
      entry: appraisal(2, A + 25 * HOUR, {}),
    })
    expect(state.relived).toHaveLength(1)
    expect(state.relived[0]).toMatchObject({
      kind: 'help',
      quote: 'fixed docker',
      senderId: '7',
    })
    const firstLift = state.relived[0].magnitude
    expect(firstLift).toBeCloseTo(2 * 0.35, 8)
    expect(state.opinionBase['7']?.help).toBeLessThanOrEqual(baseBefore)

    state = fold(state, {
      at: A + 50 * HOUR,
      entry: appraisal(3, A + 50 * HOUR, {}),
    })
    expect(state.relived).toHaveLength(0)

    state = fold(state, {
      at: A + 25 * HOUR + 3 * DAY,
      entry: appraisal(4, A + 25 * HOUR + 3 * DAY, {}),
    })
    expect(state.relived).toHaveLength(1)
    expect(state.relived[0].magnitude).toBeCloseTo(firstLift * 0.7, 8)
  })
})
