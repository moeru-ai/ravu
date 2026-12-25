import type { LanguageModel } from '@xsai/text'

import { errorMessageFrom } from '@moeru/std/error'
import { sleepWithAbort } from '@moeru/std/sleep'
import { classify } from '@ravu/resilience'
import { HttpError } from '@xsai/text'

export const SKIP_MS = 60_000

const RETRY_MS = 1_000
const LONGEST_RETRY_SECONDS = 10

export interface FallbackModelOptions {
  fallbacks: readonly ModelChoice[]
  main: ModelChoice
  now?: () => number
  onSwitch: (switchover: ModelSwitch) => Promise<void>
  sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>
}

export interface ModelChoice {
  model: LanguageModel
  name: string
}

export interface ModelSwitch {
  from: string
  reason: string
  to: string
}

const retryDelay = (error: unknown): number => {
  const header = error instanceof HttpError
    ? error.headers.get('retry-after')
    : null
  const seconds = Number.parseFloat(header ?? '')
  return Number.isFinite(seconds) && seconds >= 0 && seconds <= LONGEST_RETRY_SECONDS
    ? seconds * 1000
    : RETRY_MS
}

export const createFallbackModel = ({ fallbacks, main, now = Date.now, onSwitch, sleep = sleepWithAbort }: FallbackModelOptions): LanguageModel => {
  const skipped = new Map<string, { reason: string, until: number }>()
  return async (options) => {
    const at = now()
    const chosen = [main, ...fallbacks]
    const fresh = chosen.filter(choice => (skipped.get(choice.name)?.until ?? 0) <= at)
    const attempts = fresh.length > 0
      ? fresh
      : chosen
    const mainSkip = skipped.get(main.name)
    if (mainSkip !== undefined && mainSkip.until > at && attempts[0] !== main) {
      await onSwitch({
        from: main.name,
        reason: mainSkip.reason,
        to: attempts[0].name,
      })
    }
    for (const [index, attempt] of attempts.entries()) {
      let failure: unknown
      for (let asking = 0; asking < 2; asking += 1) {
        try {
          return await attempt.model(options)
        }
        catch (error) {
          failure = error
          if (asking > 0 || classify(error) !== 'retry')
            break
          await sleep(retryDelay(error), options.signal)
        }
      }
      if (index === attempts.length - 1 || classify(failure) === 'fatal')
        throw failure
      const reason = errorMessageFrom(failure) ?? String(failure)
      skipped.set(attempt.name, { reason, until: now() + SKIP_MS })
      await onSwitch({
        from: attempt.name,
        reason,
        to: attempts[index + 1].name,
      })
    }
    throw new Error('RAVU was given no model to ask.')
  }
}
