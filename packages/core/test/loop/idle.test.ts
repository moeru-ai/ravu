import type { Entry } from '@ravu/journal'

import { createSqliteJournal } from '@ravu/journal/sqlite'
import { tool } from '@xsai/text'
import { expect, it, vi } from 'vitest'

import { createLoop } from '../../src/loop/create-loop'
import { call, say, scripted } from '../../src/testing'
import { testAttachments } from '../fixtures/attachments'

const endedTurn = async (journal: ReturnType<typeof createSqliteJournal>): Promise<Entry<'turn'>> => {
  let ended: Entry<'turn'> | undefined
  await vi.waitFor(async () => {
    const turns = await journal.query({
      kinds: ['turn'],
    })
    ended = turns.find(entry => entry.data.phase === 'end')
    expect(ended).toBeDefined()
  }, { timeout: 5_000 })
  return ended!
}

it('ends the turn when she calls idle, after running the other calls of that step', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const sent: string[] = []
  const send = tool({
    execute: () => {
      sent.push('hello')
      return 'sent'
    },
    inputSchema: { type: 'object' },
    name: 'send',
  })
  const { inputs, model } = scripted(call('send', 'idle'), say('never asked'))
  const loop = createLoop({
    attachments: testAttachments(),
    journal,
    model,
    tools: [send],
  })
  await loop.start()
  await loop.ravu.commit([
    {
      data: { text: 'hi' },
      kind: 'event',
    },
  ])

  const turn = await endedTurn(journal)
  await loop.stop()

  expect(sent).toEqual(['hello'])
  expect(inputs).toHaveLength(1)
  expect(turn.data).toMatchObject({ status: 'done' })
})
