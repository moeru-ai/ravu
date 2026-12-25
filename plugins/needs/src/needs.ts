import type { Entry } from '@ravu/journal'
import type {} from '@ravu/plugin-sleep'

import { draw, fromPerson, IDLE, isWake, speechCalls } from '@ravu/core'

export const NEED_KINDS = [
  'connection',
  'autonomy',
] as const

export const PRESSURE_CAPABILITY = 'ravu/needs'
export const PRESSURE_TEXT = 'You have some time to yourself. Spend it on something of your own; no one is waiting for a message from you.'

export type Gate = 'gap' | 'quiet'

export interface Limits {
  minGapMs: number
  quietHours?: { from: number, to: number }
}

export type NeedKind = typeof NEED_KINDS[number]

export interface Parameters {
  limits?: Partial<Limits>
  pressure?: Partial<PressureRule>
  seed?: number
  timeZone: string
}

export interface PressureRule {
  calmMeanMs: number
  feelingScale: number
  urgentMeanMs: number
}

export interface State {
  asleepAt: number | undefined
  asleepUntil: number | undefined
  draws: number
  emptyWakes: number
  lastAt: number | undefined
  lastPressureAt: number | undefined
  lastUnpromptedAt: number | undefined
  needs: Record<NeedKind, number>
  needSince: Readonly<Record<NeedKind, number | undefined>>
  nextPressureAt: number | undefined
  pendingPressure: boolean
  pendingPrompt: boolean
  pressureTurn: boolean
  toolCalls: number
  unprompted: boolean
}

export interface Tick {
  at: number
  entry?: Entry
}

const MINUTE = 60_000
const HOUR = 3_600_000

const NEED_RULE = {
  plateau: 1,
  rate: 8 * HOUR,
  relief: 0.5,
} as const

const DEFAULT_PRESSURE: PressureRule = {
  calmMeanMs: 3 * HOUR,
  feelingScale: 12,
  urgentMeanMs: HOUR,
}

const DEFAULT_LIMITS: Limits = {
  minGapMs: 30 * MINUTE,
}

const MIN_PRESSURE_GAP_MS = 5 * MINUTE
const SEED = 1

const limitsOf = ({ limits }: Parameters): Limits => ({
  ...DEFAULT_LIMITS,
  ...limits,
})

const levelAt = (since: number, at: number, { plateau, rate }: typeof NEED_RULE): number => {
  const reached = Math.max(0, at - since) / Math.max(1, rate)
  return plateau * (1 - Math.exp(-reached * reached))
}

const sinceOf = (level: number, at: number, { plateau, rate }: typeof NEED_RULE): number => {
  const share = Math.min(0.999, Math.max(0, level / plateau))
  return at - rate * Math.sqrt(-Math.log(1 - share))
}

const relieved = (
  needs: Record<NeedKind, number>,
  needSince: Readonly<Record<NeedKind, number | undefined>>,
  kind: NeedKind,
  at: number,
): Pick<State, 'needs' | 'needSince'> => {
  const level = needs[kind] * (1 - NEED_RULE.relief)
  return {
    needs: { ...needs, [kind]: level },
    needSince: {
      ...needSince,
      [kind]: sinceOf(level, at, NEED_RULE),
    },
  }
}

const meanMs = (state: State, parameters: Parameters, strength: number): number => {
  const rule = {
    ...DEFAULT_PRESSURE,
    ...parameters.pressure,
  }
  const pressure = Math.min(1, Math.max(...NEED_KINDS.map(kind => state.needs[kind])) + strength / rule.feelingScale)
  return rule.calmMeanMs + (rule.urgentMeanMs - rule.calmMeanMs) * pressure
}

const roll = (state: State, from: number, parameters: Parameters, strength: number): Pick<State, 'draws' | 'lastPressureAt' | 'nextPressureAt'> => {
  const gap = -Math.log(1 - draw(parameters.seed ?? SEED, state.draws)) * meanMs(state, parameters, strength) * 2 ** state.emptyWakes
  return {
    draws: state.draws + 1,
    lastPressureAt: from,
    nextPressureAt: from + Math.max(MIN_PRESSURE_GAP_MS, Math.round(gap)),
  }
}

const inQuietHours = (at: number, limits: Limits, timeZone: string): boolean => {
  if (limits.quietHours === undefined)
    return false
  const { from, to } = limits.quietHours
  const hour = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(timeZone).hour
  return from <= to
    ? hour >= from && hour < to
    : hour >= from || hour < to
}

const pressureGate = (state: State, at: number, parameters: Parameters): Gate | undefined => {
  const limits = limitsOf(parameters)
  if (state.lastUnpromptedAt !== undefined && at - state.lastUnpromptedAt < limits.minGapMs)
    return 'gap'
  if (inQuietHours(at, limits, parameters.timeZone))
    return 'quiet'
  return undefined
}

const advance = (state: State, at: number, parameters: Parameters, strength: number): State => {
  const needSince = Object.fromEntries(NEED_KINDS.map(kind => [
    kind,
    state.needSince[kind] ?? at,
  ])) as Record<NeedKind, number>
  const needs = Object.fromEntries(NEED_KINDS.map(kind => [
    kind,
    levelAt(needSince[kind], at, NEED_RULE),
  ])) as Record<NeedKind, number>

  let next: State = {
    ...state,
    lastAt: at,
    needs,
    needSince,
  }

  if (next.nextPressureAt === undefined) {
    next = {
      ...next,
      ...roll(next, at, parameters, strength),
    }
  }

  while (next.nextPressureAt !== undefined && at >= next.nextPressureAt) {
    const due = next.nextPressureAt
    if (next.asleepUntil !== undefined && due < next.asleepUntil) {
      next = {
        ...next,
        nextPressureAt: next.asleepUntil,
      }
      continue
    }
    const gate = pressureGate(next, due, parameters)
    if (gate === undefined)
      break
    next = {
      ...next,
      ...roll(next, due, parameters, strength),
    }
  }

  return next
}

