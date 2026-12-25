import type { Entry, EntryKind, Journal } from '@ravu/journal'

import type { Clock } from '../host/clock'
import type { Ravu } from '../loop/types'
import type { PersonEvent } from './entries'

import { fromPerson } from './entries'

export interface Folded<State> {
  apply: (tick: FoldedTick) => Promise<void>
  current: () => State
  setup: (ravu: Ravu) => Promise<void>
  sync: () => Promise<void>
  through: () => number
}

export interface FoldedOptions<State> {
  afterEntry?: (state: State) => Promise<void> | void
  afterSync?: (state: State) => Promise<void> | void
  clock: Clock
  fold: (state: State, tick: FoldedTick) => State
  initialState: State
  journal: Pick<Journal, 'query'>
  kinds: readonly EntryKind[]
}

export interface FoldedTick {
  at: number
  entry?: Entry
}

export const createFolded = <State>({ afterEntry, afterSync, clock, fold, initialState, journal, kinds }: FoldedOptions<State>): Folded<State> => {
  let foldedThrough = 0
  let state = initialState
  let syncing: Promise<void> = Promise.resolve()

  const sync = async (): Promise<void> => {
    syncing = syncing.catch(() => {}).then(async () => {
      const entries = await journal.query({
        afterSeq: foldedThrough,
      })
      if (entries.length === 0) {
        state = fold(state, {
          at: clock.now(),
        })
        await afterSync?.(state)
        return
      }
      for (const entry of entries)
        state = fold(state, { at: entry.at, entry })
      foldedThrough = entries.at(-1)!.seq
      await afterSync?.(state)
    })
    return syncing
  }

  const apply = async (tick: FoldedTick): Promise<void> => {
    state = fold(state, tick)
    await afterEntry?.(state)
  }

  const foldEntry = async (entry: Entry): Promise<void> => {
    if (entry.seq !== foldedThrough + 1) {
      await sync()
    }
    else {
      state = fold(state, { at: entry.at, entry })
      foldedThrough = entry.seq
    }
    await afterEntry?.(state)
  }

  const setup = async (ravu: Ravu): Promise<void> => {
    const entries = await journal.query()
    for (const entry of entries)
      state = fold(state, { at: entry.at, entry })
    foldedThrough = entries.at(-1)?.seq ?? 0
    for (const kind of kinds)
      ravu.on(kind, foldEntry)
    await sync()
  }

  return {
    apply,
    current: () => state,
    setup,
    sync,
    through: () => foldedThrough,
  }
}

export const draw = (seed: number, count: number): number => {
  let state = (seed ^ Math.imul(count + 1, 0x9E3779B1)) >>> 0
  state = Math.imul(state ^ (state >>> 16), 0x21F0AAAD)
  state = Math.imul(state ^ (state >>> 15), 0x735A2D97)
  return ((state ^ (state >>> 15)) >>> 0) / 4294967296
}

export const unappraised = async (journal: Pick<Journal, 'query'>, afterSeq: number): Promise<{ events: PersonEvent[], through: number }> => {
  const delivered = await journal.query({
    afterSeq,
    hasCause: true,
    kinds: ['message'],
  })
  const through = delivered.at(-1)?.seq ?? afterSeq
  const ids = delivered.flatMap(entry => entry.causedBy ?? [])
  if (ids.length === 0)
    return { events: [], through }
  const events = await journal.query({
    ids,
    kinds: ['event'],
  })
  return {
    events: events.filter(fromPerson),
    through,
  }
}
