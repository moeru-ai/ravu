import { afterEach, expect, it, vi } from 'vitest'

import { createIdleTimer, IDLE_MS } from '../src/idle'

afterEach(() => {
  vi.useRealTimers()
})

it('cleans up after 300 seconds without a command, and starts over when one runs', () => {
  vi.useFakeTimers()
  const fire = vi.fn()
  const idle = createIdleTimer(fire)

  idle.used()
  vi.advanceTimersByTime(IDLE_MS - 1)
  expect(fire).not.toHaveBeenCalled()

  idle.used()
  vi.advanceTimersByTime(IDLE_MS - 1)
  expect(fire).not.toHaveBeenCalled()

  vi.advanceTimersByTime(1)
  expect(fire).toHaveBeenCalledTimes(1)

  idle.done()
  vi.advanceTimersByTime(IDLE_MS * 2)
  expect(fire).toHaveBeenCalledTimes(1)
})
