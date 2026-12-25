import type { Entry, NewEntry } from '@ravu/journal'

import type { Interval } from './scenario'

import { GROUP_SCENE } from './chat'
import { isAway } from './scenario'
import { momentFormat } from './time'

const SIM_CAPABILITY = 'ravu/sim'
const CHAT_CAPABILITY = 'simchat'
const PRESSURE_CAPABILITY = 'ravu/needs'
const SEND_TOOL = 'simchat__send'

export interface RunSummary {
  away: readonly Interval[]
  ownerCalls: number
  realMs: number
  start: number
}

export interface TimelineSummary {
  awayMessages: number
  herMessages: number
  markdown: string
  ownerMessages: number
  steps: number
}

export const summaryEntry = (summary: RunSummary): NewEntry<'event'> => ({
  data: {
    capability: SIM_CAPABILITY,
    data: summary,
    text: `The run is over after ${(summary.realMs / 1000).toFixed(1)} s of real time, with ${summary.ownerCalls} owner model calls.`,
  },
  kind: 'event',
})

const isContextMessage = (content: string): boolean => content.startsWith('<context source="')

const contextOf = (content: string): { name: string, text?: string } => {
  const name = content.slice('<context source="'.length, content.indexOf('"', '<context source="'.length))
  const rest = content.slice(content.indexOf('"', '<context source="'.length) + 1)
  if (rest.endsWith('/>'))
    return { name }
  return {
    name,
    text: rest.slice(2, -'\n</context>'.length),
  }
}

interface Speech {
  bubbles: string[]
  group: boolean
}

const speechOf = (raw: string): Speech => {
  try {
    const parsed = JSON.parse(raw) as { chat?: unknown, text?: string | string[] }
    const text = parsed.text
    const bubbles = typeof text === 'string'
      ? [text]
      : Array.isArray(text)
        ? text.filter((bubble): bubble is string => typeof bubble === 'string')
        : []
    return {
      bubbles,
      group: parsed.chat === 'group',
    }
  }
  catch {
    return {
      bubbles: [],
      group: false,
    }
  }
}

interface GroupEventData {
  rawText: string
  senderName: string
}

const groupDataOf = (entry: Entry<'event'>): GroupEventData | undefined => {
  if (entry.data.scene !== GROUP_SCENE)
    return undefined
  const data = entry.data.data as Partial<GroupEventData> | undefined
  return typeof data?.rawText === 'string' && typeof data.senderName === 'string'
    ? {
        rawText: data.rawText,
        senderName: data.senderName,
      }
    : undefined
}

const shortToolName = (name: string): string => {
  const separator = name.indexOf('__')
  return separator === -1
    ? name
    : name.slice(separator + 2)
}

const triggerOf = (entry: Entry<'event'>): string => {
  if (entry.data.capability === CHAT_CAPABILITY)
    return 'a message'
  if (entry.data.capability === PRESSURE_CAPABILITY)
    return 'a pressure wake'
  if (entry.data.capability !== undefined)
    return `an event from ${entry.data.capability}`
  return 'a Wake'
}

const indent = (text: string): string => text.split('\n').map(line => `    ${line}`).join('\n')

interface OpenTurn {
  at: number
  changed: Set<string>
  lines: string[]
  trigger: string
}

interface Walk {
  away: readonly Interval[]
  awayMessages: number
  herMessages: number
  moment: (at: number) => string
  open: OpenTurn | undefined
  out: string[]
  ownerMessages: number
  shown: Map<string, string>
  slept: boolean
  triggers: string[]
}

const write = (walk: Walk, at: number, text: string): void => {
  const line = `- ${walk.moment(at)} ${text}`
  if (walk.open === undefined)
    walk.out.push(line)
  else
    walk.open.lines.push(`  ${line}`)
}

const flush = (walk: Walk): void => {
  const { open } = walk
  if (open === undefined)
    return
  walk.out.push(`- ${walk.moment(open.at)} turn: ${open.trigger}`)
  const notes = [
    ...walk.shown.entries(),
  ].toSorted((left, right) => left[0].localeCompare(right[0]))
  for (const [name, text] of notes) {
    walk.out.push(open.changed.has(name)
      ? `  - note ${name}: ${indent(text).trimStart()}`
      : `  - note ${name}: unchanged`)
  }
  walk.out.push(...open.lines)
  walk.open = undefined
}

