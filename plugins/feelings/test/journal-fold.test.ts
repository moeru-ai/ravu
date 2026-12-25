import type { Entry } from '@ravu/journal'

import type { FeelingKind } from '../src'

import { describe, expect, it } from 'vitest'

import { fold, initialState } from '../src'

const A = Date.parse('2026-11-10T09:00:00Z')
const MINUTE = 60_000
const HOUR = 3_600_000
const DAY = 24 * HOUR

const appraisal = (seq: number, at: number, probabilities: Partial<Record<FeelingKind, number>>): Entry => ({
  at,
  data: {
    burst: [`burst-${seq}`],
    probabilities: Object.fromEntries([
      'kindness',
      'slight',
      'broken promise',
      'help',
      'shared fun',
    ].map(kind => [kind, probabilities[kind as FeelingKind] ?? 0])) as Record<FeelingKind, number>,
    quote: 'quoted',
    senderId: '7',
  },
  id: `appraisal-${seq}`,
  kind: 'appraisal',
  seq,
  v: 1,
})

const foldJournal = (entries: readonly Entry[], until?: number): ReturnType<typeof initialState> => {
  const journal = entries.toSorted((left, right) => left.seq - right.seq)
  const end = until ?? journal.at(-1)?.at ?? 0
  let clock = journal[0]?.at ?? end
  let state = initialState()
  for (const entry of journal) {
    while (clock < entry.at) {
      clock = Math.min(clock + MINUTE, entry.at)
      state = fold(state, { at: clock })
    }
    clock = entry.at
    state = fold(state, { at: clock, entry })
  }
  while (clock < end) {
    clock = Math.min(clock + MINUTE, end)
    state = fold(state, { at: clock })
  }
  return state
}

const journal: Entry[] = [
  appraisal(1, A + 3 * MINUTE, { kindness: 0.9 }),
  appraisal(2, A + 34 * MINUTE, { slight: 0.9 }),
]

describe('a fold over the whole Journal', () => {
  it('keeps the Feelings and the Mood they make', () => {
    const state = foldJournal(journal)

    expect(state.feelings.map(feeling => feeling.kind)).toEqual(['kindness', 'slight'])
    expect(state.mood).toBe(-1)
  })

  it('keeps a share of each Feeling in the Opinion base once it expires', () => {
    const state = foldJournal(journal, A + 2 * DAY)

    expect(state.feelings).toEqual([])
    expect(state.opinionBase['7']?.kindness).toBeCloseTo(0.25 * 2 ** (-((2 * DAY - 6 * HOUR - 3 * MINUTE) / (30 * DAY))), 10)
    expect(state.opinionBase['7']?.slight).toBeCloseTo(-0.5 * 2 ** (-((2 * DAY - 24 * HOUR - 34 * MINUTE) / (30 * DAY))), 10)
  })

  it('fades a lasting Opinion over a month', () => {
    const state = foldJournal([
      appraisal(1, A, { help: 1 }),
    ], A + 30 * DAY)

    expect(state.opinionBase['7']?.help).toBeCloseTo(0.5 * 2 ** (-((30 * DAY - 12 * HOUR) / (30 * DAY))), 10)
  })
})
