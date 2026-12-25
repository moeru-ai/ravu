import { describe, expect, it } from 'vitest'

import { createSimClock } from './clock'

const START = Date.UTC(2026, 10, 23, 0, 0)
const HOUR = 3_600_000
const DAY = 86_400_000

describe('the virtual clock', () => {
  it('jumps to a timer an hour away', async () => {
    const clock = createSimClock(START)
    let fired = false
    clock.setTimeout(() => {
      fired = true
    }, HOUR)
    const target = clock.skip(START + DAY)
    expect(target).toBeGreaterThanOrEqual(START + HOUR)
    expect(target).toBeLessThan(START + HOUR + 1000)
    expect(clock.now()).toBeGreaterThanOrEqual(START + HOUR)
    await Bun.sleep(20)
    expect(fired).toBe(true)
  })

  it('does not jump to a timer five seconds away', () => {
    const clock = createSimClock(START)
    clock.setTimeout(() => {}, 5000)
    expect(clock.skip(START + DAY)).toBeUndefined()
    expect(clock.now()).toBeLessThan(START + 5000)
  })

  it('keeps whole milliseconds after jumping to a timer with a fractional delay', () => {
    const clock = createSimClock(START)
    clock.setTimeout(() => {}, HOUR + 0.4)
    clock.skip(START + DAY)
    expect(Number.isInteger(clock.now())).toBe(true)
  })

  it('runs at real speed', async () => {
    const clock = createSimClock(START)
    await Bun.sleep(50)
    expect(clock.now()).toBeGreaterThan(START + 30)
  })
})
