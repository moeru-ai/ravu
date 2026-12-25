import type { Clock, PluginModule, Ravu } from '@ravu/core'
import type { Entry, Journal } from '@ravu/journal'
import type { DecideResult, DecisionModel, DecisionQuestions } from '@xsai/decide'

import type { AppraisalData, FeelingKind, LastingMemory, State } from './feelings'
import type { Feelings } from './key'

import { appraiseWithin, band, createFolded, dayOf, systemClock, systemNote, unappraised } from '@ravu/core'
import { decide } from '@xsai/decide'
import { escapeText } from 'entities'
import { z } from 'zod'

import { DEFAULT_OPINION_HALF_LIFE_DAYS, FEELING_KINDS, fold, initialState } from './feelings'
import { feelingsKey, OPINION_BANDS } from './key'

const optionsSchema = z.strictObject({
  opinionHalfLifeDays: z.number().positive().default(DEFAULT_OPINION_HALF_LIFE_DAYS),
})

export interface FeelingsOptions {
  clock?: Clock
  decision: DecisionModel
  journal: Pick<Journal, 'query'>
  opinionHalfLifeDays: number
  personality: string
  timeZone: string
}

const QUOTE_LIMIT = 200
const RENDER_PERSON_LIMIT = 5

const QUESTIONS = {
  'broken promise': {
    instructions: 'Did someone in the burst clearly break a specific promise or commitment they made to her? Default to no; casual changes of plan or ordinary chat do not count.',
    type: 'boolean',
  },
  'help': {
    instructions: 'Did someone in the burst genuinely help her solve a problem, fix something, or do something concrete for her? Default to no; routine replies or short remarks do not count.',
    type: 'boolean',
  },
  'kindness': {
    instructions: 'In the burst messages ONLY (ignore the character card), did the sender explicitly thank her, praise her warmly, or show genuine personal care for her wellbeing? Default to no; greetings, stickers, short banter, insults, and neutral chat do not count.',
    type: 'boolean',
  },
  'shared fun': {
    instructions: 'Did she and someone in the burst genuinely share a fun, funny, or memorable moment together? Default to no; ordinary chat or a single haha does not count.',
    type: 'boolean',
  },
  'slight': {
    instructions: 'Did someone in the burst treat her unkindly, dismissively, or disrespectfully? Default to no; ordinary chat and friendly teasing do not count.',
    type: 'boolean',
  },
} as const satisfies DecisionQuestions

interface Burst {
  events: readonly Entry<'event'>[]
  senderId: string
}

type Questions = typeof QUESTIONS

const REASONS: Readonly<Record<FeelingKind, { mood: string, opinion: string }>> = {
  'broken promise': {
    mood: 'a broken promise still weighs on you',
    opinion: 'they broke a promise',
  },
  'help': {
    mood: 'someone helped you',
    opinion: 'they helped you',
  },
  'kindness': {
    mood: 'someone was kind to you',
    opinion: 'they were kind to you',
  },
  'shared fun': {
    mood: 'you had fun with someone',
    opinion: 'you had fun together',
  },
  'slight': {
    mood: 'a slight still stings',
    opinion: 'a slight still stings',
  },
}

const MOOD_BANDS = [
  [-6, 'at the end of your patience'],
  [-2, 'low'],
  [2, 'steady'],
  [6, 'bright'],
  [Number.POSITIVE_INFINITY, 'light'],
] as const

const ORDINALS = [
  'second',
  'third',
  'fourth',
  'fifth',
  'sixth',
  'seventh',
  'eighth',
  'ninth',
  'tenth',
] as const

const reasonsOf = (kinds: readonly FeelingKind[], valueOf: (kind: FeelingKind) => number): string[] => [
  ...new Set(kinds
    .filter(kind => valueOf(kind) !== 0)
    .toSorted((left, right) => Math.abs(valueOf(right)) - Math.abs(valueOf(left)))
    .map(kind => REASONS[kind].opinion)),
].slice(0, 2)