export const pressureWake = (at: number): Entry<'event'> => ({
  at,
  data: {
    capability: PRESSURE_CAPABILITY,
    text: PRESSURE_TEXT,
  },
  id: `pressure-wake-${at}`,
  kind: 'event',
  seq: -1,
  v: 1,
})

export const initialState = (): State => ({
  asleepAt: undefined,
  asleepUntil: undefined,
  draws: 0,
  emptyWakes: 0,
  lastAt: undefined,
  lastPressureAt: undefined,
  lastUnpromptedAt: undefined,
  needs: {
    autonomy: 0,
    connection: 0,
  },
  needSince: {
    autonomy: undefined,
    connection: undefined,
  },
  nextPressureAt: undefined,
  pendingPressure: false,
  pendingPrompt: false,
  pressureTurn: false,
  toolCalls: 0,
  unprompted: false,
})

const foldTurnStart = (state: State): State => ({
  ...state,
  pendingPressure: false,
  pendingPrompt: false,
  pressureTurn: state.pendingPressure,
  toolCalls: 0,
  unprompted: !state.pendingPrompt,
})

const foldTurnEnd = (state: State): State => {
  const empty = state.pressureTurn && state.toolCalls === 0
  const acted = state.toolCalls > 0
  const last = state.lastPressureAt
  const due = state.nextPressureAt
  const scheduled = last === undefined || due === undefined
  return {
    ...state,
    emptyWakes: empty
      ? state.emptyWakes + 1
      : acted
        ? 0
        : state.emptyWakes,
    nextPressureAt: scheduled
      ? due
      : empty
        ? last + 2 * (due - last)
        : acted && state.emptyWakes > 0
          ? Math.round(last + (due - last) / 2 ** state.emptyWakes)
          : due,
    pressureTurn: false,
    toolCalls: 0,
    unprompted: false,
  }
}

const foldEvent = (state: State, entry: Entry<'event'>, parameters: Parameters, strength: number): State => {
  if (entry.data.capability === PRESSURE_CAPABILITY) {
    return {
      ...state,
      ...roll(state, entry.at, parameters, strength),
      pendingPressure: true,
    }
  }
  if (!fromPerson(entry))
    return state
  return {
    ...state,
    ...relieved(state.needs, state.needSince, 'connection', entry.at),
    pendingPrompt: true,
  }
}

const foldMessage = (state: State, entry: Entry<'message'>): State => {
  const { content, role } = entry.data
  if (role !== 'assistant' || typeof content === 'string')
    return state
  const calls = content.filter(part => part.type === 'tool-call' && part.name !== IDLE).length
  if (calls === 0)
    return state
  const speech = speechCalls(entry).length > 0
  const counted = speech && state.unprompted
  const acted = state.unprompted && state.toolCalls === 0
  return {
    ...state,
    lastUnpromptedAt: counted
      ? entry.at
      : state.lastUnpromptedAt,
    ...NEED_KINDS
      .filter(kind => (kind === 'autonomy' && acted) || (kind === 'connection' && speech))
      .reduce((moved, kind) => relieved(moved.needs, moved.needSince, kind, entry.at), {
        needs: state.needs,
        needSince: state.needSince,
      }),
    toolCalls: state.toolCalls + calls,
  }
}

export const fold = (state: State, tick: Tick, parameters: Parameters, strength = 0): State => {
  const { entry } = tick
  const advanced = advance(state, tick.at, parameters, strength)
  if (entry === undefined)
    return advanced
  if (entry.kind === 'sleep') {
    if (entry.data.phase === 'start') {
      return {
        ...advanced,
        asleepAt: entry.at,
        asleepUntil: entry.data.until,
      }
    }
    const slept = entry.at - (advanced.asleepAt ?? entry.at)
    const needSince = Object.fromEntries(NEED_KINDS.map(kind => [
      kind,
      (advanced.needSince[kind] ?? entry.at) + slept,
    ])) as Record<NeedKind, number>
    const rested: State = {
      ...advanced,
      asleepAt: undefined,
      asleepUntil: undefined,
      needs: Object.fromEntries(NEED_KINDS.map(kind => [
        kind,
        levelAt(needSince[kind], entry.at, NEED_RULE),
      ])) as Record<NeedKind, number>,
      needSince,
    }
    const held = advanced.nextPressureAt !== undefined && advanced.nextPressureAt === advanced.asleepUntil && advanced.asleepUntil > entry.at
    if (!held)
      return rested
    return entry.data.reason === 'time'
      ? { ...rested, nextPressureAt: entry.at }
      : {
          ...rested,
          ...roll(rested, entry.at, parameters, strength),
        }
  }
  if (isWake(entry))
    return foldTurnStart(advanced)
  if (entry.kind === 'turn')
    return foldTurnEnd(advanced)
  if (entry.kind === 'event')
    return foldEvent(advanced, entry, parameters, strength)
  if (entry.kind === 'message')
    return foldMessage(advanced, entry)
  return advanced
}
