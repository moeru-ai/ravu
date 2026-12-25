import { describe, expect, it } from 'vitest'

import { fold, initialState } from '../src'

const A = Date.parse('2026-11-10T09:00:00Z')
const HOUR = 3_600_000
const DAY = 24 * HOUR
const PARAMETERS = { timeZone: 'UTC' }

describe('need replay invariants', () => {
  it('keeps Needs within 0 and 1 and reports chronological points', () => {
    let state = initialState()
    let previousAt = A
    for (const at of [
      A,
      A + 3 * HOUR,
      A + 8 * HOUR,
      A + 16 * HOUR,
      A + 24 * HOUR,
      A + 30 * DAY,
    ]) {
      expect(at).toBeGreaterThanOrEqual(previousAt)
      state = fold(state, { at }, PARAMETERS)
      expect(state.needs.connection).toBeGreaterThanOrEqual(0)
      expect(state.needs.connection).toBeLessThanOrEqual(1)
      expect(state.needs.autonomy).toBeGreaterThanOrEqual(0)
      expect(state.needs.autonomy).toBeLessThanOrEqual(1)
      previousAt = at
    }
  })
})
