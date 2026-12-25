import type { Entry } from '@ravu/journal'

import { fromPerson } from '@ravu/core'

declare module '@ravu/journal' {
  interface EntryMap {
    sleep: SleepData
  }
}

export interface Parameters {
  repeatWakeCount: number
  rest: RestRule
  timeZone: string
}

export interface RestRule {
  plateau: number
  rate: number
  relief: number
}

export type SleepData
  = | { phase: 'end', reason: 'time' | 'wake' | 'woken' }
    | { phase: 'start', until: number }

export interface State {
  asleepUntil: number | undefined
  awakeAt: number | undefined
  lastAt: number | undefined
  repeats: number
  rest: number
  senderId: string | undefined
  woke: 'wake' | 'woken' | undefined
}

export interface Tick {
  at: number
  entry?: Entry
}

export const initialState = (): State => ({
  asleepUntil: undefined,
  awakeAt: undefined,
  lastAt: undefined,
  repeats: 0,
  rest: 0,
  senderId: undefined,
  woke: undefined,
})

const advance = (state: State, at: number, parameters: Parameters): State => {
  const { rest } = parameters
  const from = state.lastAt ?? at
  const until = state.asleepUntil
  const asleep = until === undefined
    ? 0
    : Math.max(0, Math.min(at, until) - from)
  const awake = Math.max(0, at - from) - asleep
  return {
    ...state,
    lastAt: at,
    rest: Math.min(rest.plateau, Math.max(0, state.rest - asleep / rest.relief) + awake / rest.rate),
  }
}

const foldSleep = (state: State, entry: Entry<'sleep'>): State => {
  if (entry.data.phase === 'start') {
    return {
      ...state,
      asleepUntil: entry.data.until,
      awakeAt: entry.at,
      repeats: 0,
      senderId: undefined,
      woke: undefined,
    }
  }
  return {
    ...state,
    asleepUntil: undefined,
    awakeAt: undefined,
    repeats: 0,
    senderId: undefined,
    woke: undefined,
  }
}

const foldEvent = (state: State, entry: Entry<'event'>, parameters: Parameters): State => {
  if (state.asleepUntil === undefined || state.woke !== undefined || entry.at >= state.asleepUntil)
    return state
  if (!fromPerson(entry))
    return state
  const senderId = entry.data.people[0]
  if (entry.data.owners?.includes(senderId) === true) {
    return {
      ...state,
      repeats: 0,
      senderId: undefined,
      woke: 'woken',
    }
  }
  const repeats = senderId === state.senderId
    ? state.repeats + 1
    : 1
  if (repeats < parameters.repeatWakeCount) {
    return {
      ...state,
      repeats,
      senderId,
    }
  }
  return {
    ...state,
    repeats: 0,
    senderId: undefined,
    woke: 'woken',
  }
}

export const fold = (state: State, tick: Tick, parameters: Parameters): State => {
  const { entry } = tick
  const advanced = advance(state, tick.at, parameters)
  if (entry === undefined)
    return advanced
  if (entry.kind === 'sleep')
    return foldSleep(advanced, entry)
  if (entry.kind === 'event')
    return foldEvent(advanced, entry, parameters)
  if (entry.kind === 'wake' && entry.data.phase === 'fired' && advanced.asleepUntil !== undefined && advanced.woke === undefined) {
    return {
      ...advanced,
      repeats: 0,
      senderId: undefined,
      woke: 'wake',
    }
  }
  return advanced
}
