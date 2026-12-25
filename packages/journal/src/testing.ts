import type { Message } from '@xsai/text'

import type { Journal, NewEntry } from './index'

const detailed: Message[] = [
  {
    content: [
      { text: 'hello', type: 'text' },
      {
        arguments: '{"a":1}',
        callId: 'call-1',
        name: 'act',
        type: 'tool-call',
      },
    ],
    role: 'assistant',
  },
  {
    content: [
      {
        callId: 'call-1',
        isError: true,
        output: 'failed',
        type: 'tool-result',
      },
    ],
    role: 'user',
  },
  { content: 'a note', role: 'system' },
]

const note = (text: string, extra: Pick<NewEntry, 'causedBy' | 'id' | 'key'> = {}): NewEntry => ({
  ...extra,
  data: { text } as never,
  kind: 'note' as never,
})

type JournalConformanceRunner = Pick<typeof import('vitest'), 'describe' | 'expect' | 'it'>

export const registerJournalConformance = (runner: JournalConformanceRunner, name: string, create: () => Journal | Promise<Journal>): void => {
  const { describe, expect, it } = runner

  describe(`${name} entries`, () => {
    it('starts empty and keeps messages in commit order', async () => {
      const journal = await create()
      expect(await journal.query()).toEqual([])

      await journal.commit([
        {
          data: { content: 'first', role: 'user' },
          kind: 'message',
        },
        {
          data: { content: 'second', role: 'user' },
          kind: 'message',
        },
      ])
      await journal.commit([
        {
          data: { content: 'third', role: 'user' },
          kind: 'message',
        },
      ])
      await journal.commit([])

      expect((await journal.query({
        kinds: ['message'],
      })).map(entry => entry.data)).toEqual([
        { content: 'first', role: 'user' },
        { content: 'second', role: 'user' },
        { content: 'third', role: 'user' },
      ])
    })

    it('keeps every part of a message', async () => {
      const journal = await create()
      await journal.commit(detailed.map(data => ({ data, kind: 'message' as const })))

      expect((await journal.query({
        kinds: ['message'],
      })).map(entry => entry.data)).toEqual(detailed)
    })

    it('stores all of a message batch or none of it', async () => {
      const journal = await create()
      await journal.commit([
        {
          data: { content: 'kept', role: 'user' },
          kind: 'message',
        },
      ])

      await expect(journal.commit([
        {
          data: { content: 'lost', role: 'user' },
          kind: 'message',
        },
        {
          data: { content: 1n, role: 'user' } as never,
          kind: 'message',
        },
      ])).rejects.toThrow()

      expect((await journal.query({
        kinds: ['message'],
      })).map(entry => entry.data)).toEqual([
        { content: 'kept', role: 'user' },
      ])
    })

    it('does not share message objects with its caller', async () => {
      const journal = await create()
      const message = {
        content: [
          { text: 'original', type: 'text' as const },
        ],
        role: 'user' as const,
      }

      await journal.commit([
        { data: message, kind: 'message' },
      ])
      message.content[0].text = 'changed after commit'
      const [read] = await journal.query({
        kinds: ['message'],
      })
      if (read.kind === 'message')
        read.data.content = 'changed after query'

      expect((await journal.query({
        kinds: ['message'],
      })).map(entry => entry.data)).toEqual([
        {
          content: [
            { text: 'original', type: 'text' },
          ],
          role: 'user',
        },
      ])
    })

    it('skips a repeated key, keeping the rest of the batch', async () => {
      const journal = await create()

      const first = await journal.commit([
        note('a', { key: 'k1' }),
      ])
      const second = await journal.commit([
        note('again', { key: 'k1' }),
        note('b', { key: 'k2' }),
      ])

      expect(first.map(entry => entry.data)).toEqual([
        { text: 'a' },
      ])
      expect(second.map(entry => entry.data)).toEqual([
        { text: 'b' },
      ])
      expect((await journal.query()).map(entry => entry.data)).toEqual([
        { text: 'a' },
        { text: 'b' },
      ])
    })

    it('stores an id the caller chose', async () => {
      const journal = await create()
      const [entry] = await journal.commit([
        note('a', { id: 'wake-1' }),
      ])

      expect(entry.id).toEqual('wake-1')
      expect((await journal.query()).map(stored => stored.id)).toEqual(['wake-1'])
    })

    it('replaces one entry\'s data and keeps its envelope', async () => {
      const journal = await create()
      const [stored] = await journal.commit([
        note('a secret'),
      ])

      await journal.erase(stored.id, { text: '' })

      expect(await journal.query()).toEqual([
        {
          ...stored,
          data: { text: '' },
        },
      ])
    })

    it('stores all of a batch or none of it', async () => {
      const journal = await create()

      await expect(journal.commit([
        note('lost'),
        { data: 1n as never, kind: 'note' as never },
      ])).rejects.toThrow()

      expect(await journal.query()).toEqual([])
    })

    it('keeps a kind it has not been told about apart from messages', async () => {
      const journal = await create()

      await journal.commit([
        note('a'),
      ])
      await journal.commit([
        {
          data: { content: 'b', role: 'user' },
          kind: 'message',
        },
      ])
      expect((await journal.query({
        kinds: ['message'],
      })).map(entry => entry.data)).toEqual([
        { content: 'b', role: 'user' },
      ])
    })

    it('reads by range, kind, id, cause, limit and order', async () => {
      const journal = await create()
      const [a, b] = await journal.commit([
        note('a'),
        note('b'),
      ])
      const [c] = await journal.commit([
        note('c', {
          causedBy: [a.id],
        }),
      ])
      await journal.commit([
        {
          data: { content: 'd', role: 'user' },
          kind: 'message',
        },
      ])

      const texts = async (...args: Parameters<Journal['query']>): Promise<string[]> => (await journal.query(...args)).map(entry => entry.kind === 'message'
        ? 'message'
        : (entry.data as unknown as { text: string }).text)

      expect(await texts({
        afterSeq: a.seq,
        kinds: ['note' as never],
      })).toEqual(['b', 'c'])
      expect(await texts({ beforeSeq: c.seq, limit: 1, order: 'desc' })).toEqual(['b'])
      expect(await texts({ afterSeq: a.seq, beforeSeq: c.seq })).toEqual(['b'])
      expect(await texts({ limit: 1 })).toEqual(['a'])
      expect(await texts({ limit: 1, order: 'desc' })).toEqual(['message'])
      expect(await texts({
        ids: [b.id],
      })).toEqual(['b'])
      expect(await texts({ hasCause: true })).toEqual(['c'])
      expect(c.causedBy).toEqual([a.id])
      expect(a.causedBy).toBeUndefined()
    })
  })
}
