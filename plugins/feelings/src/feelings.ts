import type { Entry } from '@ravu/journal'

export const FEELING_KINDS = [
  'kindness',
  'slight',
  'broken promise',
  'help',
  'shared fun',
] as const

export interface AppraisalData {
  burst: readonly string[]
  occurredAt?: number
  probabilities: Readonly<Record<FeelingKind, number>>
  quote: string
  senderId: string
}

export type FeelingKind = typeof FEELING_KINDS[number]

declare module '@ravu/journal' {
  interface EntryMap {
    appraisal: AppraisalData
  }
}

export interface Feeling {
  burst: readonly string[]
  expiresAt: number
  formedAt: number
  kind: FeelingKind
  magnitude: number
  occurredAt?: number
  quote: string
  senderId: string
}

export interface FeelingRule {
  lifespan: number
  limitPerPerson: number
  magnitude: number
  opinionCap: number
  repeatMultiplier: number
  stackLimit: number
}

export interface LastingMemory {
  formedAt: number
  kind: FeelingKind
  lastRelivedAt?: number
  quote: string
  reliveCount: number
  senderId: string
  strength: number
}

export type OpinionBase = Partial<Record<FeelingKind, number>>

export interface RelivedMemory {
  expiresAt: number
  formedAt: number
  kind: FeelingKind
  magnitude: number
  quote: string
  relivedAt: number
  senderId: string
}

export interface Repeat {
  at: number
  count: number
}

export interface State {
  feelings: readonly Feeling[]
  lastAt: number | undefined
  lastSeen: Readonly<Record<string, number | undefined>>
  memories: Readonly<Record<string, readonly LastingMemory[] | undefined>>
  mood: number
  opinionBase: Readonly<Record<string, OpinionBase>>
  relived: readonly RelivedMemory[]
  repeats: Readonly<Record<string, Partial<Record<FeelingKind, Repeat>>>>
}

export interface Tick {
  at: number
  entry?: Entry
}

const HOUR = 3_600_000

const DEFAULT_RULES: Readonly<Record<FeelingKind, FeelingRule>> = {
  'broken promise': {
    lifespan: 48 * HOUR,
    limitPerPerson: 1,
    magnitude: -3,
    opinionCap: -6,
    repeatMultiplier: 0.5,
    stackLimit: 2,
  },
  'help': {
    lifespan: 12 * HOUR,
    limitPerPerson: 2,
    magnitude: 2,
    opinionCap: 3.5,
    repeatMultiplier: 0.5,
    stackLimit: 3,
  },
  'kindness': {
    lifespan: 6 * HOUR,
    limitPerPerson: 2,
    magnitude: 1,
    opinionCap: 1.5,
    repeatMultiplier: 0.5,
    stackLimit: 4,
  },
  'shared fun': {
    lifespan: 8 * HOUR,
    limitPerPerson: 2,
    magnitude: 1.5,
    opinionCap: 3.5,
    repeatMultiplier: 0.5,
    stackLimit: 3,
  },
  'slight': {
    lifespan: 24 * HOUR,
    limitPerPerson: 2,
    magnitude: -2,
    opinionCap: -4,
    repeatMultiplier: 0.5,
    stackLimit: 3,
  },
}

const DEFAULT_SOFTENING: Readonly<Partial<Record<FeelingKind, Readonly<Partial<Record<FeelingKind, number>>>>>> = {
  help: {
    'broken promise': 0.5,
    'slight': 0.75,
  },
  kindness: {
    'broken promise': 0.25,
    'slight': 0.5,
  },
}

const BASE_MOOD = 0
const MOOD_EPSILON = 0.001
const MOOD_INERTIA_MS = 15 * 60_000
const OPINION_BASE_FRACTION = 0.25
export const DEFAULT_OPINION_HALF_LIFE_DAYS = 30
const QUIET_DAY_MS = 24 * HOUR
const THRESHOLD = 0.5
const MEMORY_SLOTS_PER_POLARITY = 2
const RELIVE_GAP_MS = 24 * HOUR
const RELIVE_COOLDOWN_MS = 72 * HOUR
const RELIVE_LIFESPAN_MS = 2 * HOUR
const RELIVE_BASE_FACTOR = 0.35
const RELIVE_DECAY = 0.7

const remaining = (elapsedMs: number, halfLifeDays: number): number =>
  Math.exp(-Math.LN2 * elapsedMs / (halfLifeDays * QUIET_DAY_MS))

const clampOpinion = (kind: FeelingKind, value: number): number => {
  const { opinionCap } = DEFAULT_RULES[kind]
  return opinionCap >= 0
    ? Math.min(opinionCap, value)
    : Math.max(opinionCap, value)
}

