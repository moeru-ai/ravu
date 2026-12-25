import type { Clock } from './clock'

import { errorMessageFrom } from '@moeru/std/error'

const BUDGET_MS = 5_000
const LATE_LIMIT_MS = 60_000

export const askWithin = async (clock: Clock, ask: (signal: AbortSignal) => Promise<void>): Promise<void> => {
  const answered = ask(AbortSignal.timeout(LATE_LIMIT_MS))
  let timer: unknown
  try {
    await Promise.race([
      answered,
      new Promise<void>((resolve) => {
        timer = clock.setTimeout(resolve, BUDGET_MS)
      }),
    ])
  }
  finally {
    clock.clearTimeout(timer)
    void answered.catch(() => {})
  }
}

export const appraiseWithin = async (clock: Clock, ask: (signal: AbortSignal) => Promise<void>): Promise<boolean> => {
  let failed = false
  await askWithin(clock, async signal => ask(signal).catch((error: unknown) => {
    failed = true
    console.warn('[ravu] the appraisal failed:', errorMessageFrom(error))
  }))
  return !failed
}

export const decideWithin = async <T>(
  clock: Clock,
  timeoutMs: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T | undefined> => {
  const controller = new AbortController()
  const pending = (async () => run(controller.signal))()
  let timer: unknown
  try {
    return await Promise.race([
      pending,
      new Promise<undefined>((resolve) => {
        timer = clock.setTimeout(() => {
          resolve(undefined)
          controller.abort()
        }, timeoutMs)
      }),
    ])
  }
  finally {
    clock.clearTimeout(timer)
    void pending.catch(() => {})
  }
}
