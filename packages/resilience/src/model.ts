import type { LanguageModel, LanguageModelOptions, TextEvent } from '@xsai/text'

import { sleepWithAbort } from '@moeru/std/sleep'
import { XSAIError } from '@xsai/text'

import { raceAbort } from './abort'
import { classify } from './classify'
import { EmptyResponseError, ModelTimeoutError, StepCancelledError, TransientFailureError } from './errors'

const MAX_ATTEMPTS = 3
const STREAM_RETRY_MS = 500
const MODEL_IDLE_TIMEOUT_MS = 120_000

export interface ResilientModelOptions {
  model: LanguageModel
}

const isEmptyStep = (event: Extract<TextEvent, { type: 'step.end' }>): boolean => {
  if (event.status !== 'completed' || event.reason != null)
    return false
  return event.message.content.length === 0
}

const isStreamFailure = (error: unknown): boolean =>
  error instanceof EmptyResponseError
  || error instanceof ModelTimeoutError
  || error instanceof StepCancelledError
  || (error instanceof XSAIError && error.code === 'truncated-stream')

const retryDelayMs = (attempt: number): number => STREAM_RETRY_MS * 2 ** attempt

const pumpStep = async (
  stream: ReadableStream<TextEvent>,
  controller: ReadableStreamDefaultController<TextEvent>,
  signal: AbortSignal,
  trial: AbortController,
  idleTimeoutMs: number,
): Promise<void> => {
  const reader = stream.getReader()
  const pending: TextEvent[] = []
  let completed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => trial.abort(new ModelTimeoutError(idleTimeoutMs)), idleTimeoutMs)
  }
  const cancel = async (): Promise<void> => {
    if (completed)
      return
    await reader.cancel().catch(() => undefined)
  }
  arm()
  try {
    while (true) {
      if (signal.aborted)
        throw signal.reason
      const { done, value } = await raceAbort(reader.read(), signal)
      if (done)
        throw new XSAIError('truncated-stream', 'The model stream ended without a step.end event.')
      arm()
      if (value.type !== 'step.end') {
        pending.push(value)
        continue
      }
      if (value.status === 'failed')
        throw value.error
      if (value.status === 'cancelled')
        throw new StepCancelledError()
      if (isEmptyStep(value))
        throw new EmptyResponseError()
      pending.push(value)
      for (const event of pending)
        controller.enqueue(event)
      completed = true
      return
    }
  }
  finally {
    clearTimeout(timer)
    await cancel()
    reader.releaseLock()
  }
}

export const createResilientModel = ({ model }: ResilientModelOptions): LanguageModel => (options: LanguageModelOptions) => {
  const cancellation = new AbortController()
  const base = options.signal == null
    ? cancellation.signal
    : AbortSignal.any([options.signal, cancellation.signal])
  let cancelled = false

  const attempt = async (controller: ReadableStreamDefaultController<TextEvent>): Promise<void> => {
    const trial = new AbortController()
    const signal = AbortSignal.any([base, trial.signal])
    const stream = await model({
      ...options,
      signal,
    })
    await pumpStep(stream, controller, signal, trial, MODEL_IDLE_TIMEOUT_MS)
  }

  const retryDelay = (error: unknown, attemptNumber: number): number => {
    if (isStreamFailure(error)) {
      if (attemptNumber === MAX_ATTEMPTS - 1)
        throw new TransientFailureError({ cause: error })
      return retryDelayMs(attemptNumber)
    }
    if (classify(error) !== 'retry')
      throw error
    throw new TransientFailureError({ cause: error })
  }

  const run = async (controller: ReadableStreamDefaultController<TextEvent>): Promise<void> => {
    for (let attemptNumber = 0; attemptNumber < MAX_ATTEMPTS; attemptNumber++) {
      if (base.aborted)
        throw base.reason
      try {
        await attempt(controller)
        return
      }
      catch (error) {
        if (base.aborted)
          throw base.reason
        await sleepWithAbort(retryDelay(error, attemptNumber), base)
      }
    }
  }

  return new ReadableStream<TextEvent>({
    cancel: (reason) => {
      cancelled = true
      cancellation.abort(reason)
    },
    start: async (controller) => {
      try {
        await run(controller)
        if (!cancelled)
          controller.close()
      }
      catch (error) {
        if (!cancelled)
          controller.error(error)
      }
    },
  })
}
