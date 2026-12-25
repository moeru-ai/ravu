import type { Entry, Journal } from '@ravu/journal'
import type { Message } from '@xsai/text'

import type { Reply } from '../../src/testing'

import { createSqliteJournal } from '@ravu/journal/sqlite'
import { HttpError } from '@xsai/text'
import { expect, it, vi } from 'vitest'

import { createLoop } from '../../src/loop/create-loop'
import { say, scripted, stream, user } from '../../src/testing'
import { testAttachments } from '../fixtures/attachments'

const CARD = 'You are a test character.'
const WINDOW = 30_000

const padded = (index: number): string => `${index}:`.padEnd(8_000, 'x')

const entriesOf = async (journal: Journal, kind: 'compaction' | 'message'): Promise<Entry[]> => journal.query({
  kinds: [kind],
})

const ended = async (journal: Journal, count: number): Promise<Entry<'turn'>[]> => {
  await vi.waitFor(async () => {
    const turns = (await journal.query({
      kinds: ['turn'],
    }))
    expect(turns.filter(entry => entry.data.phase === 'end')).toHaveLength(count)
  }, { timeout: 5_000 })
  return journal.query({
    kinds: ['turn'],
  })
}

it('compacts over the window, and rebuilds the request from the summary, the card and the kept tail', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const { inputs, model } = scripted(say('the summary'), say('one'), say('two'))
  const seeded = Array.from({ length: 13 }, (_, index) => user(padded(index)))
  const loop = createLoop({
    attachments: testAttachments(),
    contextWindow: WINDOW,
    instructions: CARD,
    journal,
    model,
  })
  await loop.start()
  await loop.ravu.commit(seeded.map(content => ({
    data: content,
    kind: 'message' as const,
  })))
  await loop.ravu.commit([
    {
      data: { text: 'go' },
      kind: 'event',
    },
  ])
  await ended(journal, 1)

  expect(inputs[1].slice(1, 3)).toEqual([
    { content: '<summary>\nthe summary\n</summary>', role: 'user' },
    { content: `<card>\n${CARD}\n</card>`, role: 'user' },
  ])
  const kept = inputs[1].slice(3, -1)
  expect(kept[0]).toEqual(seeded[6])
  expect(kept.at(-1)).toEqual(seeded[12])
  expect(inputs[1].at(-1)?.content).toContain('>go</system>')

  const [compaction] = await entriesOf(journal, 'compaction') as Entry<'compaction'>[]
  expect(compaction.data).toEqual({
    firstKeptSeq: 7,
    summary: 'the summary',
  })
  await loop.ravu.commit([
    {
      data: { text: 'again' },
      kind: 'event',
    },
  ])
  await ended(journal, 2)

  expect(inputs[2].slice(0, inputs[1].length)).toEqual(inputs[1])
  await loop.stop()
  await journal.close()
})

it('reads only from the last boundary after a restart', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const seeded = Array.from({ length: 13 }, (_, index) => user(padded(index)))
  const thinking = () => stream({
    content: [
      {
        content: [
          { text: 'thinking', type: 'text' },
        ],
        type: 'reasoning',
      },
      { text: 'two', type: 'text' },
    ],
    role: 'assistant',
  }, 'stop')
  const first = scripted(say('the summary'), say('one'), thinking)
  const loop = createLoop({
    attachments: testAttachments(),
    contextWindow: WINDOW,
    instructions: CARD,
    journal,
    model: first.model,
  })
  await loop.start()
  await loop.ravu.commit(seeded.map(content => ({
    data: content,
    kind: 'message' as const,
  })))
  for (const [index, text] of ['go', 'again'].entries()) {
    await loop.ravu.commit([
      {
        data: { text },
        kind: 'event',
      },
    ])
    await ended(journal, index + 1)
  }
  const before = first.inputs.at(-1)!
  await loop.stop()

  const restarted = scripted(say('three'))
  const again = createLoop({
    attachments: testAttachments(),
    contextWindow: WINDOW,
    instructions: CARD,
    journal,
    model: restarted.model,
  })
  await again.start()
  await again.ravu.commit([
    {
      data: { text: 'after restart' },
      kind: 'event',
    },
  ])
  await ended(journal, 3)

  expect(restarted.inputs[0].slice(0, before.length)).toEqual(before)
  expect(JSON.stringify(restarted.inputs[0])).toContain('thinking')
  expect(JSON.stringify(restarted.inputs[0])).not.toContain(padded(0))
  expect(JSON.stringify(restarted.inputs[0])).toContain(padded(12))
  expect(restarted.inputs[0][1]).toEqual({ content: '<summary>\nthe summary\n</summary>', role: 'user' })
  await again.stop()
  await journal.close()
})

it('keeps a tool call and its result in one summary request', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const filler = 'x'.repeat(8_000)
  const seeded: Message[] = [
    {
      content: [
        {
          arguments: '{}',
          callId: 'call-1',
          name: 'look',
          type: 'tool-call',
        },
        { text: filler, type: 'text' },
      ],
      role: 'assistant',
    },
    {
      content: [
        { callId: 'call-1', output: filler, type: 'tool-result' },
      ],
      role: 'user',
    },
    user(`1${filler}`),
    user(`2${filler}`),
    user(`3${filler}`),
  ]
  const { inputs, model } = scripted(say('part 1'), say('part 2'), say('part 3'), say('one'))
  const loop = createLoop({
    attachments: testAttachments(),
    contextWindow: 4_000,
    instructions: CARD,
    journal,
    model,
  })
  await loop.start()
  await loop.ravu.commit(seeded.map(content => ({
    data: content,
    kind: 'message' as const,
  })))
  await loop.ravu.commit([
    {
      data: { text: 'go' },
      kind: 'event',
    },
  ])
  await ended(journal, 1)

  expect(inputs[0].at(-2)?.role).toBe('user')
  expect(JSON.stringify(inputs[0])).toContain('call-1')
  expect(JSON.stringify(inputs[0])).toContain('tool-result')
  await loop.stop()
  await journal.close()
})

