import type { Entry, Journal } from '@ravu/journal'

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createSqliteJournal } from '@ravu/journal/sqlite'
import { expect, it, vi } from 'vitest'

import { attachmentRef, createAttachmentStore } from '../../src/attachments'
import { createLoop } from '../../src/loop/create-loop'
import { say, scripted, user } from '../../src/testing'

const CARD = 'You are a test character.'
const WINDOW = 30_000

const padded = (index: number): string => `${index}:`.padEnd(8_000, 'x')

const ended = async (journal: Journal, count: number): Promise<void> => {
  await vi.waitFor(async () => {
    const turns = (await journal.query({
      kinds: ['turn'],
    }))
    expect(turns.filter(entry => entry.data.phase === 'end')).toHaveLength(count)
  }, { timeout: 5_000 })
}

const messagesOf = async (journal: Journal): Promise<Entry<'message'>[]> => journal.query({
  kinds: ['message'],
})

it('clears the erased event and the message it caused, and leaves both envelopes', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const { inputs, model } = scripted(say('one'), say('two'))
  const loop = createLoop({
    attachments: createAttachmentStore(mkdtempSync(join(tmpdir(), 'ravu-erase-'))),
    instructions: CARD,
    journal,
    model,
  })
  await loop.start()
  const [event] = await loop.ravu.commit([
    {
      data: {
        capability: 'test',
        data: { messageId: 7 },
        text: 'a secret',
      },
      kind: 'event',
    },
  ])
  await ended(journal, 1)

  await loop.ravu.commit([
    {
      data: { target: event.id },
      kind: 'erase',
    },
  ])

  const [erased] = await journal.query({
    ids: [event.id],
  })
  expect(erased).toEqual({
    ...event,
    data: { capability: 'test', text: '' },
  })
  const caused = (await messagesOf(journal)).filter(entry => entry.causedBy?.includes(event.id))
  expect(caused).toHaveLength(1)
  expect(caused[0].data).toEqual({ content: '', role: 'user' })

  await loop.ravu.commit([
    {
      data: { text: 'after' },
      kind: 'event',
    },
  ])
  await ended(journal, 2)

  expect(JSON.stringify(inputs[1])).not.toContain('a secret')
  expect(JSON.stringify(inputs[1])).toContain('"one"')
  await loop.stop()
  await journal.close()
})

it('deletes an attachment that no entry names any more', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ravu-attachments-'))
  const attachments = createAttachmentStore(directory)
  const journal = createSqliteJournal({ path: ':memory:' })
  const photo = attachments.put(new TextEncoder().encode('a photo'), 'image/png')
  const { model } = scripted(say('one'))
  const loop = createLoop({
    attachments,
    instructions: CARD,
    journal,
    model,
  })
  await loop.start()
  const [event] = await loop.ravu.commit([
    {
      data: {
        capability: 'test',
        content: [
          {
            data: attachmentRef(photo.id),
            type: 'image',
          },
        ],
        text: 'see',
      },
      kind: 'event',
    },
  ])
  await ended(journal, 1)
  expect(existsSync(attachments.path(photo.id))).toBe(true)

  await loop.ravu.commit([
    {
      data: { target: event.id },
      kind: 'erase',
    },
  ])

  expect(existsSync(attachments.path(photo.id))).toBe(false)
  await loop.stop()
  await journal.close()
  rmSync(directory, { force: true, recursive: true })
})

it('writes a summary that covered an erased entry again from the raw Journal', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const replies = [
    say('first summary'),
    say('one'),
    say('second summary'),
    say('two'),
  ]
  const { inputs, model } = scripted(...replies)
  const loop = createLoop({
    attachments: createAttachmentStore(mkdtempSync(join(tmpdir(), 'ravu-erase-'))),
    contextWindow: WINDOW,
    instructions: CARD,
    journal,
    model,
  })
  await loop.start()
  const seeded = await loop.ravu.commit(Array.from({ length: 13 }, (_, index) => ({
    data: user(padded(index)),
    kind: 'message' as const,
  })))
  await loop.ravu.commit([
    {
      data: { text: 'go' },
      kind: 'event',
    },
  ])
  await ended(journal, 1)

  const [first] = await journal.query({
    kinds: ['compaction'],
  })
  expect(first.data.summary).toBe('first summary')

  await loop.ravu.commit([
    {
      data: { target: seeded[2].id },
      kind: 'erase',
    },
  ])

  const compactions = await journal.query({
    kinds: ['compaction'],
  })
  expect(compactions).toHaveLength(2)
  expect(compactions[0].data).toEqual({
    firstKeptSeq: first.data.firstKeptSeq,
    summary: '',
  })
  expect(compactions[1].data).toEqual({
    firstKeptSeq: first.data.firstKeptSeq,
    summary: 'second summary',
  })
  expect(JSON.stringify(inputs[2])).not.toContain(padded(2))
  expect(JSON.stringify(inputs[2])).toContain(padded(0))

  await loop.ravu.commit([
    {
      data: { text: 'again' },
      kind: 'event',
    },
  ])
  await ended(journal, 2)

  expect(inputs[3][1]).toEqual({ content: '<summary>\nsecond summary\n</summary>', role: 'user' })
  await loop.stop()
  await journal.close()
})

it('keeps the old summary when its replacement cannot be written', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const failure = () => {
    throw new Error('the summary model failed')
  }
  const { model } = scripted(say('first summary'), say('one'), failure)
  const loop = createLoop({
    attachments: createAttachmentStore(mkdtempSync(join(tmpdir(), 'ravu-erase-'))),
    contextWindow: WINDOW,
    instructions: CARD,
    journal,
    model,
  })
  await loop.start()
  const seeded = await loop.ravu.commit(Array.from({ length: 13 }, (_, index) => ({
    data: user(padded(index)),
    kind: 'message' as const,
  })))
  await loop.ravu.commit([
    {
      data: { text: 'go' },
      kind: 'event',
    },
  ])
  await ended(journal, 1)

  await expect(loop.ravu.commit([
    {
      data: { target: seeded[2].id },
      kind: 'erase',
    },
  ])).rejects.toThrow('the summary model failed')

  const compactions = await journal.query({
    kinds: ['compaction'],
  })
  expect(compactions).toHaveLength(1)
  expect(compactions[0].data.summary).toBe('first summary')
  await loop.stop()
  await journal.close()
})

it('clears a covering summary when compaction is off', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const { model } = scripted(say(''))
  const loop = createLoop({
    attachments: createAttachmentStore(mkdtempSync(join(tmpdir(), 'ravu-erase-'))),
    journal,
    model,
  })
  await loop.start()
  const [target] = await loop.ravu.commit([
    {
      data: { text: 'a secret' },
      kind: 'event',
    },
  ])
  await loop.ravu.commit([
    {
      data: { firstKeptSeq: target.seq + 1, summary: 'a summary that quotes a secret' },
      kind: 'compaction',
    },
  ])

  await loop.ravu.commit([
    {
      data: { target: target.id },
      kind: 'erase',
    },
  ])

  const [compaction] = await journal.query({
    kinds: ['compaction'],
  })
  expect(compaction.data.summary).toBe('')
  await loop.stop()
  await journal.close()
})
