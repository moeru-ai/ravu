export interface Clock {
  clearTimeout: (handle: unknown) => void
  now: () => number
  setTimeout: (callback: () => void, delayMs: number) => unknown
}

export interface Timer {
  arm: (at: number, fire: () => void) => void
  clear: () => void
}

const MAX_DELAY_MS = 2_147_483_647

export const createTimer = (clock: Clock): Timer => {
  let handle: unknown
  const clear = (): void => {
    if (handle === undefined)
      return
    clock.clearTimeout(handle)
    handle = undefined
  }
  return {
    arm: (at, fire) => {
      clear()
      handle = clock.setTimeout(() => {
        handle = undefined
        fire()
      }, Math.min(Math.max(0, at - clock.now()), MAX_DELAY_MS))
    },
    clear,
  }
}

export const systemClock: Clock = {
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
  // eslint-disable-next-line @masknet/prefer-timer-id -- the caller owns the returned handle
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
}
