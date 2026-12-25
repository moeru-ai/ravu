import type { AssistantMessage } from '@xsai/text'

import { createSqliteJournal } from '@ravu/journal/sqlite'
import { responses } from '@xsai/text-responses'
import { expect, it, vi } from 'vitest'

import { createLoop } from '../../src/loop/create-loop'
import { say, scripted, stream } from '../../src/testing'
import { testAttachments } from '../fixtures/attachments'

it('stores provider-native items as returned and replays them unchanged', async () => {
  const journal = createSqliteJournal({ path: ':memory:' })
  const answer: AssistantMessage = {
    content: [
      {
        type: 'provider',
        value: {
          id: 'ws_1',
          type: 'web_search_call',
        },
      },
      {
        content: [
          { text: 'ciphertext', type: 'text' },
        ],
        type: 'reasoning',
      },
      { text: 'The news is the news.', type: 'text' },
    ],
    role: 'assistant',
  }
  const { inputs, model } = scripted(
    () => stream(answer, 'stop'),
    say('done'),
  )
  const loop = createLoop({
    attachments: testAttachments(),
    instructions: 'A card.',
    journal,
    model,
  })
  await loop.start()

  for (const text of ['go', 'again']) {
    await loop.ravu.commit([
      {
        data: { text },
        kind: 'event',
      },
    ])
    await vi.waitFor(async () => {
      const ends = (await journal.query({
        kinds: ['turn'],
      })).filter(entry => entry.kind === 'turn' && entry.data.phase === 'end')
      expect(ends).toHaveLength(text === 'go'
        ? 1
        : 2)
    }, { timeout: 5_000 })
  }

  const stored = (await journal.query({
    kinds: ['message'],
  })).filter(entry => entry.kind === 'message' && entry.data.role === 'assistant')
  expect(stored[0].kind === 'message' && stored[0].data).toEqual(answer)
  expect(inputs[1].slice(0, inputs[0].length)).toEqual(inputs[0])
  expect(inputs[1][2]).toEqual(answer)
  await loop.stop()
  await journal.close()
})

it('sends provider-native items back unchanged through the Responses API', async () => {
  const search = {
    action: { query: 'the news', type: 'search' },
    id: 'ws_1',
    status: 'completed',
    type: 'web_search_call',
  }
  const reasoning = {
    encrypted_content: 'ciphertext',
    id: 'rs_1',
    summary: [],
    type: 'reasoning',
  }
  const bodies: { input?: { type: string }[] }[] = []
  const server = Bun.serve({
    fetch: async (request) => {
      bodies.push(await request.json() as { input?: { type: string }[] })
      const output = bodies.length === 1
        ? [
            search,
            reasoning,
            {
              content: [
                { annotations: [], text: 'The news is the news.', type: 'output_text' },
              ],
              id: 'msg_1',
              role: 'assistant',
              type: 'message',
            },
          ]
        : [
            {
              content: [
                { annotations: [], text: 'done', type: 'output_text' },
              ],
              id: 'msg_2',
              role: 'assistant',
              type: 'message',
            },
          ]
      const one = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`
      const stream = one({
        response: { id: 'resp_1', model: 'scripted', status: 'in_progress' },
        type: 'response.created',
      })
      + one({
        response: {
          id: 'resp_1',
          model: 'scripted',
          output,
          status: 'completed',
        },
        type: 'response.completed',
      })
      return new Response(`${stream}data: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      })
    },
    port: 0,
  })
  const journal = createSqliteJournal({ path: ':memory:' })
  const loop = createLoop({
    attachments: testAttachments(),
    instructions: 'A card.',
    journal,
    model: responses({
      apiKey: 'test-key',
      baseURL: new URL('/v1/', server.url).toString(),
      model: 'scripted',
    }),
  })
  await loop.start()
  try {
    for (const [index, text] of ['go', 'again'].entries()) {
      await loop.ravu.commit([
        {
          data: { text },
          kind: 'event',
        },
      ])
      await vi.waitFor(async () => {
        const ends = (await journal.query({
          kinds: ['turn'],
        })).filter(entry => entry.kind === 'turn' && entry.data.phase === 'end')
        expect(ends).toHaveLength(index + 1)
      }, { timeout: 5_000 })
    }

    expect(bodies[1].input).toEqual(expect.arrayContaining([search, reasoning]))
  }
  finally {
    await loop.stop()
    await journal.close()
    await server.stop(true)
  }
})
