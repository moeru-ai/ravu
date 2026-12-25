import type { Entry } from '@ravu/journal'

import type { DreamData } from './dream'

const date = (at: number): string => new Date(at).toISOString().slice(0, 10)

const files = (count: number): string => {
  const noun = count === 1
    ? 'file'
    : 'files'
  return `${count} ${noun}`
}

type EndDream = Entry<'dream'> & { data: Extract<DreamData, { phase: 'end' }> }

export const status = (entries: readonly Entry[]): string => {
  const last = entries
    .filter((entry): entry is EndDream => entry.kind === 'dream' && entry.data.phase === 'end')
    .toSorted((left, right) => right.seq - left.seq)
    .at(0)
  if (last === undefined)
    return 'dreaming: no dream yet'
  const lastDream = last.data
  const failure = lastDream.failure === undefined
    ? ''
    : `, failed: ${lastDream.failure.split('\n')[0]}`
  return `last dream ${date(last.at)}: ${files(lastDream.changed.length)} changed${failure}`
}
