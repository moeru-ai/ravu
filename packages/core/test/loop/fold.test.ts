import type { Entry, EntryKind, Journal } from '@ravu/journal'

import { expect, it } from 'vitest'

import { createFolded } from '../../src/journal/fold'

it('folds again after a sync fails', async () => {
  let failing = true
  const entry: Entry<'message'> = {
    at: 1,
    data: { content: 'hello', role: 'user' },
    id: 'e1',
    kind: 'message',
    seq: 1,
    v: 1,
  }
  const journal: Pick<Journal, 'query'> = {
    query: async <K extends EntryKind = EntryKind>(): Promise<Entry<K>[]> => {
      if (failing) {
        failing = false
        throw new Error('the journal is unavailable')
      }
      return [entry as Entry<K>]
    },
  }
  const folded = createFolded({
    clock: {
      clearTimeout: () => {},
      now: () => 0,
      setTimeout: () => 0,
    },
    fold: (count, tick) => tick.entry === undefined
      ? count
      : count + 1,
    initialState: 0,
    journal,
    kinds: ['message'],
  })

  await expect(folded.sync()).rejects.toThrow('the journal is unavailable')
  await expect(folded.sync()).resolves.toBeUndefined()

  expect(folded.current()).toBe(1)
  expect(folded.through()).toBe(1)
})
