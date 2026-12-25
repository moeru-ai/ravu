import type { Entry, Journal } from '@ravu/journal'

import { createSqliteJournal } from '@ravu/journal/sqlite'
import { maxSteps, tool } from '@xsai/text'
import { expect, it, vi } from 'vitest'

import { createLoop } from '../../src/loop/create-loop'
import { call, say, scripted, user } from '../../src/testing'
import { testAttachments } from '../fixtures/attachments'

const contextText = (name: string, text: string): string => `<context source="${name}">\n${text}\n</context>`

const turns = async (journal: Journal, count: number): Promise<Entry<'turn'>[]> => {
  await vi.waitFor(async () => {
    const ended = (await journal.query({
      kinds: ['turn'],
    }))
    expect(ended.filter(entry => entry.data.phase === 'end')).toHaveLength(count)
  }, { timeout: 5_000 })
  return journal.query({
    kinds: ['turn'],
  })
}

it('runs a turn through a tool and keeps context as a projection of messages', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const echo = tool({
    execute: () => 'echoed',
    inputSchema: { type: 'object' },
    name: 'echo',
  })
  const { inputs, model } = scripted(call('echo'), say('done'))
  const loop = createLoop({
    attachments: testAttachments(),
    journal,
    model,
    tools: [echo],
  })
  await loop.start()

  await loop.ravu.commit([
    {
      data: { capability: 'test', text: 'hi' },
      kind: 'event',
    },
  ])
  await turns(journal, 1)

  expect(inputs[1].slice(0, inputs[0].length)).toEqual(inputs[0])
  expect(inputs[1].at(-1)).toEqual({
    content: [
      { callId: 'echo-1', output: 'echoed', type: 'tool-result' },
    ],
    role: 'user',
  })
  const stored = (await journal.query({
    kinds: ['message'],
  }))
  expect(stored.map(entry => entry.data.role)).toEqual([
    'user',
    'assistant',
    'user',
    'assistant',
  ])
  expect(stored[0].data.content).toContain('<event source="test"')
  await loop.stop()
  await journal.close()
})

it('appends plugin context only when it changes, in name order', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  let text = 'first'
  const { inputs, model } = scripted(say('one'), say('two'), say('three'))
  const loop = createLoop({
    attachments: testAttachments(),
    journal,
    model,
    plugins: [
      {
        context: () => text,
        name: 'mind',
      },
      {
        context: () => 'steady',
        name: 'alpha',
      },
    ],
  })
  await loop.start()

  await loop.ravu.commit([
    {
      data: { text: 'one' },
      kind: 'event',
    },
  ])
  await turns(journal, 1)
  text = 'second'
  await loop.ravu.commit([
    {
      data: { text: 'two' },
      kind: 'event',
    },
  ])
  await turns(journal, 2)

  expect(inputs[0].slice(1)).toEqual([
    user(contextText('alpha', 'steady')),
    user(contextText('mind', 'first')),
  ])
  expect(inputs[1].slice(0, inputs[0].length)).toEqual(inputs[0])
  expect(inputs[1].at(-1)).toEqual(user(contextText('mind', 'second')))
  await loop.stop()
  await journal.close()
})

it('sorts tools by name and fails a turn when two plugins claim one', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const declared = (name: string) => ({
    inputSchema: {
      schema: { type: 'object' as const },
    },
    name,
  })
  const { model, options } = scripted(say('never'))
  const loop = createLoop({
    attachments: testAttachments(),
    journal,
    model,
    plugins: [
      {
        name: 'b',
        tools: () => [
          declared('shared'),
        ],
      },
      {
        name: 'a',
        tools: () => [
          declared('shared'),
        ],
      },
    ],
  })
  await loop.start()
  await loop.ravu.commit([
    {
      data: { text: 'go' },
      kind: 'event',
    },
  ])
  const ended = await turns(journal, 1)

  expect(options).toHaveLength(0)
  const last = ended.at(-1)?.data
  expect(last).toMatchObject({ status: 'failed' })
  expect(last !== undefined && 'error' in last
    ? last.error
    : undefined).toContain('declared by both')
  await loop.stop()
  await journal.close()
})

it('dispatches streaming events to on without storing them', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const model: import('@xsai/text').LanguageModel = () => new ReadableStream({
    start: (controller) => {
      controller.enqueue({ delta: 'do', index: 0, type: 'text.delta' })
      controller.enqueue({ delta: 'ne', index: 0, type: 'text.delta' })
      controller.enqueue({
        message: { content: 'done', role: 'assistant' },
        reason: 'stop',
        status: 'completed',
        type: 'step.end',
      })
      controller.close()
    },
  })
  const loop = createLoop({
    attachments: testAttachments(),
    journal,
    model,
  })
  await loop.start()
  const deltas: string[] = []
  loop.ravu.on('text.delta', (event) => {
    deltas.push(event.delta)
  })

  await loop.ravu.commit([
    {
      data: { text: 'go' },
      kind: 'event',
    },
  ])
  await turns(journal, 1)

  expect(deltas.length).toBeGreaterThan(0)
  const kinds = (await journal.query()).map(entry => entry.kind)
  expect(kinds).not.toContain('text.delta')
  await loop.stop()
  await journal.close()
})

