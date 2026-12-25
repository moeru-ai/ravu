import type { Entry } from '@ravu/journal'

import type { Clock } from '../host/clock'
import type { DeferData } from '../journal/entries'

import { createTimer } from '../host/clock'

export interface Admission {
  defer: (data: DeferData) => void
  load: (stored: readonly DeferData[]) => void
  schedule: () => void
  stop: () => void
}

export interface AdmissionOptions {
  clock: Clock
  isStopped: () => boolean
  pending: { entry: Entry<'event'> }[]
  wake: () => void
}

export const createAdmission = ({ clock, isStopped, pending, wake }: AdmissionOptions): Admission => {
  let globalDeferral: DeferData | undefined
  const namedDeferrals = new Map<string, DeferData>()
  const timer = createTimer(clock)

  const applyDefer = (data: DeferData): void => {
    if (data.eventName === undefined)
      globalDeferral = data
    else
      namedDeferrals.set(data.eventName, data)
  }

  const prune = (now: number): void => {
    if (globalDeferral !== undefined && globalDeferral.until <= now)
      globalDeferral = undefined
    for (const [name, data] of namedDeferrals) {
      if (data.until <= now)
        namedDeferrals.delete(name)
    }
  }

  const releaseAt = ({ entry }: { entry: Entry<'event'> }): number => Math.max(
    globalDeferral?.until ?? 0,
    entry.data.eventName === undefined
      ? 0
      : namedDeferrals.get(entry.data.eventName)?.until ?? 0,
  )

  const schedule = (): void => {
    if (isStopped())
      return
    timer.clear()
    const now = clock.now()
    prune(now)
    if (pending.length === 0)
      return
    let earliest = Number.POSITIVE_INFINITY
    for (const item of pending) {
      const at = releaseAt(item)
      if (at <= now) {
        wake()
        return
      }
      earliest = Math.min(earliest, at)
    }
    timer.arm(earliest, schedule)
  }

  return {
    defer: (data) => {
      applyDefer(data)
      schedule()
    },
    load: (stored) => {
      globalDeferral = undefined
      namedDeferrals.clear()
      for (const data of stored)
        applyDefer(data)
    },
    schedule,
    stop: timer.clear,
  }
}
