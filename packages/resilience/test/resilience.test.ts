import type { LanguageModel, TextEvent } from '@xsai/text'

import { collect, HttpError, streamText, XSAIError } from '@xsai/text'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { classify } from '../src/classify'
import { EmptyResponseError, ModelTimeoutError, StepCancelledError, TransientFailureError } from '../src/errors'
import { createResilientModel } from '../src/model'

const httpError = (status: number, body = '{"error":{"message":"down"}}'): HttpError => new HttpError({
  body,
  headers: new Headers(),
  status,
})

const step = (content: string, reason?: string, status: 'cancelled' | 'completed' = 'completed'): ReadableStream<TextEvent> => new ReadableStream({
  start: (controller) => {
    controller.enqueue({
      message: { content, role: 'assistant' },
      ...(reason === undefined
        ? {}
        : { reason }),
      status,
      type: 'step.end',
    })
    controller.close()
  },
})

const cutOff = (): ReadableStream<TextEvent> => new ReadableStream({
  start: (controller) => {
    controller.enqueue({ delta: 'half', index: 0, type: 'text.delta' })
    controller.close()
  },
})

const never = (): ReadableStream<TextEvent> => new ReadableStream({
  start: () => {},
})

const prepare = (model: LanguageModel): LanguageModel => createResilientModel({ model })

const loadResilientFetch = async () => {
  vi.resetModules()
  const { resilientFetch } = await import('../src')
  return resilientFetch
}

describe('resilientFetch', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('retries a POST after a 503', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(new Response('{"ok":true}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const resilientFetch = await loadResilientFetch()
    const request = new Request('https://example.test/v1/responses', {
      body: '{"input":"go"}',
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    })
    const response = resilientFetch(request)
    await vi.runAllTimersAsync()

    expect((await response).status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('keeps a binary body intact across a retry', async () => {
    const seen: unknown[] = []
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
      seen.push(init.body)
      return Promise.resolve(new Response('', {
        status: seen.length === 1
          ? 503
          : 200,
      }))
    })
    vi.stubGlobal('fetch', fetchMock)

    const bytes = new Uint8Array([0, 255, 1, 2])
    const resilientFetch = await loadResilientFetch()
    const response = resilientFetch(new Request('https://example.test/v1/audio', {
      body: bytes,
      method: 'POST',
    }))
    await vi.runAllTimersAsync()

    expect((await response).status).toBe(200)
    expect(new Uint8Array(seen[1] as ArrayBuffer)).toEqual(bytes)
  })

  it('does not retry a 429 that says there is no quota', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"error":{"code":"insufficient_quota"}}', { status: 429 }))
    vi.stubGlobal('fetch', fetchMock)

    const resilientFetch = await loadResilientFetch()
    const response = await resilientFetch(new Request('https://example.test/v1/responses', {
      body: '{"input":"go"}',
      method: 'POST',
    }))

    expect(response.status).toBe(429)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('the resilient model', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('retries a stream that ends without a step end', async () => {
    let calls = 0
    const model = prepare(() => {
      calls += 1
      return calls === 1
        ? cutOff()
        : step('recovered')
    })

    const result = collect(streamText(model, { input: 'go' }))
    await vi.runAllTimersAsync()

    expect(await result).toMatchObject({ text: 'recovered' })
    expect(calls).toBe(2)
  })

  it('does not replay the events of the attempt it retries', async () => {
    let calls = 0
    const model = prepare(() => {
      calls += 1
      return calls === 1
        ? cutOff()
        : step('recovered')
    })

    const result = collect(streamText(model, { input: 'go' }))
    await vi.runAllTimersAsync()

    expect((await result).text).toBe('recovered')
    expect(calls).toBe(2)
  })

  it('retries an empty step', async () => {
    let calls = 0
    const model = prepare(() => {
      calls += 1
      return calls === 1
        ? step('')
        : step('recovered')
    })

    const result = collect(streamText(model, { input: 'go' }))
    await vi.runAllTimersAsync()

    expect(await result).toMatchObject({ text: 'recovered' })
    expect(calls).toBe(2)
  })

  it('gives up on an idle stream as a transient failure', async () => {
    let calls = 0
    const model = prepare(() => {
      calls += 1
      return never()
    })

    const result = collect(streamText(model, { input: 'go' }))
    const assertion = expect(result).rejects.toBeInstanceOf(TransientFailureError)
    await vi.runAllTimersAsync()

    await assertion
    expect(calls).toBe(3)
  })

  it('passes a context overflow through at once', async () => {
    let calls = 0
    const overflow = httpError(400, '{"error":{"code":"context_length_exceeded"}}')
    const model = prepare(() => {
      calls += 1
      throw overflow
    })

    await expect(collect(streamText(model, { input: 'go' }))).rejects.toBe(overflow)
    expect(calls).toBe(1)
  })
})

describe('classify', () => {
  it.each([
    [
      httpError(400, '{"error":{"message":"context window exceeded"}}'),
      'overflow',
    ],
    [
      httpError(400, '{"error":{"message":"too many tokens"}}'),
      'overflow',
    ],
    [
      httpError(400, '{"error":{"message":"Upstream request failed: [invalid_request_error] An assistant message with \'tool_calls\' must be followed by tool messages responding to each \'tool_call_id\'. (insufficient tool messages following tool_calls message)"}}'),
      'retry',
    ],
    [
      httpError(402),
      'billing',
    ],
    [
      httpError(429, '{"error":{"code":"insufficient_quota"}}'),
      'billing',
    ],
    [
      httpError(401),
      'switch',
    ],
    [
      httpError(403),
      'switch',
    ],
    [
      httpError(408),
      'retry',
    ],
    [
      httpError(429),
      'retry',
    ],
    [
      httpError(500),
      'retry',
    ],
    [
      httpError(503),
      'retry',
    ],
    [
      new XSAIError('network-error', 'request failed', {
        cause: new Error('offline'),
      }),
      'retry',
    ],
    [
      new XSAIError('truncated-stream', 'cut off', {}),
      'retry',
    ],
    [
      new EmptyResponseError(),
      'retry',
    ],
    [
      new ModelTimeoutError(1),
      'retry',
    ],
    [
      new StepCancelledError(),
      'retry',
    ],
    [
      httpError(400),
      'fatal',
    ],
    [
      httpError(404),
      'fatal',
    ],
    [
      new XSAIError('invalid-input', 'no', {}),
      'fatal',
    ],
    [
      new Error('no connection'),
      'fatal',
    ],
  ])('judges %s as %s', (error, failure) => {
    expect(classify(error)).toBe(failure)
  })
})
