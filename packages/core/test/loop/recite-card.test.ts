import type { Message } from '@xsai/text'

import { createSqliteJournal } from '@ravu/journal/sqlite'
import { tool } from '@xsai/text'
import { expect, it, vi } from 'vitest'

import { createLoop } from '../../src/loop/create-loop'
import { call, say, scripted, user } from '../../src/testing'
import { testAttachments } from '../fixtures/attachments'

const CARD = 'You are a test character.'
const RECITED = `<card>\n${CARD}\n</card>`

const recitals = (messages: readonly Message[]): number => messages.filter(message => message.content === RECITED).length

const runTurn = async (loop: ReturnType<typeof createLoop>, journal: ReturnType<typeof createSqliteJournal>, ended: number): Promise<void> => {
  await loop.ravu.commit([
    {
      data: { text: 'go' },
      kind: 'event',
    },
  ])
  await vi.waitFor(async () => {
    const turns = await journal.query({
      kinds: ['turn'],
    })
    expect(turns.filter(entry => entry.data.phase === 'end')).toHaveLength(ended)
  }, { timeout: 5_000 })
}

it('recites the card near the end once the chat has grown far past it, and not again right after', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const { inputs, model } = scripted(say('one'), say('two'))
  const loop = createLoop({
    attachments: testAttachments(),
    instructions: CARD,
    journal,
    model,
  })
  await loop.start()
  await loop.ravu.commit(Array.from({ length: 7 }, (_, index) => ({
    data: user(`${index}:`.padEnd(8_000, 'x')),
    kind: 'message' as const,
  })))

  await runTurn(loop, journal, 1)
  await runTurn(loop, journal, 2)
  await loop.stop()

  expect(recitals(inputs[0])).toBe(1)
  expect(inputs[0].findIndex(message => message.content === RECITED)).toBeGreaterThan(6)
  expect(recitals(inputs[1])).toBe(1)
})

it('does not recite the card in a short chat', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const { inputs, model } = scripted(say('one'))
  const loop = createLoop({
    attachments: testAttachments(),
    instructions: CARD,
    journal,
    model,
  })
  await loop.start()

  await runTurn(loop, journal, 1)
  await loop.stop()

  expect(recitals(inputs[0])).toBe(0)
})

it('counts from the card that compaction places, not from the tail it keeps', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const { inputs, model } = scripted(say('the summary'), say('one'))
  const loop = createLoop({
    attachments: testAttachments(),
    contextWindow: 30_000,
    instructions: CARD,
    journal,
    model,
  })
  await loop.start()
  await loop.ravu.commit(Array.from({ length: 13 }, (_, index) => ({
    data: user(`${index}:`.padEnd(8_000, 'x')),
    kind: 'message' as const,
  })))

  await runTurn(loop, journal, 1)
  await loop.stop()

  expect(inputs[1][1].content).toContain('<summary>')
  expect(recitals(inputs[1])).toBe(1)
})

it('waits for the next message instead of reciting the card in the middle of a turn', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const large = tool({
    execute: () => '字'.repeat(15_000),
    inputSchema: { type: 'object' },
    name: 'large',
  })
  const { inputs, model } = scripted(call('large'), say('done'), say('again'))
  const loop = createLoop({
    attachments: testAttachments(),
    instructions: CARD,
    journal,
    model,
    tools: [large],
  })
  await loop.start()

  await runTurn(loop, journal, 1)
  await runTurn(loop, journal, 2)
  await loop.stop()

  expect(recitals(inputs[1])).toBe(0)
  expect(recitals(inputs[2])).toBe(1)
})
