import type { LanguageModel, TextEvent } from '@xsai/text'

import { generateText, HttpError, XSAIError } from '@xsai/text'
import { responses } from '@xsai/text-responses'
import { describe, expect, it } from 'vitest'

import { createFallbackModel } from '../src/fallback'

const httpError = (status: number, body = '{"error":{"message":"down"}}', headers: Record<string, string> = {}): HttpError => new HttpError({
  body,
  headers: new Headers(headers),
  status,
})

const failing = (error: unknown): LanguageModel => async () => {
  throw error
}

const answering = (stream: ReadableStream<TextEvent>): LanguageModel => async () => stream

const silent = (): ReadableStream<TextEvent> => new ReadableStream<TextEvent>({
  start: (controller) => {
    controller.close()
  },
})

const failingOnce = (error: unknown): LanguageModel => {
  let first = true
  return async () => {
    if (!first)
      return silent()
    first = false
    throw error
  }
}

const drain = async (stream: ReadableStream<TextEvent>): Promise<void> => {
  const reader = stream.getReader()
  while (!(await reader.read()).done) {
    continue
  }
}

const switching = (main: LanguageModel, backup: LanguageModel) => {
  const switched: { from: string, reason: string, to: string }[] = []
  const calls: string[] = []
  const waits: number[] = []
  const model = createFallbackModel({
    fallbacks: [
      {
        model: async (options) => {
          calls.push('backup')
          return backup(options)
        },
        name: 'backup',
      },
    ],
    main: {
      model: async (options) => {
        calls.push('main')
        return main(options)
      },
      name: 'main',
    },
    onSwitch: async (switchover) => {
      switched.push(switchover)
    },
    sleep: async (milliseconds) => {
      waits.push(milliseconds)
    },
  })
  return { calls, model, switched, waits }
}

