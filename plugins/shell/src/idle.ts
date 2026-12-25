export const IDLE_MS = 300_000

export interface IdleTimer {
  done: () => void
  used: () => void
}

export const createIdleTimer = (fire: () => void): IdleTimer => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const clear = (): void => {
    if (timer !== undefined)
      clearTimeout(timer)
    timer = undefined
  }
  return {
    done: clear,
    used: () => {
      clear()
      timer = setTimeout(fire, IDLE_MS)
      timer.unref()
    },
  }
}