const opinionValue = (senderId: string, base: State['opinionBase'][string], live: State['feelings']): number =>
  Object.values(base ?? {}).reduce((total, value) => total + value, 0) + live
    .filter(feeling => feeling.senderId === senderId)
    .reduce((total, feeling) => total + feeling.magnitude, 0)

const formatMemoryDate = (at: number, timeZone: string): string => new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  timeZone,
}).format(at)

const renderMemories = (memories: readonly LastingMemory[] | undefined, timeZone: string): string | undefined => {
  if (memories === undefined || memories.length === 0)
    return undefined
  const items = memories.slice(0, 2).map(memory => `${REASONS[memory.kind].opinion} (${formatMemoryDate(memory.formedAt, timeZone)}): "${escapeText(memory.quote)}"`)
  return `What stays with you: ${items.join('; ')}.`
}

const renderOpinion = (
  senderId: string,
  base: State['opinionBase'][string],
  live: State['feelings'],
  repeats: State['repeats'][string],
  memories: readonly LastingMemory[] | undefined,
  timeZone: string,
): string => {
  const opinion = opinionValue(senderId, base, live)
  const memoryLine = renderMemories(memories, timeZone)
  const standing = memoryLine === undefined
    ? reasonsOf(FEELING_KINDS, kind => base?.[kind] ?? 0)
    : []
  const lately = reasonsOf([
    ...new Set(live.map(feeling => feeling.kind)),
  ], kind => live
    .filter(feeling => feeling.kind === kind)
    .reduce((total, feeling) => total + feeling.magnitude, 0))
  const repeat = FEELING_KINDS
    .flatMap(kind => repeats?.[kind] === undefined
      ? []
      : [
          { count: repeats[kind].count + live.filter(feeling => feeling.kind === kind).length, kind },
        ])
    .toSorted((left, right) => right.count - left.count)
    .at(0)
  const clause = repeat === undefined || repeat.count < 2
    ? undefined
    : repeat.count > ORDINALS.length + 1
      ? `This keeps happening: more than ten times, ${repeat.kind} after ${repeat.kind}.`
      : `This is the ${ORDINALS[repeat.count - 2]} ${repeat.kind} in a row.`
  return [
    `How you feel about id=${senderId}: ${band(opinion, OPINION_BANDS) ?? 'neutral'}.`,
    ...memoryLine === undefined
      ? []
      : [memoryLine],
    ...standing.length === 0
      ? []
      : [`Long-standing: ${standing.join(' and ')}.`],
    ...lately.length === 0
      ? []
      : [`Lately: ${lately.join(' and ')}.`],
    ...clause === undefined
      ? []
      : [clause],
  ].join(' ')
}

const selectSenders = (state: State): string[] => {
  const active = new Set([
    ...state.feelings.map(feeling => feeling.senderId),
    ...state.relived.map(memory => memory.senderId),
  ])
  const all = [
    ...new Set([
      ...Object.keys(state.opinionBase),
      ...Object.keys(state.memories),
      ...active,
    ]),
  ]
  return all
    .toSorted((left, right) => (active.has(right)
      ? 1
      : 0) - (active.has(left)
      ? 1
      : 0)
    || (state.lastSeen[right] ?? 0) - (state.lastSeen[left] ?? 0)
    || left.localeCompare(right))
    .slice(0, RENDER_PERSON_LIMIT)
    .toSorted((left, right) => left.localeCompare(right))
}

