import type { Entry } from '@ravu/journal'

import type { Parameters } from '../src'

import { FEELING_KINDS, feelingStrength, fold as foldFeelings, initialState as initialFeelingsState } from '@ravu/plugin-feelings/fold'
import { describe, expect, it } from 'vitest'

import { fold, initialState } from '../src'

const A = Date.parse('2026-11-10T09:00:00Z')
const HOUR = 3_600_000
const DAY = 24 * HOUR

const PARAMETERS: Parameters = {
  timeZone: 'UTC',
}

const appraisal = (at: number): Entry => ({
  at,
  data: {
    burst: ['event-1'],
    probabilities: Object.fromEntries(FEELING_KINDS.map(kind => [
      kind,
      kind === 'broken promise'
        ? 0.9
        : 0.1,
    ])) as Record<typeof FEELING_KINDS[number], number>,
    quote: 'I will call you back tomorrow.',
    senderId: '7',
  },
  id: `appraisal-${at}`,
  kind: 'appraisal',
  seq: 1,
  v: 1,
})

const PROMISE_AT = A + DAY + 3 * HOUR

describe('the feeling strength on the wake clock', () => {
  it('rolls the next pressure wake sooner, and leaves the same draw', () => {
    const calm = fold(initialState(), { at: A }, PARAMETERS)
    const moved = fold(initialState(), { at: A }, PARAMETERS, 6)

    expect(moved.draws).toBe(calm.draws)
    expect(moved.nextPressureAt!).toBeLessThan(calm.nextPressureAt!)
  })

  it('reads the same strength from a folded state as from the live Feelings', () => {
    const state = foldFeelings(initialFeelingsState(), {
      at: PROMISE_AT,
      entry: appraisal(PROMISE_AT),
    })

    expect(feelingStrength(state.feelings)).toBe(3)
    expect(state.feelings.map(feeling => feeling.kind)).toEqual(['broken promise'])
  })
})