describe('the fallback model', () => {
  it('hands the request to the next model and says why it moved', async () => {
    const { calls, model, switched } = switching(failing(httpError(401)), answering(silent()))

    const stream = await model({ input: 'hello' })

    expect(stream).toBeInstanceOf(ReadableStream)
    expect(calls).toEqual(['main', 'backup'])
    expect(switched).toEqual([
      { from: 'main', reason: 'HTTP 401: {"error":{"message":"down"}}', to: 'backup' },
    ])
  })

  it.each([
    [
      'a 429',
      httpError(429),
    ],
    [
      'a 5xx',
      httpError(503),
    ],
    [
      'a network error',
      new XSAIError('network-error', 'request failed', {
        cause: new Error('offline'),
      }),
    ],
  ])('asks the same model once more after %s', async (_case, error) => {
    const { calls, model, switched, waits } = switching(failingOnce(error), answering(silent()))

    const stream = await model({ input: 'hello' })

    expect(stream).toBeInstanceOf(ReadableStream)
    expect(calls).toEqual(['main', 'main'])
    expect(switched).toEqual([])
    expect(waits).toEqual([1000])
  })

  it('falls back at once for a billing 429 instead of retrying it', async () => {
    const { calls, model, switched, waits } = switching(
      failing(httpError(429, '{"error":{"code":"insufficient_quota"}}')),
      answering(silent()),
    )

    await model({ input: 'hello' })

    expect(calls).toEqual(['main', 'backup'])
    expect(switched).toHaveLength(1)
    expect(waits).toEqual([])
  })

  it('passes the request signal to its sleep', async () => {
    let received: AbortSignal | undefined
    const controller = new AbortController()
    const model = createFallbackModel({
      fallbacks: [
        {
          model: answering(silent()),
          name: 'backup',
        },
      ],
      main: {
        model: failingOnce(httpError(429)),
        name: 'main',
      },
      onSwitch: async () => {},
      sleep: async (_milliseconds, signal) => {
        received = signal
      },
    })

    await model({ input: 'hello', signal: controller.signal })

    expect(received).toBe(controller.signal)
  })

  it('moves on when the second ask fails too', async () => {
    const { calls, model, switched, waits } = switching(failing(httpError(503)), answering(silent()))

    await model({ input: 'hello' })

    expect(calls).toEqual(['main', 'main', 'backup'])
    expect(switched).toEqual([
      { from: 'main', reason: 'HTTP 503: {"error":{"message":"down"}}', to: 'backup' },
    ])
    expect(waits).toEqual([1000])
  })

  it('waits what Retry-After says', async () => {
    const { calls, model, waits } = switching(failingOnce(httpError(429, '{"error":{"message":"slow down"}}', { 'retry-after': '3' })), answering(silent()))

    await model({ input: 'hello' })

    expect(calls).toEqual(['main', 'main'])
    expect(waits).toEqual([3000])
  })

  it('waits a second when Retry-After asks for more than ten', async () => {
    const { calls, model, waits } = switching(failingOnce(httpError(429, '{"error":{"message":"slow down"}}', { 'retry-after': '30' })), answering(silent()))

    await model({ input: 'hello' })

    expect(calls).toEqual(['main', 'main'])
    expect(waits).toEqual([1000])
  })

  it.each([
    [
      'a broken key',
      httpError(401),
    ],
    [
      'a forbidden key',
      httpError(403),
    ],
    [
      'a billing failure',
      httpError(402),
    ],
    [
      'a context that is too long',
      httpError(400, '{"error":{"message":"context window exceeded"}}'),
    ],
  ])('moves on at once for %s', async (_case, error) => {
    const { calls, model, switched, waits } = switching(failing(error), answering(silent()))

    await model({ input: 'hello' })

    expect(calls).toEqual(['main', 'backup'])
    expect(switched).toHaveLength(1)
    expect(waits).toEqual([])
  })

  it('skips the model that failed for a minute after a switch', async () => {
    let now = 0
    const calls: string[] = []
    const switched: { from: string, reason: string, to: string }[] = []
    const model = createFallbackModel({
      fallbacks: [
        {
          model: async () => {
            calls.push('backup')
            return silent()
          },
          name: 'backup',
        },
      ],
      main: {
        model: async () => {
          calls.push('main')
          throw httpError(429)
        },
        name: 'main',
      },
      now: () => now,
      onSwitch: async (switchover) => {
        switched.push(switchover)
      },
      sleep: async () => {},
    })

    await model({ input: 'first' })
    await model({ input: 'second' })
    expect(calls).toEqual(['main', 'main', 'backup', 'backup'])
    expect(switched).toEqual([
      { from: 'main', reason: 'HTTP 429: {"error":{"message":"down"}}', to: 'backup' },
      { from: 'main', reason: 'HTTP 429: {"error":{"message":"down"}}', to: 'backup' },
    ])

    now += 60_000
    await model({ input: 'third' })
    expect(calls).toEqual([
      'main',
      'main',
      'backup',
      'backup',
      'main',
      'main',
      'backup',
    ])
  })

  it('still tries a model when every choice carries the same name', async () => {
    const now = 0
    const calls: string[] = []
    const model = createFallbackModel({
      fallbacks: [
        {
          model: async () => {
            calls.push('backup')
            return silent()
          },
          name: 'same',
        },
      ],
      main: {
        model: async () => {
          calls.push('main')
          throw httpError(429)
        },
        name: 'same',
      },
      now: () => now,
      onSwitch: async () => {},
      sleep: async () => {},
    })

    await model({ input: 'first' })
    await model({ input: 'second' })

    expect(calls).toEqual([
      'main',
      'main',
      'backup',
      'main',
      'main',
      'backup',
    ])
  })

  it('throws the main model error when it is not one that moves on', async () => {
    const { calls, model, switched } = switching(failing(httpError(400)), answering(silent()))

    await expect(model({ input: 'hello' })).rejects.toThrow('HTTP 400')

    expect(calls).toEqual(['main'])
    expect(switched).toEqual([])
  })

  it('throws the last error when every model fails', async () => {
    const { calls, model, waits } = switching(failing(httpError(500)), failing(httpError(502)))

    await expect(model({ input: 'hello' })).rejects.toThrow('HTTP 502')

    expect(calls).toEqual(['main', 'main', 'backup', 'backup'])
    expect(waits).toEqual([1000, 1000])
  })

  it('does not move on when the failure comes after the output began', async () => {
    const during = new ReadableStream<TextEvent>({
      start: (controller) => {
        controller.enqueue({ type: 'step.start' })
        controller.error(httpError(500))
      },
    })
    const { calls, model } = switching(answering(during), answering(silent()))

    const stream = await model({ input: 'hello' })
    await expect(drain(stream)).rejects.toThrow('HTTP 500')

    expect(calls).toEqual(['main'])
  })

  it('answers on the fallback when xsAI reports a broken main key', async () => {
    const asked: string[] = []
    const modelOf = (name: string, respond: () => Response): LanguageModel => responses({
      apiKey: name,
      baseURL: 'https://example.invalid/v1/',
      fetch: async () => {
        asked.push(name)
        return respond()
      },
      model: name,
    })
    const completed = {
      response: {
        id: 'resp-1',
        model: 'backup',
        output: [
          {
            content: [
              { text: 'answered', type: 'output_text' },
            ],
            id: 'msg-1',
            role: 'assistant',
            type: 'message',
          },
        ],
        status: 'completed',
      },
      type: 'response.completed',
    }
    const ok = (): Response => new Response(`data: ${JSON.stringify(completed)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    })
    const switched: string[] = []
    const model = createFallbackModel({
      fallbacks: [
        {
          model: modelOf('backup', ok),
          name: 'backup',
        },
      ],
      main: {
        model: modelOf('main', () => new Response('{"error":{"message":"bad key"}}', { status: 401 })),
        name: 'main',
      },
      onSwitch: async (switchover) => {
        switched.push(switchover.to)
      },
    })

    const result = await generateText(model, { input: 'hello' })

    expect(result.text).toBe('answered')
    expect(asked).toEqual(['main', 'backup'])
    expect(switched).toEqual(['backup'])
  })
})
