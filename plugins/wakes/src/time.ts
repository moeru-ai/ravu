import { Cron } from 'croner'

const UNIT_MS = new Map(([
  [
    86_400_000,
    ['d', 'day', 'days'],
  ],
  [
    3_600_000,
    ['h', 'hr', 'hrs', 'hour', 'hours'],
  ],
  [
    60_000,
    [
      'm',
      'min',
      'mins',
      'minute',
      'minutes',
    ],
  ],
  [
    1_000,
    [
      's',
      'sec',
      'secs',
      'second',
      'seconds',
    ],
  ],
] as const).flatMap(([ms, names]) => names.map((name): [string, number] => [name, ms])))

const EXPLICIT_OFFSET = /(?:z|[+-]\d{2}:?\d{2})$/i

const TIME_OF_DAY = /^([01]?\d|2[0-3]):([0-5]\d)$/
const EVERY = /^every (\d+)([mh])$/i
const REPEAT_UNITS = new Map([
  ['h', 3_600_000],
  ['m', 60_000],
])

export type Repeat = { everyMs: number } | { expression: string }

export const WAKE_FORMS = 'Use a delay such as \'in 30 minutes\', \'2h30m\' or \'PT1H30M\'; a local time such as \'2026-10-23 09:00\'; or a repeat such as \'daily 09:00\', \'weekdays 09:00\', \'every 2h\' or a five-field cron expression.'

const REPEAT_FORMS = 'Repeat must be \'daily 09:00\', \'weekdays 09:00\', \'every 2h\' or a five-field cron expression.'

const cronOf = (expression: string, timeZone: string): Cron => {
  try {
    return new Cron(expression, { paused: true, timezone: timeZone })
  }
  catch {
    throw new Error(REPEAT_FORMS)
  }
}

export const parseRepeat = (value: string): Repeat => {
  const text = value.trim()
  const [head, ...rest] = text.split(/\s+/)
  const word = head?.toLowerCase()
  const time = word === 'daily' || word === 'weekdays'
    ? TIME_OF_DAY.exec(rest.join(' '))
    : null
  if (time !== null && rest.length === 1) {
    const [, hour, minute] = time
    const days = word === 'daily'
      ? '*'
      : '1-5'
    const hourOfDay = Number.parseInt(hour, 10)
    const minuteOfHour = Number.parseInt(minute, 10)
    return { expression: `${minuteOfHour} ${hourOfDay} * * ${days}` }
  }
  const every = EVERY.exec(text)
  if (every !== null) {
    const unit = every[2].toLowerCase()
    const everyMs = Number.parseInt(every[1], 10) * (REPEAT_UNITS.get(unit) ?? 0)
    if (everyMs > 0)
      return { everyMs }
  }
  if (text.split(/\s+/).length === 5) {
    cronOf(text, 'UTC')
    return { expression: text }
  }
  throw new Error(REPEAT_FORMS)
}

export const firingsOf = (repeat: Repeat, timeZone: string): (after: number) => number => {
  if ('everyMs' in repeat)
    return after => after + repeat.everyMs
  const cron = cronOf(repeat.expression, timeZone)
  return (after) => {
    const next = cron.nextRun(new Date(after))
    if (next === null)
      throw new Error(`The repeat '${repeat.expression}' has no next time.`)
    return next.getTime()
  }
}

const parseDelay = (value: string): number | undefined => {
  let total = 0
  for (const part of value.replace(/^in /i, '').replaceAll(/[ ,]/g, '').split(/(?<=[a-z])(?=\d)/i)) {
    const [, amount, unit] = /^(\d+)([a-z]+)$/i.exec(part) ?? []
    const ms = UNIT_MS.get(unit?.toLowerCase())
    if (ms === undefined)
      return undefined
    total += Number.parseInt(amount, 10) * ms
  }
  return total
}

const parseWakeTime = (value: string, now: number, timeZone: string): number => {
  const text = value.trim()
  const delay = parseDelay(text)
  if (delay !== undefined)
    return now + delay
  try {
    if (/^p/i.test(text))
      return Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(timeZone).add(Temporal.Duration.from(text)).epochMilliseconds
    if (EXPLICIT_OFFSET.test(text))
      return Temporal.Instant.from(text).epochMilliseconds
    return Temporal.PlainDateTime.from(text, { overflow: 'reject' }).toZonedDateTime(timeZone).epochMilliseconds
  }
  catch {
    throw new Error('At must be a delay such as \'in 30 minutes\', \'2h30m\' or \'PT1H30M\', or a local time such as \'2026-10-23 09:00\'.')
  }
}

interface WakeWhen {
  nextAt: number
  repeat?: string
}

export const parseWakeWhen = (value: string, now: number, timeZone: string): WakeWhen => {
  const text = value.trim()
  const repeatForm = /^(?:daily|weekdays|every)\b/i.test(text) || text.split(/\s+/).length === 5
  if (repeatForm) {
    let repeat: Repeat
    try {
      repeat = parseRepeat(text)
    }
    catch {
      throw new Error(WAKE_FORMS)
    }
    return {
      nextAt: firingsOf(repeat, timeZone)(now),
      repeat: text,
    }
  }
  try {
    return {
      nextAt: Math.max(parseWakeTime(text, now, timeZone), now + 60_000),
    }
  }
  catch {
    throw new Error(WAKE_FORMS)
  }
}

export const wakeTimeFormat = (timeZone: string): Intl.DateTimeFormat => new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  hour: '2-digit',
  hourCycle: 'h23',
  minute: '2-digit',
  month: 'short',
  timeZone,
  weekday: 'short',
  year: 'numeric',
})