const render = (state: State, timeZone: string): string => {
  const senders = selectSenders(state)
  const lines = [
    'What you feel:',
  ]

  for (const feeling of state.feelings) {
    const reason = REASONS[feeling.kind]
    const when = dayOf(feeling.formedAt, state.lastAt ?? feeling.formedAt, timeZone)
    lines.push(`- ${reason.mood[0].toUpperCase()}${reason.mood.slice(1)} (${when}), after: ${escapeText(feeling.quote)}`)
  }

  for (const memory of state.relived) {
    const date = formatMemoryDate(memory.formedAt, timeZone)
    lines.push(`- Seeing id=${memory.senderId} brought back a memory (${date}): ${REASONS[memory.kind].opinion} — "${escapeText(memory.quote)}"`)
  }

  for (const senderId of senders) {
    lines.push(renderOpinion(
      senderId,
      state.opinionBase[senderId],
      state.feelings.filter(feeling => feeling.senderId === senderId),
      state.repeats[senderId],
      state.memories[senderId],
      timeZone,
    ))
  }

  if (state.feelings.length === 0 && state.relived.length === 0 && senders.length === 0)
    lines.push('- Nothing weighs on you now.')

  const mood = band(state.mood, MOOD_BANDS) ?? 'steady'
  const strongest = state.feelings.toSorted((left, right) => Math.abs(right.magnitude) - Math.abs(left.magnitude)).at(0)
  lines.push(strongest === undefined
    ? `Your mood is ${mood}.`
    : `Your mood is ${mood}, because ${REASONS[strongest.kind].mood}.`)
  return systemNote('feelings', lines)
}

const createFeelings = ({ clock = systemClock, decision, journal, opinionHalfLifeDays, personality, timeZone }: FeelingsOptions): Feelings => {
  let commitEntries: Ravu['commit']
  let appraisedThrough = 0

  const folded = createFolded({
    clock,
    fold: (state, tick) => fold(state, tick, opinionHalfLifeDays),
    initialState: initialState(),
    journal,
    kinds: ['appraisal'],
  })

  const commit = async ({ events, senderId }: Burst, result: DecideResult<Questions>): Promise<void> => {
    const burst = events.map(entry => entry.id)
    const data: AppraisalData = {
      burst,
      occurredAt: Math.min(...events.map(entry => entry.data.occurredAt ?? entry.at)),
      probabilities: Object.fromEntries(FEELING_KINDS.map(kind => [kind, result.answers[kind].probability])) as Record<FeelingKind, number>,
      quote: events.at(-1)!.data.text.slice(0, QUOTE_LIMIT).toWellFormed(),
      senderId,
    }
    await commitEntries([
      {
        data,
        key: `appraisal:${burst.join(':')}`,
        kind: 'appraisal',
      },
    ])
  }

  const appraise = async (burst: Burst): Promise<boolean> => {
    const questions = Object.fromEntries(FEELING_KINDS.map(kind => [kind, QUESTIONS[kind]])) as Questions
    return appraiseWithin(clock, async signal => decide(decision, {
      input: {
        burst: burst.events.map(entry => entry.data.text),
        personality,
        sender: burst.senderId,
      },
      questions,
      signal,
    })
      .then(async result => commit(burst, result)))
  }

  return {
    context: async () => {
      await folded.sync()
      const { events, through } = await unappraised(journal, appraisedThrough)
      const bursts = [
        ...Map.groupBy(events, entry => entry.data.people[0]),
      ]
        .map(([senderId, group]) => ({
          events: group,
          senderId,
        }))
      const appraised = await Promise.all(bursts.map(async burst => appraise(burst)))
      if (appraised.every(Boolean))
        appraisedThrough = through
      return render(folded.current(), timeZone)
    },
    live: () => folded.current().feelings,
    name: 'ravu/feelings',
    opinion: async (personId) => {
      await folded.sync()
      const state = folded.current()
      return opinionValue(personId, state.opinionBase[personId], state.feelings)
    },
    setup: async (ravu) => {
      commitEntries = ravu.commit
      await folded.setup(ravu)
      appraisedThrough = folded.through()
    },
  }
}

const feelings: PluginModule = ({ keys, options, provide }) => {
  const { opinionHalfLifeDays } = optionsSchema.parse(options ?? {})
  provide(feelingsKey.key, {
    build: ({ dependsOn }) => createFeelings({
      clock: dependsOn.clock,
      decision: dependsOn.decision,
      journal: dependsOn.journal,
      opinionHalfLifeDays,
      personality: dependsOn.settings.character,
      timeZone: dependsOn.settings.timeZone,
    }),
    dependsOn: {
      clock: keys.clock,
      decision: keys.decision,
      journal: keys.journal,
      settings: keys.settings,
    },
  })
}

export default feelings
