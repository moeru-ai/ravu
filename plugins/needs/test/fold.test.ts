import type { StepData, TurnData } from '@ravu/core'
import type { Entry } from '@ravu/journal'

import type { Parameters } from '../src'

import { describe, expect, it } from 'vitest'

import { fold, initialState } from '../src'

const A = Date.parse('2026-11-10T23:30:00Z')
const B = Date.parse('2026-11-11T01:00:00Z')

const PARAMETERS: Parameters = {
  timeZone: 'UTC',
}

const wake = (seq: number, at: number): Entry => ({
  at,
  data: { phase: 'start' } satisfies TurnData,
  id: `turn-${seq}`,
  kind: 'turn',
  seq,
  v: 1,
})

const step = (seq: number, at: number): Entry => ({
  at,
  data: { status: 'completed' } satisfies StepData,
  id: `step-${seq}`,
  kind: 'step',
  seq,
  v: 1,
})

const endTurn = (seq: number, at: number): Entry => ({
  at,
  data: { phase: 'end', status: 'done' } satisfies TurnData,
  id: `turn-${seq}`,
  kind: 'turn',
  seq,
  v: 1,
})

describe('the fold', () => {
  it('leaves the state it was given untouched', () => {
    const empty = initialState()
    const journal = [
      wake(1, A),
      step(2, A + 1_000),
      endTurn(3, A + 2_000),
      wake(4, B),
    ]
    expect(journal.reduce((state, entry) => fold(state, { at: entry.at, entry }, PARAMETERS), empty)).not.toEqual(initialState())
    expect(empty).toEqual(initialState())
  })
})
