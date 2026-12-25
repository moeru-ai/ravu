import { readFileSync } from 'node:fs'

import { z } from 'zod'

const DAY = 86_400_000

const clockTextSchema = z.string().regex(/^\d{2}:\d{2}$/)
const momentTextSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)

const memberSchema = z.strictObject({
  name: z.string().min(1),
  persona: z.string().min(1),
})

const groupSchema = z.strictObject({
  members: z.array(memberSchema).default([]),
  messages: z.array(z.strictObject({
    at: momentTextSchema,
    from: z.string().min(1),
    text: z.string().min(1),
  })).default([]),
  name: z.string().min(1),
})

const scenarioSchema = z.strictObject({
  days: z.number().positive(),
  group: groupSchema.optional(),
  messages: z.array(z.strictObject({
    at: momentTextSchema,
    text: z.string().min(1),
  })).default([]),
  owner: z.strictObject({
    away: z.array(z.strictObject({
      from: clockTextSchema,
      to: clockTextSchema,
    })).default([]),
    model: z.string().min(1).optional(),
    name: z.string().min(1),
    persona: z.string().min(1).optional(),
  }),
  start: momentTextSchema,
}).superRefine((scenario, context) => {
  if (scenario.group === undefined)
    return
  const ownerName = scenario.owner.name
  const seen = new Set<string>()
  for (const [index, member] of scenario.group.members.entries()) {
    if (member.name === ownerName) {
      context.addIssue({
        code: 'custom',
        message: `'${member.name}' is the owner's name.`,
        path: ['group', 'members', index, 'name'],
      })
    }
    if (seen.has(member.name)) {
      context.addIssue({
        code: 'custom',
        message: `'${member.name}' is already a member.`,
        path: ['group', 'members', index, 'name'],
      })
    }
    seen.add(member.name)
  }
  const names = new Set([
    ownerName,
    ...scenario.group.members.map(member => member.name),
  ])
  for (const [index, message] of scenario.group.messages.entries()) {
    if (!names.has(message.from)) {
      context.addIssue({
        code: 'custom',
        message: `'${message.from}' is not a member or the owner.`,
        path: ['group', 'messages', index, 'from'],
      })
    }
  }
})

export interface GroupMember {
  name: string
  persona: string
}

export interface GroupMessage {
  at: number
  from: string
  text: string
}

export interface Interval {
  from: number
  to: number
}

export interface Scenario {
  away: readonly Interval[]
  days: number
  end: number
  group?: ScenarioGroup
  messages: readonly { at: number, text: string }[]
  owner: { model?: string, name: string, persona?: string }
  start: number
}

export interface ScenarioGroup {
  members: readonly GroupMember[]
  messages: readonly GroupMessage[]
  name: string
}

const parseLocalMoment = (text: string, timeZone: string): number =>
  Temporal.PlainDateTime.from(text, { overflow: 'reject' }).toZonedDateTime(timeZone).epochMilliseconds

const awayWindows = (timeZone: string, start: number, end: number, away: readonly { from: string, to: string }[]): Interval[] => {
  const startDate = Temporal.Instant.fromEpochMilliseconds(start).toZonedDateTimeISO(timeZone).toPlainDate()
  const endDate = Temporal.Instant.fromEpochMilliseconds(end).toZonedDateTimeISO(timeZone).toPlainDate()
  const windows: Interval[] = []
  for (let date = startDate.subtract({ days: 1 }); Temporal.PlainDate.compare(date, endDate) <= 0; date = date.add({ days: 1 })) {
    for (const window of away) {
      const fromTime = Temporal.PlainTime.from(window.from, { overflow: 'reject' })
      const toTime = Temporal.PlainTime.from(window.to, { overflow: 'reject' })
      const from = date.toZonedDateTime({ plainTime: fromTime, timeZone }).epochMilliseconds
      const toDate = Temporal.PlainTime.compare(toTime, fromTime) <= 0
        ? date.add({ days: 1 })
        : date
      const to = toDate.toZonedDateTime({ plainTime: toTime, timeZone }).epochMilliseconds
      const clipped = {
        from: Math.max(from, start),
        to: Math.min(to, end),
      }
      if (clipped.from < clipped.to)
        windows.push(clipped)
    }
  }
  return windows.toSorted((left, right) => left.from - right.from)
}

export const readScenario = (path: string, timeZone: string): Scenario => {
  const parsed = scenarioSchema.safeParse(Bun.TOML.parse(readFileSync(path, 'utf8')))
  if (!parsed.success)
    throw new Error(`Invalid scenario at ${path}:\n${z.prettifyError(parsed.error)}`)
  const { days, group, messages, owner, start: startText } = parsed.data
  const start = parseLocalMoment(startText, timeZone)
  const end = start + Math.round(days * DAY)
  return {
    away: awayWindows(timeZone, start, end, owner.away),
    days,
    end,
    ...(group !== undefined && {
      group: {
        members: group.members,
        messages: group.messages.map(message => ({
          at: parseLocalMoment(message.at, timeZone),
          from: message.from,
          text: message.text,
        })),
        name: group.name,
      },
    }),
    messages: messages.map(message => ({
      at: parseLocalMoment(message.at, timeZone),
      text: message.text,
    })),
    owner: {
      ...(owner.model !== undefined && { model: owner.model }),
      name: owner.name,
      ...(owner.persona !== undefined && { persona: owner.persona }),
    },
    start,
  }
}

export const isAway = (away: readonly Interval[], at: number): boolean =>
  away.some(window => at >= window.from && at < window.to)
