import type { Journal } from '@ravu/journal'
import type { LanguageModel, TextEvent, Tool } from '@xsai/text'

import type { RavuHost } from '../src'

import { createSqliteJournal } from '@ravu/journal/sqlite'
import { maxSteps, tool } from '@xsai/text'
import { expect, it, vi } from 'vitest'

import { createRavuHost, SPEECH_RULE } from '../src'

const inputSchema = { type: 'object' } as const

const hostFor = (journal: Journal, model: LanguageModel, extra: { instructions?: string, tools?: readonly Tool[] } = {}): RavuHost => createRavuHost({
  character: 'A card.',
  home: '/tmp',
  instructions: extra.instructions ?? `A card.\n\n${SPEECH_RULE}`,
  journal,
  model,
  stopWhen: maxSteps(4),
  timeZone: 'UTC',
  tools: extra.tools,
})

const assistant = (content: string): ReadableStream<TextEvent> => new ReadableStream<TextEvent>({
  start: (controller) => {
    controller.enqueue({
      message: { content, role: 'assistant' },
      reason: 'stop',
      status: 'completed',
      type: 'step.end',
    })
    controller.close()
  },
})

it('sends a changed tool description after a restart', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const seen: (string | undefined)[][] = []
  const model: LanguageModel = (options) => {
    seen.push(options.tools?.filter(({ name }) => name === 'act').map(({ description }) => description) ?? [])
    return assistant('')
  }
  const create = async (description: string): Promise<RavuHost> => {
    const host = hostFor(journal, model)
    await host.add('world', ({ provide }) => {
      provide('world', {
        build: () => ({
          name: 'world',
          tools: () => [
            tool({
              description,
              execute: () => 'done',
              inputSchema,
              name: 'act',
            }),
          ],
        }),
        dependsOn: {},
      })
    })
    await host.start()
    return host
  }

  const first = await create('The first description.')
  await first.ravu.commit([
    {
      data: { text: 'one' },
      kind: 'event',
    },
  ])
  await vi.waitFor(() => expect(seen).toHaveLength(1))
  await first.idle()
  await first.stop()

  const second = await create('A changed description.')
  await second.ravu.commit([
    {
      data: { text: 'two' },
      kind: 'event',
    },
  ])
  await vi.waitFor(() => expect(seen).toHaveLength(2))
  await second.idle()

  expect(seen).toEqual([
    ['The first description.'],
    ['A changed description.'],
  ])
  await second.stop()
  await journal.close()
})

it('does not wake her for an event it has already stored', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  let calls = 0
  const model: LanguageModel = () => {
    calls += 1
    return assistant('')
  }
  const host = hostFor(journal, model)
  await host.start()

  await host.ravu.commit([
    {
      data: { text: 'one' },
      key: 'telegram:1',
      kind: 'event',
    },
  ])
  await host.idle()
  await host.ravu.commit([
    {
      data: { text: 'one again' },
      key: 'telegram:1',
      kind: 'event',
    },
  ])
  await host.idle()

  expect(calls).toBe(1)
  expect(await journal.query({
    kinds: ['turn'],
  })).toHaveLength(2)
  await host.stop()
  await journal.close()
})

