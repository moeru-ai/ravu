import { describe, expect, it } from 'vitest'

import { parseWakeWhen, WAKE_FORMS } from '../src/time'

const now = Date.UTC(2026, 2, 1)
const MINUTE = 60_000

describe('wake times', () => {
  it.each([
    ['in 30 minutes', now + 30 * MINUTE],
    ['2h30m', now + 150 * MINUTE],
    ['PT1H30M', now + 90 * MINUTE],
    ['P1DT2H', now + 26 * 60 * MINUTE],
    ['1 hour, 5 mins', now + 65 * MINUTE],
  ])('reads the delay %s', (text, nextAt) => {
    expect(parseWakeWhen(text, now, 'UTC')).toEqual({ nextAt })
  })

  it('reads a local time across a daylight saving change', () => {
    expect(parseWakeWhen('2026-03-07 09:00', now, 'America/New_York')).toEqual({
      nextAt: Date.UTC(2026, 2, 7, 14),
    })
    expect(parseWakeWhen('2026-03-09 09:00', now, 'America/New_York')).toEqual({
      nextAt: Date.UTC(2026, 2, 9, 13),
    })
  })

  it('lets an explicit offset win', () => {
    expect(parseWakeWhen('2026-10-23 09:00+08:00', now, 'UTC')).toEqual({
      nextAt: Date.UTC(2026, 9, 23, 1),
    })
  })

  it.each([
    'tomorrow',
    '1 month',
    '5',
    '2026-13-45 09:00',
  ])('refuses %s', (text) => {
    expect(() => parseWakeWhen(text, now, 'UTC')).toThrow(WAKE_FORMS)
  })
})

describe('repeat', () => {
  it.each([
    [
      'daily 09:00',
      Date.UTC(2026, 2, 1, 9),
    ],
    [
      'weekdays 09:00',
      Date.UTC(2026, 2, 2, 9),
    ],
    [
      'daily 23:45',
      Date.UTC(2026, 2, 1, 23, 45),
    ],
    ['every 2h', now + 7_200_000],
    ['every 30m', now + 1_800_000],
    [
      '0 9 * * 1-5',
      Date.UTC(2026, 2, 2, 9),
    ],
  ])('reads %s', (text, nextAt) => {
    expect(parseWakeWhen(text, now, 'UTC')).toEqual({
      nextAt,
      repeat: text,
    })
  })

  it.each([
    'hourly',
    'daily 25:00',
    'daily 09:60',
    'every 0h',
    '0 9 * *',
    '99 9 * * *',
  ])('refuses %s', (text) => {
    expect(() => parseWakeWhen(text, now, 'UTC')).toThrow(WAKE_FORMS)
  })

  it('keeps a local time across a daylight saving change', () => {
    expect(parseWakeWhen('daily 09:00', Date.UTC(2026, 2, 7, 14), 'America/New_York')).toEqual({
      nextAt: Date.UTC(2026, 2, 8, 13),
      repeat: 'daily 09:00',
    })
    expect(parseWakeWhen('daily 09:00', Date.UTC(2026, 2, 8, 13), 'America/New_York')).toEqual({
      nextAt: Date.UTC(2026, 2, 9, 13),
      repeat: 'daily 09:00',
    })
  })

  it('skips the weekend for a weekday Cron', () => {
    expect(parseWakeWhen('weekdays 09:00', Date.UTC(2026, 9, 23, 13), 'America/New_York')).toEqual({
      nextAt: Date.UTC(2026, 9, 26, 13),
      repeat: 'weekdays 09:00',
    })
  })

  it('measures an interval in absolute time', () => {
    expect(parseWakeWhen('every 2h', Date.UTC(2026, 2, 7, 14), 'America/New_York')).toEqual({
      nextAt: Date.UTC(2026, 2, 7, 16),
      repeat: 'every 2h',
    })
  })
})
