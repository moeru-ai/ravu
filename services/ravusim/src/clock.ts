import type { Clock } from '@ravu/core'

const MIN_SKIP_MS = 60_000
const MAX_DELAY_MS = 2_147_483_647

export interface SimClock extends Clock {
  /**
   * Jumps over idle time: to the earliest timer when it is at least a minute away,
   * or to `end` when no timer waits before it.
   * @returns the virtual time it jumped to, or `undefined` when it did not jump.
   */
  skip: (end: number) => number | undefined
}

interface HeldTimer {
  at: number
  callback: () => void
  handle: ReturnType<typeof setTimeout> | undefined
  id: number
}

export const createSimClock = (start: number): SimClock => {
  let offset = start - Date.now()
  const timers = new Map<number, HeldTimer>()
  let nextId = 0

  const now = (): number => Date.now() + offset

  const arm = (timer: HeldTimer): void => {
    clearTimeout(timer.handle)
    timer.handle = setTimeout(() => {
      if (timer.at > now()) {
        arm(timer)
        return
      }
      timers.delete(timer.id)
      timer.callback()
    }, Math.min(Math.max(timer.at - now(), 0), MAX_DELAY_MS))
  }

  return {
    clearTimeout: (handle) => {
      const timer = timers.get(handle as number)
      if (timer === undefined)
        return
      clearTimeout(timer.handle)
      timers.delete(timer.id)
    },
    now,
    setTimeout: (callback, delayMs) => {
      const timer: HeldTimer = {
        at: now() + Math.max(0, Math.round(delayMs)),
        callback,
        handle: undefined,
        id: nextId++,
      }
      timers.set(timer.id, timer)
      arm(timer)
      return timer.id
    },
    skip: (end) => {
      const held = [
        ...timers.values(),
      ].toSorted((left, right) => left.at - right.at)
      const target = held.length === 0 || held[0].at >= end
        ? end
        : held[0].at
      if (target - now() < MIN_SKIP_MS)
        return undefined
      offset += target - now()
      for (const timer of held)
        arm(timer)
      return target
    },
  }
}