it('commits the step before the tool runs and the turn end before idle and the next turn', async () => {
  const sqlite = createSqliteJournal({ path: ':memory:' })
  const marks: string[] = []
  const journal: Journal = {
    ...sqlite,
    commit: async (added) => {
      await Bun.sleep(30)
      const stored = await sqlite.commit(added)
      marks.push(...stored.map(entry => entry.kind))
      return stored
    },
  }
  let calls = 0
  const model: LanguageModel = () => {
    calls += 1
    const callsAct = calls === 1
    return callsAct
      ? new ReadableStream<TextEvent>({
          start: (controller) => {
            controller.enqueue({
              message: {
                content: [
                  {
                    arguments: '{}',
                    callId: 'act-1',
                    name: 'act',
                    type: 'tool-call',
                  },
                ],
                role: 'assistant',
              },
              reason: 'tool_calls',
              status: 'completed',
              type: 'step.end',
            })
            controller.close()
          },
        })
      : assistant('')
  }
  const host = hostFor(journal, model, {
    tools: [
      tool({
        execute: () => {
          marks.push('tool')
          return 'acted'
        },
        inputSchema,
        name: 'act',
      }),
    ],
  })
  await host.start()

  await host.ravu.commit([
    {
      data: { text: 'go' },
      kind: 'event',
    },
  ])
  await host.idle()

  expect(marks).toEqual([
    'event',
    'turn',
    'message',
    'message',
    'step',
    'tool',
    'message',
    'message',
    'step',
    'turn',
  ])

  await host.ravu.commit([
    {
      data: { text: 'again' },
      kind: 'event',
    },
  ])
  await host.idle()

  expect(marks).toEqual([
    'event',
    'turn',
    'message',
    'message',
    'step',
    'tool',
    'message',
    'message',
    'step',
    'turn',
    'event',
    'turn',
    'message',
    'message',
    'step',
    'turn',
  ])
  await host.stop()
  await sqlite.close()
})

it('ends a turn on plain text without writing a system event', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const host = hostFor(journal, () => assistant('thinking out loud'))
  await host.start()

  await host.ravu.commit([
    {
      data: { capability: 'test', text: 'hello' },
      kind: 'event',
    },
  ])
  await host.idle()

  const feedback = ((await journal.query({
    kinds: ['event'],
  }))).filter(entry => entry.data.capability === undefined)
  expect(feedback).toHaveLength(0)
  await host.stop()
  await journal.close()
})

it('sends and stores the card followed by the speech rule', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  let instructions: string | undefined
  const model: LanguageModel = (options) => {
    instructions = typeof options.input === 'string'
      ? undefined
      : options.input.find(message => message.role === 'system')?.content as string | undefined
    return assistant('')
  }
  const host = hostFor(journal, model)
  await host.start()
  await host.ravu.commit([
    {
      data: { text: 'hello' },
      kind: 'event',
    },
  ])
  await host.idle()

  const expected = 'A card.\n\nPlain text reaches no one. To say something, call a tool that sends it, once. When you are done, or have nothing to do or say, call `idle` to end your turn, without sending anything more. Before work that takes many steps, first tell the person waiting, in one line, what you are about to do. Not every message needs an answer: when one only closes what was already said, such as a goodnight that answers yours, let the talk end there, or react to it, unless you have something new to say.'
  expect(instructions).toBe(expected)
  await host.stop()
  await journal.close()
})

it('commits delivered events together with their causes and retries a failed delivery', async () => {
  const inner = createSqliteJournal({ path: ':memory:' })
  const events = await inner.commit([
    {
      data: { text: 'one' },
      kind: 'event',
    },
    {
      data: { text: 'two' },
      kind: 'event',
    },
  ])
  const batches: string[][] = []
  let fail = true
  const journal: Journal = {
    ...inner,
    commit: async (entries) => {
      if (entries.some(entry => entry.kind === 'message' && entry.causedBy != null)) {
        batches.push(entries.map(entry => entry.causedBy?.[0] ?? ''))
        if (fail) {
          fail = false
          throw new Error('delivery failed')
        }
      }
      return inner.commit(entries)
    },
  }
  const inputs: unknown[] = []
  const model: LanguageModel = (options) => {
    inputs.push(options.input)
    return assistant('done')
  }
  const host = hostFor(journal, model)
  await host.start()
  await host.idle()
  expect(inputs).toHaveLength(0)
  expect(await inner.query({
    kinds: ['message'],
  })).toEqual([])

  host.wake()
  await host.idle()
  expect(batches).toEqual([
    [events[0].id, events[1].id],
    [events[0].id, events[1].id],
  ])
  const messages = await inner.query({
    hasCause: true,
    kinds: ['message'],
  })
  expect(messages.map(entry => entry.causedBy)).toEqual([
    [events[0].id],
    [events[1].id],
  ])
  expect(inputs).toHaveLength(1)
  host.wake()
  await host.idle()
  expect(inputs).toHaveLength(1)
  await host.stop()
  await inner.close()
})
