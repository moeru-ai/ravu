import type { Clock } from '../host/clock'
import type { TurnEndDetail } from './types'

import { errorMessageFrom } from '@moeru/std/error'
import { TransientFailureError } from '@ravu/resilience'

import { createTimer, systemClock } from '../host/clock'

const INITIAL_WAKE_BACKOFF_MS = 60_000
const MAX_WAKE_BACKOFF_MS = 30 * 60_000

export const wakeBackoff = ({ clock = systemClock, wake }: {
  clock?: Clock
  wake: () => void
}) => {
  let backoffMs = INITIAL_WAKE_BACKOFF_MS
  const timer = createTimer(clock)

  const resetBackoff = (): void => {
    timer.clear()
    backoffMs = INITIAL_WAKE_BACKOFF_MS
  }

  const scheduleWake = (): void => {
    timer.arm(clock.now() + Math.min(backoffMs, MAX_WAKE_BACKOFF_MS), wake)
    backoffMs = Math.min(backoffMs * 2, MAX_WAKE_BACKOFF_MS)
  }

  return {
    stop: timer.clear,
    turnEnded: ({ error, status }: TurnEndDetail): void => {
      if (status !== 'failed') {
        resetBackoff()
        return
      }
      if (error instanceof TransientFailureError) {
        scheduleWake()
        return
      }
      console.warn('[ravu] the turn failed:', errorMessageFrom(error))
    },
    turnStarted: timer.clear,
  }
}