const walkEvent = (walk: Walk, entry: Entry<'event'>): void => {
  walk.triggers.push(triggerOf(entry))
  if (entry.data.capability !== CHAT_CAPABILITY)
    return
  const group = groupDataOf(entry)
  if (group === undefined) {
    walk.ownerMessages += 1
    write(walk, entry.at, `the owner: ${entry.data.text}`)
    return
  }
  if (entry.data.owners !== undefined) {
    walk.ownerMessages += 1
    write(walk, entry.at, `the owner (group): ${group.rawText}`)
    return
  }
  write(walk, entry.at, `${group.senderName} (group): ${group.rawText}`)
}

const walkTurn = (walk: Walk, entry: Entry<'turn'>): void => {
  flush(walk)
  if (entry.data.phase === 'end')
    return
  walk.open = {
    at: entry.at,
    changed: new Set(),
    lines: [],
    trigger: walk.triggers[0] ?? (walk.slept
      ? 'the end of sleep'
      : 'a Wake'),
  }
  walk.triggers = []
  walk.slept = false
}

const walkSleep = (walk: Walk, entry: Entry<'sleep'>): void => {
  if (entry.data.phase === 'start') {
    write(walk, entry.at, `sleep until ${walk.moment(entry.data.until)}`)
    return
  }
  walk.slept = true
  write(walk, entry.at, `awake (${entry.data.reason})`)
}

const walkWake = (walk: Walk, entry: Entry<'wake'>): void => {
  if (entry.data.phase !== 'set')
    return
  write(walk, entry.at, `Wake set for ${walk.moment(entry.data.nextAt)}`)
}

const walkContext = (walk: Walk, content: string): void => {
  if (!isContextMessage(content))
    return
  const note = contextOf(content)
  if (note.text === undefined) {
    walk.shown.delete(note.name)
    return
  }
  walk.shown.set(note.name, note.text)
  walk.open?.changed.add(note.name)
}

const walkMessage = (walk: Walk, entry: Entry<'message'>): void => {
  if (typeof entry.data.content === 'string') {
    walkContext(walk, entry.data.content)
    return
  }
  for (const part of entry.data.content) {
    if (part.type !== 'tool-call')
      continue
    if (part.name !== SEND_TOOL) {
      write(walk, entry.at, `tool call ${shortToolName(part.name)}`)
      continue
    }
    const speech = speechOf(part.arguments)
    for (const bubble of speech.bubbles) {
      walk.herMessages += 1
      if (isAway(walk.away, entry.at))
        walk.awayMessages += 1
      write(walk, entry.at, `she${speech.group ? ' (group)' : ''}: ${bubble}`)
    }
  }
}

const walk = (entries: readonly Entry[], timeZone: string, away: readonly Interval[]): Walk => {
  const state: Walk = {
    away,
    awayMessages: 0,
    herMessages: 0,
    moment: momentFormat(timeZone),
    open: undefined,
    out: [],
    ownerMessages: 0,
    shown: new Map(),
    slept: false,
    triggers: [],
  }
  for (const entry of entries.toSorted((left, right) => left.seq - right.seq)) {
    if (entry.kind === 'event')
      walkEvent(state, entry)
    else if (entry.kind === 'turn')
      walkTurn(state, entry)
    else if (entry.kind === 'sleep')
      walkSleep(state, entry)
    else if (entry.kind === 'wake')
      walkWake(state, entry)
    else if (entry.kind === 'message')
      walkMessage(state, entry)
  }
  flush(state)
  return state
}

export const summarizeTimeline = (entries: readonly Entry[], timeZone: string): TimelineSummary => {
  const moment = momentFormat(timeZone)
  const summary = entries.findLast(entry => entry.kind === 'event' && entry.data.capability === SIM_CAPABILITY)
  if (summary === undefined || summary.kind !== 'event')
    throw new Error('The Journal holds no simulated run: there is no summary entry.')
  const run = summary.data.data as RunSummary
  const walked = walk(entries, timeZone, run.away)
  const steps = entries.filter(entry => entry.kind === 'step').length
  const markdown = [
    '# Timeline',
    '',
    `- Virtual span: ${moment(run.start)} → ${moment(summary.at)}`,
    `- Real time: ${(run.realMs / 1000).toFixed(1)} s`,
    `- Her model steps: ${steps}`,
    `- Owner model calls: ${run.ownerCalls}`,
    `- Messages: ${walked.ownerMessages} from the owner, ${walked.herMessages} from her, ${walked.awayMessages} of hers while the owner was away`,
    '',
    ...walked.out,
    '',
  ].join('\n')
  return {
    awayMessages: walked.awayMessages,
    herMessages: walked.herMessages,
    markdown,
    ownerMessages: walked.ownerMessages,
    steps,
  }
}

export const timelineOf = (entries: readonly Entry[], timeZone: string): string =>
  summarizeTimeline(entries, timeZone).markdown
