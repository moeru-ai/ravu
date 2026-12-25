import type { AssistantMessage, LanguageModel, Message, TextEvent } from '@xsai/text'

import { createSqliteJournal } from '@ravu/journal/sqlite'
import { tool } from '@xsai/text'
import { expect, it } from 'vitest'

import { createLoop } from '../../src/loop/create-loop'
import { testAttachments } from '../fixtures/attachments'

const inputSchema = { type: 'object' } as const

const streamOf = (message: AssistantMessage, reason: 'stop' | 'tool-calls' = 'stop'): ReadableStream<TextEvent> => new ReadableStream<TextEvent>({
  start: (controller) => {
    controller.enqueue({
      message,
      reason,
      status: 'completed',
      type: 'step.end',
    })
    controller.close()
  },
})

const sendTool = (sent: string[]) => tool({
  description: 'Send a message',
  execute: () => {
    sent.push('sent')
    return 'sent'
  },
  inputSchema,
  name: 'simchat__send',
})

it('retries once ephemerally when plain text is emitted with a speech tool, without polluting the journal', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const seenInputs: Message[][] = []
  const sent: string[] = []
  let call = 0

  const model: LanguageModel = (options) => {
    if (Array.isArray(options.input))
      seenInputs.push([...options.input])
    call += 1
    if (call === 1)
      return streamOf({ content: 'I will reply plainly by mistake', role: 'assistant' })
    if (call === 2) {
      return streamOf({
        content: [
          {
            arguments: '{}',
            callId: 'call-1',
            name: 'simchat__send',
            type: 'tool-call',
          },
        ],
        role: 'assistant',
      }, 'tool-calls')
    }
    return streamOf({
      content: [
        {
          arguments: '{}',
          callId: 'call-2',
          name: 'idle',
          type: 'tool-call',
        },
      ],
      role: 'assistant',
    }, 'tool-calls')
  }

  const loop = createLoop({
    attachments: testAttachments(),
    journal,
    model,
    tools: [
      sendTool(sent),
    ],
  })
  await loop.start()
  await loop.ravu.commit([
    {
      data: { text: 'hello' },
      kind: 'event',
    },
  ])
  await loop.idle()

  expect(sent).toEqual(['sent'])
  expect(seenInputs).toHaveLength(3)
  expect(seenInputs[1].at(-2)).toEqual({ content: 'I will reply plainly by mistake', role: 'assistant' })
  expect(String(seenInputs[1].at(-1)?.content)).toContain('Plain text reaches no one')
  expect(JSON.stringify(seenInputs[2])).not.toContain('I will reply plainly by mistake')
  expect(JSON.stringify(seenInputs[2])).not.toContain('Plain text reaches no one')

  const stored = await journal.query({
    kinds: ['message'],
  })
  expect(JSON.stringify(stored)).not.toContain('I will reply plainly by mistake')
  expect(JSON.stringify(stored)).not.toContain('Plain text reaches no one')

  await loop.stop()
  await journal.close()
})

it('drops trailing plain text after a tool call without retrying to avoid duplicate sends', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const sent: string[] = []
  let call = 0

  const model: LanguageModel = () => {
    call += 1
    if (call === 1) {
      return streamOf({
        content: [
          {
            arguments: '{}',
            callId: 'call-1',
            name: 'simchat__send',
            type: 'tool-call',
          },
        ],
        role: 'assistant',
      }, 'tool-calls')
    }
    return streamOf({ content: 'done talking to myself', role: 'assistant' })
  }

  const loop = createLoop({
    attachments: testAttachments(),
    journal,
    model,
    tools: [
      sendTool(sent),
    ],
  })
  await loop.start()
  await loop.ravu.commit([
    {
      data: { text: 'hello' },
      kind: 'event',
    },
  ])
  await loop.idle()

  expect(call).toBe(2)
  expect(sent).toEqual(['sent'])
  const stored = await journal.query({
    kinds: ['message'],
  })
  expect(JSON.stringify(stored)).not.toContain('done talking to myself')

  await loop.stop()
  await journal.close()
})

it('stops after one retry when the model keeps emitting plain text', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const sent: string[] = []
  let calls = 0

  const model: LanguageModel = () => {
    calls += 1
    return streamOf({ content: `plain-${calls}`, role: 'assistant' })
  }

  const loop = createLoop({
    attachments: testAttachments(),
    journal,
    model,
    tools: [
      sendTool(sent),
    ],
  })
  await loop.start()
  await loop.ravu.commit([
    {
      data: { text: 'hello' },
      kind: 'event',
    },
  ])
  await loop.idle()

  expect(calls).toBe(2)
  expect(sent).toEqual([])
  const stored = await journal.query({
    kinds: ['message'],
  })
  expect(JSON.stringify(stored)).not.toContain('plain-1')
  expect(JSON.stringify(stored)).not.toContain('plain-2')

  await loop.stop()
  await journal.close()
})