const movedToBase = (
  base: Readonly<Record<string, OpinionBase>>,
  before: readonly Feeling[],
  live: readonly Feeling[],
  at: number,
  opinionHalfLifeDays: number,
): Readonly<Record<string, OpinionBase>> => {
  const expired = before.filter(feeling => !live.includes(feeling))
  if (expired.length === 0)
    return base
  const next = { ...base }
  for (const feeling of expired) {
    const current = next[feeling.senderId] ?? {}
    const added = feeling.magnitude * OPINION_BASE_FRACTION * remaining(Math.max(0, at - feeling.expiresAt), opinionHalfLifeDays)
    next[feeling.senderId] = {
      ...current,
      [feeling.kind]: clampOpinion(feeling.kind, (current[feeling.kind] ?? 0) + added),
    }
  }
  return next
}

const remember = (
  existing: readonly LastingMemory[],
  candidate: LastingMemory,
): readonly LastingMemory[] => {
  const positive = DEFAULT_RULES[candidate.kind].magnitude >= 0
  const samePolarity = existing.filter(memory => (DEFAULT_RULES[memory.kind].magnitude >= 0) === positive)
  const otherPolarity = existing.filter(memory => (DEFAULT_RULES[memory.kind].magnitude >= 0) !== positive)
  if (samePolarity.some(memory => memory.kind === candidate.kind && memory.quote === candidate.quote))
    return existing
  const updated = [
    ...samePolarity,
    candidate,
  ]
    .toSorted((left, right) => right.strength - left.strength || right.formedAt - left.formedAt)
    .slice(0, MEMORY_SLOTS_PER_POLARITY)
  return [
    ...updated,
    ...otherPolarity,
  ].toSorted((left, right) => right.strength - left.strength || right.formedAt - left.formedAt)
}

const formFeelings = (state: State, data: AppraisalData, at: number): { formed: Feeling[], skipped: FeelingKind[] } => {
  const formed: Feeling[] = []
  const skipped: FeelingKind[] = []
  for (const kind of FEELING_KINDS) {
    if (data.probabilities[kind] < THRESHOLD)
      continue
    const rule = DEFAULT_RULES[kind]
    const same = state.feelings.filter(feeling => feeling.kind === kind)
    const person = same.filter(feeling => feeling.senderId === data.senderId)
    if (same.length >= rule.stackLimit || person.length >= rule.limitPerPerson) {
      skipped.push(kind)
      continue
    }
    formed.push({
      burst: data.burst,
      expiresAt: at + rule.lifespan,
      formedAt: at,
      kind,
      magnitude: rule.magnitude * rule.repeatMultiplier ** person.length,
      occurredAt: data.occurredAt,
      quote: data.quote,
      senderId: data.senderId,
    })
  }
  return { formed, skipped }
}

const advance = (state: State, at: number, opinionHalfLifeDays: number): State => {
  const elapsed = state.lastAt === undefined
    ? 0
    : Math.max(0, at - state.lastAt)
  const feelings = state.feelings.filter(feeling => feeling.expiresAt > at)
  const relived = state.relived.filter(memory => memory.expiresAt > at)
  const target = BASE_MOOD
    + feelings.reduce((total, feeling) => total + feeling.magnitude, 0)
    + relived.reduce((total, memory) => total + memory.magnitude, 0)
  const mood = Math.abs(state.mood - target) > Number.EPSILON && elapsed > 0
    ? target + (state.mood - target) * Math.exp(-elapsed / MOOD_INERTIA_MS)
    : state.mood
  const moved = Math.abs(mood - state.mood) >= MOOD_EPSILON
  const opinionDecay = remaining(elapsed, opinionHalfLifeDays)
  const opinionBase = elapsed === 0
    ? state.opinionBase
    : Object.fromEntries(Object.entries(state.opinionBase).map(([senderId, kinds]) => [
        senderId,
        FEELING_KINDS.reduce<OpinionBase>((next, kind) => {
          const value = kinds[kind]
          if (value !== undefined)
            next[kind] = value * opinionDecay
          return next
        }, {}),
      ]))

  return {
    ...state,
    feelings,
    lastAt: at,
    mood: moved
      ? mood
      : state.mood,
    opinionBase: movedToBase(opinionBase, state.feelings, feelings, at, opinionHalfLifeDays),
    relived,
  }
}

export const feelingStrength = (feelings: readonly Feeling[]): number =>
  feelings.reduce((total, feeling) => total + Math.abs(feeling.magnitude), 0)

export const initialState = (): State => ({
  feelings: [],
  lastAt: undefined,
  lastSeen: {},
  memories: {},
  mood: BASE_MOOD,
  opinionBase: {},
  relived: [],
  repeats: {},
})

