import type { Entry } from '@ravu/journal'
import type { Message } from '@xsai/text'

import type { Parameters } from '../src'

import { describe, expect, it } from 'vitest'

import { fold, initialState, PRESSURE_CAPABILITY, PRESSURE_TEXT } from '../src'

const A = Date.parse('2026-11-10T09:00:00Z')
const HOUR = 3_600_000
const DAY = 24 * HOUR

const PARAMETERS: Parameters = {
  timeZone: 'UTC',
}

const heard = (seq: number, at: number, senderId = 7): Entry => ({
  at,
  data: {
    capability: 'test',
    data: { senderId },
    people: [`test:${senderId}`],
    text: 'Hello.',
  },
  id: `event-${seq}`,
  kind: 'event',
  seq,
  v: 1,
})

const notice = (seq: number, at: number): Entry => ({
  at,
  data: { text: 'A Wake is due.' },
  id: `event-${seq}`,
  kind: 'event',
  seq,
  v: 1,
})

const pressure = (seq: number, at: number): Entry => ({
  at,
  data: {
    capability: PRESSURE_CAPABILITY,
    text: PRESSURE_TEXT,
  },
  id: `event-${seq}`,
  kind: 'event',
  seq,
  v: 1,
})

const call = (seq: number, at: number, name: string): Entry => ({
  at,
  data: {
    content: [
      {
        arguments: '{}',
        callId: `call-${seq}`,
        name,
        type: 'tool-call',
      },
    ],
    role: 'assistant',
  } satisfies Message,
  id: `message-${seq}`,
  kind: 'message',
  seq,
  v: 1,
})

const wake = (seq: number, at: number): Entry => ({
  at,
  data: { phase: 'start' },
  id: `turn-${seq}`,
  kind: 'turn',
  seq,
  v: 1,
})

const at = (
  state: ReturnType<typeof initialState>,
  timestamp: number,
  entry?: Entry,
  parameters: Parameters = PARAMETERS,
) => fold(state, { at: timestamp, entry }, parameters)

describe('needs', () => {
  it('rises with silence, starts slow, and stops at the plateau', () => {
    const start = at(initialState(), A)
    const hour = at(start, A + HOUR)
    const evening = at(hour, A + 8 * HOUR)
    const month = at(evening, A + 30 * DAY)

    expect(start.needs).toEqual({ autonomy: 0, connection: 0 })
    expect(hour.needs.connection).toBeGreaterThan(0)
    expect(hour.needs.connection).toBeLessThan(0.1)
    expect(evening.needs.connection).toBeGreaterThan(0.6)
    expect(month.needs.connection).toBeCloseTo(1, 5)
    expect(month.needs.autonomy).toBeCloseTo(1, 5)
  })

  it('lets Connection fall when a person and she exchange messages', () => {
    const lonely = at(at(initialState(), A), A + 12 * HOUR)
    const answered = at(lonely, A + 12 * HOUR, heard(1, A + 12 * HOUR))
    const sent = at(lonely, A + 12 * HOUR, call(1, A + 12 * HOUR, 'telegram__send'))
    const other = at(lonely, A + 12 * HOUR, call(1, A + 12 * HOUR, 'search_memory'))

    expect(answered.needs.connection).toBeCloseTo(lonely.needs.connection * 0.5)
    expect(sent.needs.connection).toBeCloseTo(lonely.needs.connection * 0.5)
    expect(other.needs.connection).toBe(lonely.needs.connection)
    expect(other.needs.autonomy).toBe(lonely.needs.autonomy)
  })

  it('leaves both Needs alone for a notice that is not a person', () => {
    const lonely = at(at(initialState(), A), A + 12 * HOUR)
    const after = at(lonely, A + 12 * HOUR, notice(1, A + 12 * HOUR))

    expect(after.needs).toEqual(lonely.needs)
  })

  it('lets Autonomy fall only when she acts in a turn nobody asked for', () => {
    const lonely = at(at(initialState(), A), A + 12 * HOUR)

    const unprompted = at(lonely, A + 12 * HOUR, wake(1, A + 12 * HOUR))
    expect(lonely.needs.autonomy).toBeGreaterThan(0.5)
    const idled = at(unprompted, A + 12 * HOUR + 500, call(9, A + 12 * HOUR + 500, 'idle'))
    expect(idled.needs.autonomy).toBeCloseTo(lonely.needs.autonomy, 3)
    const acted = at(unprompted, A + 12 * HOUR + 1_000, call(2, A + 12 * HOUR + 1_000, 'search_memory'))
    expect(acted.needs.autonomy).toBeCloseTo(lonely.needs.autonomy * 0.5)
    expect(acted.needs.connection).toBeCloseTo(lonely.needs.connection, 3)

    const asked = at(lonely, A + 12 * HOUR, heard(3, A + 12 * HOUR))
    const answered = at(asked, A + 12 * HOUR + 1_000, wake(4, A + 12 * HOUR + 1_000))
    const worked = at(answered, A + 12 * HOUR + 2_000, call(5, A + 12 * HOUR + 2_000, 'search_memory'))
    expect(worked.needs.autonomy).toBeCloseTo(asked.needs.autonomy, 3)
  })

  it('counts a pressure wake as a turn nobody asked for', () => {
    const lonely = at(at(initialState(), A), A + 12 * HOUR)
    const woken = at(lonely, A + 12 * HOUR, pressure(1, A + 12 * HOUR))
    const turn = at(woken, A + 12 * HOUR, wake(2, A + 12 * HOUR))
    const acted = at(turn, A + 12 * HOUR + 1_000, call(3, A + 12 * HOUR + 1_000, 'search_memory'))

    expect(turn.pressureTurn).toBe(true)
    expect(acted.needs.autonomy).toBeCloseTo(lonely.needs.autonomy * 0.5)
  })
})