it('dispatches a commit only after it is written, and a throwing handler does not fail it', async () => {
  const inner = createSqliteJournal({ path: ':memory:' })
  const calls: string[] = []
  const journal: Journal = {
    ...inner,
    commit: async (entries) => {
      const stored = await inner.commit(entries)
      calls.push(`write:${stored.length}`)
      return stored
    },
  }
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const loop = createLoop({
    attachments: testAttachments(),
    journal,
    model: scripted().model,
  })
  await loop.start()
  loop.ravu.on('turn', () => {
    calls.push('handler')
    throw new Error('handler boom')
  })

  await loop.ravu.commit([
    {
      data: { phase: 'start' },
      kind: 'turn',
    },
  ])
  expect(calls).toEqual(['write:1', 'handler'])
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('\'ravu/loop\''), expect.anything())
  warn.mockRestore()
  await loop.stop()
  await inner.close()
})

it('dispatches nothing when the write fails', async () => {
  let dispatched = 0
  const journal: Journal = {
    close: async () => {},
    commit: async () => {
      throw new Error('the disk is full')
    },
    erase: async () => {},
    query: async () => [],
  }
  const loop = createLoop({
    attachments: testAttachments(),
    journal,
    model: scripted().model,
  })
  loop.ravu.on('turn', () => {
    dispatched += 1
  })
  await expect(loop.ravu.commit([
    {
      data: { phase: 'start' },
      kind: 'turn',
    },
  ])).rejects.toThrow('the disk is full')
  expect(dispatched).toBe(0)
  await loop.stop()
})

it('does not start another turn when a turn reaches the step limit', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const echo = tool({
    execute: () => 'echoed',
    inputSchema: { type: 'object' },
    name: 'echo',
  })
  const { inputs, model } = scripted(call('echo'), call('echo'))
  const loop = createLoop({
    attachments: testAttachments(),
    journal,
    model,
    stopWhen: maxSteps(1),
    tools: [echo],
  })
  await loop.start()

  await loop.ravu.commit([
    {
      data: { text: 'go' },
      kind: 'event',
    },
  ])
  await turns(journal, 1)
  await Bun.sleep(100)

  expect(inputs).toHaveLength(1)
  const ended = (await journal.query({
    kinds: ['turn'],
  }))
  expect(ended.filter(entry => entry.data.phase === 'end')).toHaveLength(1)
  const [notice] = (await journal.query({
    kinds: ['message'],
    limit: 1,
    order: 'desc',
  }))
  expect(notice.data).toMatchObject({ role: 'user' })
  expect(notice.data.content).toContain('step limit')
  await loop.stop()
  await journal.close()
})

it('answers unanswered tool calls before committing the step-limit notice', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const echo = tool({
    execute: () => 'echoed',
    inputSchema: { type: 'object' },
    name: 'echo',
  })
  const { inputs, model } = scripted(call('echo'), say('recovered'))
  const loop = createLoop({
    attachments: testAttachments(),
    journal,
    model,
    stopWhen: maxSteps(1),
    tools: [echo],
  })
  await loop.start()

  await loop.ravu.commit([
    {
      data: { text: 'first' },
      kind: 'event',
    },
  ])
  await turns(journal, 1)

  await loop.ravu.commit([
    {
      data: { text: 'second' },
      kind: 'event',
    },
  ])
  await turns(journal, 2)

  const secondInput = inputs[1]
  const assistantIndex = secondInput.findIndex(message => message.role === 'assistant')
  const resultIndex = secondInput.findIndex(message =>
    typeof message.content !== 'string' && message.content.some(part => part.type === 'tool-result'),
  )
  const noticeIndex = secondInput.findIndex(message =>
    typeof message.content === 'string' && message.content.includes('step limit'),
  )
  expect(assistantIndex).toBeGreaterThan(-1)
  expect(resultIndex).toBe(assistantIndex + 1)
  expect(noticeIndex).toBeGreaterThan(resultIndex)
  await loop.stop()
  await journal.close()
})

it('wakes on an event entry and not for an event the journal skipped', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const { inputs, model } = scripted(say('done'))
  const loop = createLoop({
    attachments: testAttachments(),
    journal,
    model,
  })
  await loop.start()

  await loop.ravu.commit([
    {
      data: { text: 'one' },
      key: 'same',
      kind: 'event',
    },
  ])
  await turns(journal, 1)
  await loop.ravu.commit([
    {
      data: { text: 'again' },
      key: 'same',
      kind: 'event',
    },
  ])
  await Bun.sleep(100)

  expect(inputs).toHaveLength(1)
  await loop.stop()
  await journal.close()
})