const tryRelive = (state: State, senderId: string, at: number): { memories: State['memories'], moodDelta: number, relived: State['relived'] } => {
  const previousSeen = state.lastSeen[senderId]
  if (previousSeen === undefined || at - previousSeen < RELIVE_GAP_MS) {
    return {
      memories: state.memories,
      moodDelta: 0,
      relived: state.relived,
    }
  }
  const senderMemories = state.memories[senderId]
  if (senderMemories === undefined || senderMemories.length === 0) {
    return {
      memories: state.memories,
      moodDelta: 0,
      relived: state.relived,
    }
  }
  const candidate = senderMemories.find(memory => memory.lastRelivedAt === undefined || at - memory.lastRelivedAt >= RELIVE_COOLDOWN_MS)
  if (candidate === undefined) {
    return {
      memories: state.memories,
      moodDelta: 0,
      relived: state.relived,
    }
  }
  const sign = DEFAULT_RULES[candidate.kind].magnitude >= 0
    ? 1
    : -1
  const magnitude = sign * candidate.strength * RELIVE_BASE_FACTOR * RELIVE_DECAY ** candidate.reliveCount
  const updatedMemories = senderMemories.map(memory => memory === candidate
    ? {
        ...memory,
        lastRelivedAt: at,
        reliveCount: memory.reliveCount + 1,
      }
    : memory)
  const relivedEntry: RelivedMemory = {
    expiresAt: at + RELIVE_LIFESPAN_MS,
    formedAt: candidate.formedAt,
    kind: candidate.kind,
    magnitude,
    quote: candidate.quote,
    relivedAt: at,
    senderId,
  }
  return {
    memories: {
      ...state.memories,
      [senderId]: updatedMemories,
    },
    moodDelta: magnitude,
    relived: [
      ...state.relived.filter(memory => memory.senderId !== senderId),
      relivedEntry,
    ],
  }
}

const foldAppraisal = (state: State, entry: Entry<'appraisal'>): State => {
  const reliving = tryRelive(state, entry.data.senderId, entry.at)
  const { formed, skipped } = formFeelings(state, entry.data, entry.at)
  const lastSeen = {
    ...state.lastSeen,
    [entry.data.senderId]: Math.max(state.lastSeen[entry.data.senderId] ?? 0, entry.at),
  }
  if (formed.length === 0 && skipped.length === 0) {
    return {
      ...state,
      lastSeen,
      memories: reliving.memories,
      mood: state.mood + reliving.moodDelta,
      relived: reliving.relived,
    }
  }
  const repeats = { ...state.repeats }
  for (const kind of skipped) {
    const forSender = { ...repeats[entry.data.senderId] }
    forSender[kind] = {
      at: entry.at,
      count: (forSender[kind]?.count ?? 0) + 1,
    }
    repeats[entry.data.senderId] = forSender
  }
  if (formed.length === 0) {
    return {
      ...state,
      lastSeen,
      memories: reliving.memories,
      mood: state.mood + reliving.moodDelta,
      relived: reliving.relived,
      repeats,
    }
  }
  let senderMemories = reliving.memories[entry.data.senderId] ?? []
  for (const feeling of formed) {
    const probability = entry.data.probabilities[feeling.kind]
    const strength = probability * Math.abs(DEFAULT_RULES[feeling.kind].magnitude)
    senderMemories = remember(senderMemories, {
      formedAt: entry.at,
      kind: feeling.kind,
      quote: feeling.quote,
      reliveCount: 0,
      senderId: feeling.senderId,
      strength,
    })
  }
  const memories = {
    ...reliving.memories,
    [entry.data.senderId]: senderMemories,
  }
  const feelings = state.feelings.map((feeling) => {
    const amount = Math.min(1, formed.reduce((total, source) => total + (source.senderId === feeling.senderId
      ? DEFAULT_SOFTENING[source.kind]?.[feeling.kind] ?? 0
      : 0), 0))
    return amount === 0
      ? feeling
      : {
          ...feeling,
          expiresAt: entry.at + Math.max(0, feeling.expiresAt - entry.at) * (1 - amount),
        }
  })
  const mood = state.mood + reliving.moodDelta + formed.reduce((total, feeling) => total + feeling.magnitude, 0)
  return {
    ...state,
    feelings: [
      ...feelings,
      ...formed,
    ],
    lastSeen,
    memories,
    mood,
    relived: reliving.relived,
    repeats,
  }
}

export const fold = (state: State, tick: Tick, opinionHalfLifeDays = DEFAULT_OPINION_HALF_LIFE_DAYS): State => {
  const advanced = advance(state, tick.at, opinionHalfLifeDays)
  const { entry } = tick
  if (entry === undefined)
    return advanced

  const repeats: Record<string, Partial<Record<FeelingKind, Repeat>>> = {}
  for (const [senderId, kinds] of Object.entries(advanced.repeats)) {
    for (const kind of FEELING_KINDS) {
      const repeat = kinds[kind]
      if (repeat !== undefined && entry.at - repeat.at < QUIET_DAY_MS)
        repeats[senderId] = { ...repeats[senderId], [kind]: repeat }
    }
  }

  const fresh = {
    ...advanced,
    repeats,
  }
  return entry.kind === 'appraisal'
    ? foldAppraisal(fresh, entry)
    : fresh
}
