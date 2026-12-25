import type { Entry, Journal } from '@ravu/journal'

import type { AttachmentStore } from '../attachments'
import type { Compactor } from './compaction'

import { attachmentIds } from '../attachments'
import { erasedIds } from '../journal/entries'

export interface EraseOptions {
  attachments: AttachmentStore
  compaction?: Compactor
  journal: Pick<Journal, 'erase' | 'query'>
  rebuildContext: () => Promise<void>
}

const clearedData = (entry: Entry): unknown => {
  if (entry.kind === 'compaction')
    return { firstKeptSeq: entry.data.firstKeptSeq, summary: '' }
  if (entry.kind === 'event') {
    const { capability, cursor, eventId, eventName, occurredAt, people, scene } = entry.data
    return {
      capability,
      cursor,
      eventId,
      eventName,
      occurredAt,
      people,
      scene,
      text: '',
    }
  }
  if (entry.kind === 'message')
    return { content: '', role: entry.data.role }
  return {}
}

export const applyErase = async (
  { attachments, compaction, journal, rebuildContext }: EraseOptions,
  entry: Entry<'erase'>,
): Promise<Set<string>> => {
  const ids = await erasedIds(journal, entry.data.target)
  if (ids.length === 0)
    return new Set()

  const targets = new Map((await journal.query({ ids })).map(target => [target.id, target]))
  for (const [id, target] of targets)
    await journal.erase(id, clearedData(target))

  const erased = targets.get(entry.data.target)
  const compactions = await journal.query({
    kinds: ['compaction'],
  })
  const covering = erased == null
    ? []
    : compactions.filter(candidate => candidate.data.firstKeptSeq > erased.seq)
  if (covering.length > 0) {
    const firstKeptSeq = covering.reduce((latest, candidate) => Math.max(latest, candidate.data.firstKeptSeq), 0)
    if (compaction !== undefined) {
      await compaction.rewrite(covering, firstKeptSeq)
    }
    else {
      for (const candidate of covering)
        await journal.erase(candidate.id, { firstKeptSeq: candidate.data.firstKeptSeq, summary: '' })
    }
  }

  await rebuildContext()

  const used = new Set((await journal.query()).flatMap(stored => attachmentIds(stored.data)))
  attachments.prune(used)
  return new Set(targets.keys())
}