it('counts images, so a context of photos still compacts', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const attachments = testAttachments()
  const ids = ['a', 'b', 'c'].map(name => attachments.put(new TextEncoder().encode(name), 'image/png').id)
  const { inputs, model } = scripted(say('the summary'), say('one'))
  const photo = (data: string) => ({
    content: [
      { data, type: 'image' as const },
    ],
    role: 'user' as const,
  })
  const loop = createLoop({
    attachments,
    contextWindow: 4_000,
    instructions: CARD,
    journal,
    model,
  })
  await loop.start()
  await loop.ravu.commit(ids.map(id => ({
    data: photo(`attachment:${id}`),
    kind: 'message' as const,
  })))
  await loop.ravu.commit([
    {
      data: { text: 'go' },
      kind: 'event',
    },
  ])
  await ended(journal, 1)

  const [compaction] = await entriesOf(journal, 'compaction') as Entry<'compaction'>[]
  expect(compaction.data.firstKeptSeq).toBe(3)
  expect(compaction.data.summary).toBe('the summary')
  expect(inputs[0].slice(1, 3)).toEqual([
    photo(attachments.dataUrl(ids[0])),
    photo(attachments.dataUrl(ids[1])),
  ])
  expect(inputs[1].slice(3, -1)).toEqual([
    photo(attachments.dataUrl(ids[2])),
  ])
  expect(inputs[1].at(-1)?.content).toContain('>go</system>')
  await loop.stop()
  await journal.close()
})

it('compacts when the provider reports more input tokens than the text suggests', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const heavy = (): ReturnType<Reply> => new ReadableStream({
    start: (controller) => {
      controller.enqueue({
        message: {
          content: [
            { text: 'one', type: 'text' },
          ],
          role: 'assistant',
        },
        reason: 'stop',
        status: 'completed',
        type: 'step.end',
        usage: { inputTokens: 27_000, outputTokens: 10, totalTokens: 27_010 },
      })
      controller.close()
    },
  })
  const { inputs, model } = scripted(heavy, say('the summary'), say('two'))
  const loop = createLoop({
    attachments: testAttachments(),
    contextWindow: WINDOW,
    instructions: CARD,
    journal,
    model,
  })
  await loop.start()
  await loop.ravu.commit(Array.from({ length: 6 }, (_, index) => ({
    data: user(padded(index)),
    kind: 'message' as const,
  })))
  for (const [index, text] of ['go', 'again'].entries()) {
    await loop.ravu.commit([
      {
        data: { text },
        kind: 'event',
      },
    ])
    await ended(journal, index + 1)
  }

  expect(await entriesOf(journal, 'compaction')).toHaveLength(1)
  expect(inputs[2][1]).toEqual({ content: '<summary>\nthe summary\n</summary>', role: 'user' })
  await loop.stop()
  await journal.close()
})

it('compacts once on an overflow error and retries the step', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const replies = [
    () => {
      throw new HttpError({
        body: 'this model\'s context length is 8,000 tokens',
        headers: new Headers(),
        status: 400,
      })
    },
    say('the summary'),
    say('done'),
  ]
  const { inputs, model } = scripted(...replies)
  const loop = createLoop({
    attachments: testAttachments(),
    contextWindow: WINDOW,
    instructions: CARD,
    journal,
    model,
  })
  await loop.start()
  await loop.ravu.commit(Array.from({ length: 13 }, (_, index) => ({
    data: user(padded(index)),
    kind: 'message' as const,
  })))
  await loop.ravu.commit([
    {
      data: { text: 'go' },
      kind: 'event',
    },
  ])
  const turns = await ended(journal, 1)

  expect(inputs).toHaveLength(3)
  expect(inputs[2][1]).toEqual({ content: '<summary>\nthe summary\n</summary>', role: 'user' })
  expect(turns.at(-1)?.data).toMatchObject({ status: 'done' })
  expect(await entriesOf(journal, 'compaction')).toHaveLength(1)
  await loop.stop()
  await journal.close()
})

it('fails the turn when an overflow happens twice, with no wake', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const failure = () => {
    throw new HttpError({
      body: 'this model\'s context length is 8,000 tokens',
      headers: new Headers(),
      status: 400,
    })
  }
  const { inputs, model } = scripted(failure, failure)
  const loop = createLoop({
    attachments: testAttachments(),
    contextWindow: WINDOW,
    instructions: CARD,
    journal,
    model,
  })
  await loop.start()
  await loop.ravu.commit([
    {
      data: user(padded(0)),
      kind: 'message',
    },
    {
      data: { text: 'go' },
      kind: 'event',
    },
  ])
  const turns = await ended(journal, 1)
  await Bun.sleep(100)

  expect(turns.at(-1)?.data).toMatchObject({ status: 'failed' })
  expect(inputs).toHaveLength(2)
  expect(await journal.query({
    kinds: ['turn'],
  })).toHaveLength(2)
  await loop.stop()
  await journal.close()
})
