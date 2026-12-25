import type { Entry } from '@ravu/journal'

export const GLANCE_CAPABILITY = 'ravu/glance'
export const GLANCE_TEXT = 'You glance at your phone.'
export const DEFAULT_QUIET_GAP_MS = 5_000
export const PREVIEW_EVENT_NAME = 'preview'

export type GlanceData
  = | { answer: boolean, events: readonly string[], probability: number, scene: string }
    | { error: string, events: readonly string[], scene: string }

declare module '@ravu/journal' {
  interface EntryMap {
    glance: GlanceData
  }
}

export interface PendingPreview {
  at: number
  id: string
  people: readonly string[]
  text: string
}

export interface ScenePending {
  attempted: readonly string[]
  lastAt: number
  previews: readonly PendingPreview[]
}

export interface State {
  globalDeferralUntil: number | undefined
  previewDeferralUntil: number | undefined
  scenes: Readonly<Record<string, ScenePending | undefined>>
  turning: boolean
}

export interface Tick {
  at: number
  entry?: Entry
}

export const initialState = (): State => ({
  globalDeferralUntil: undefined,
  previewDeferralUntil: undefined,
  scenes: {},
  turning: false,
})

const removeEvents = (scenes: Readonly<Record<string, ScenePending | undefined>>, ids: ReadonlySet<string>): Readonly<Record<string, ScenePending | undefined>> => {
  const next: Record<string, ScenePending> = {}
  for (const [scene, pending] of Object.entries(scenes)) {
    if (pending === undefined)
      continue
    const previews = pending.previews.filter(preview => !ids.has(preview.id))
    if (previews.length === 0)
      continue
    next[scene] = {
      attempted: pending.attempted.filter(id => !ids.has(id)),
      lastAt: previews.at(-1)!.at,
      previews,
    }
  }
  return next
}

const foldDefer = (state: State, entry: Entry<'defer'>): State => {
  if (entry.data.eventName === undefined) {
    return {
      ...state,
      globalDeferralUntil: entry.data.until,
    }
  }
  if (entry.data.eventName === PREVIEW_EVENT_NAME) {
    return {
      ...state,
      previewDeferralUntil: entry.data.until,
    }
  }
  return state
}

const foldEvent = (state: State, entry: Entry<'event'>): State => {
  if (entry.data.eventName !== PREVIEW_EVENT_NAME)
    return state
  const scene = entry.data.scene ?? ''
  const current = state.scenes[scene]
  if (current?.previews.some(preview => preview.id === entry.id) === true)
    return state
  const preview: PendingPreview = {
    at: entry.at,
    id: entry.id,
    people: entry.data.people ?? [],
    text: entry.data.text,
  }
  return {
    ...state,
    scenes: {
      ...state.scenes,
      [scene]: {
        attempted: current?.attempted ?? [],
        lastAt: Math.max(current?.lastAt ?? 0, entry.at),
        previews: [
          ...current?.previews ?? [],
          preview,
        ],
      },
    },
  }
}

const foldGlance = (state: State, entry: Entry<'glance'>): State => {
  const { events, scene } = entry.data
  const current = state.scenes[scene]
  if (current === undefined)
    return state
  if ('error' in entry.data) {
    return {
      ...state,
      scenes: {
        ...state.scenes,
        [scene]: {
          ...current,
          attempted: [
            ...new Set([
              ...current.attempted,
              ...events,
            ]),
          ],
        },
      },
    }
  }
  return {
    ...state,
    scenes: removeEvents(state.scenes, new Set(events)),
  }
}

export const fold = (state: State, tick: Tick): State => {
  const { entry } = tick
  if (entry === undefined)
    return state
  if (entry.kind === 'defer')
    return foldDefer(state, entry)
  if (entry.kind === 'turn')
    return { ...state, turning: entry.data.phase === 'start' }
  if (entry.kind === 'event')
    return foldEvent(state, entry)
  if (entry.kind === 'message') {
    return entry.causedBy === undefined || entry.causedBy.length === 0
      ? state
      : {
          ...state,
          scenes: removeEvents(state.scenes, new Set(entry.causedBy)),
        }
  }
  if (entry.kind === 'erase') {
    return {
      ...state,
      scenes: removeEvents(state.scenes, new Set([entry.data.target])),
    }
  }
  if (entry.kind === 'glance')
    return foldGlance(state, entry)
  return state
}

export const nextGlance = (
  state: State,
  now: number,
  quietGapMs: number,
): { dueAt?: number, ready?: { previews: readonly PendingPreview[], scene: string } } => {
  if (state.turning)
    return {}
  const deferral = state.globalDeferralUntil !== undefined && state.globalDeferralUntil > now
    ? state.globalDeferralUntil
    : 0
  let earliestDueAt = Number.POSITIVE_INFINITY
  let earliestScene: undefined | { dueAt: number, previews: readonly PendingPreview[], scene: string }

  for (const [scene, pending] of Object.entries(state.scenes)) {
    if (pending === undefined)
      continue
    const attempted = new Set(pending.attempted)
    if (!pending.previews.some(preview => !attempted.has(preview.id)))
      continue
    const dueAt = Math.max(pending.lastAt + quietGapMs, deferral)
    if (dueAt < earliestDueAt) {
      earliestDueAt = dueAt
      earliestScene = { dueAt, previews: pending.previews, scene }
    }
  }

  if (earliestScene === undefined)
    return {}
  return earliestScene.dueAt <= now
    ? {
        ready: { previews: earliestScene.previews, scene: earliestScene.scene },
      }
    : { dueAt: earliestScene.dueAt }
}
