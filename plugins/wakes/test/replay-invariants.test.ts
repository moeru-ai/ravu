import type { Entry } from '@ravu/journal'

import { describe, expect, it } from 'vitest'

import { dueRun, foldWakes } from '../src/state'

const A = Date.parse('2026-11-10T09:00:00Z')
const HOUR = 3_600_000

describe('wake replay invariants', () => {
  it('keeps each next firing later than its previous firing', () => {
    const entries: Entry<'wake'>[] = [
      {
        at: A,
        data: {
          id: 'daily',
          nextAt: A,
          note: 'check in',
          phase: 'set',
          repeat: 'every 2h',
          timeZone: 'UTC',
        },
        id: 'set',
        kind: 'wake',
        seq: 1,
        v: 1,
      },
    ]
    const [pending] = foldWakes(entries)
    expect(pending.phase).toBe('pending')
    if (pending.phase !== 'pending')
      return
    const first = dueRun(pending, A, 'UTC', 'once')
    expect(first?.fire).toBe(true)
    if (first === undefined || !first.fire || first.nextAt === undefined)
      return
    const secondWake = { ...pending, lastFiredAt: first.occurrence, nextAt: first.nextAt }
    const second = dueRun(secondWake, first.nextAt, 'UTC', 'once')
    expect(second?.fire).toBe(true)
    if (second === undefined || !second.fire)
      return
    expect(second.occurrence).toBeGreaterThan(first.occurrence)
    expect(second.nextAt).toBeGreaterThan(first.nextAt ?? A + HOUR)
  })
})
