import type { Clock, Plugin, PluginModule, Ravu } from '@ravu/core'
import type { Journal } from '@ravu/journal'
import type {} from '@ravu/plugin-wakes'

import type { Parameters, State } from './sleep'

import { errorMessageFrom } from '@moeru/std/error'
import { band, createFolded, createTimer, systemClock, systemNote, systemNoteLine } from '@ravu/core'
import { foldWakes } from '@ravu/plugin-wakes'
import { tool } from '@xsai/text'
import { z } from 'zod'

import { fold, initialState } from './sleep'

export interface SleepOptions {
  clock?: Clock
  journal: Pick<Journal, 'query'>
  parameters: Parameters
}

const HOUR = 3_600_000

const sleepOptionsSchema = z.strictObject({
  repeatWakeCount: z.number().int().positive().default(3),
  rest: z.strictObject({
    plateau: z.number().positive().default(1),
    rate: z.number().positive().default(16 * HOUR),
    relief: z.number().positive().default(8 * HOUR),
  }).prefault({}),
})

const TIRED = 0.75
const VERY_TIRED = 0.99

const VERY_TIRED_TEXT = 'You are very tired. You can fall asleep now.'

const REST_BANDS: readonly (readonly [number, string])[] = [
  [TIRED, 'You are not tired.'],
  [VERY_TIRED, 'You are tired.'],
  [Number.POSITIVE_INFINITY, VERY_TIRED_TEXT],
]

const isAsleep = (state: State, now: number): boolean =>
  state.asleepUntil !== undefined && state.woke === undefined && now < state.asleepUntil

const render = (state: State, now: number, format: Intl.DateTimeFormat, plateau: number): string | undefined => {
  if (isAsleep(state, now)) {
    return systemNote('sleep', [
      `You are asleep until ${format.format(state.asleepUntil)}.`,
      'What arrives waits in the Journal until you wake.',
    ])
  }
  const rest = band(state.rest / plateau, REST_BANDS)
  return rest === undefined
    ? undefined
    : systemNoteLine('sleep', rest)
}

const createSleep = ({ clock = systemClock, journal, parameters }: SleepOptions): Plugin => {
  const format = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    hour: '2-digit',
    hourCycle: 'h23',
    minute: '2-digit',
    month: 'short',
    timeZone: parameters.timeZone,
    weekday: 'short',
  })
  let commitEntries: Ravu['commit']
  let ending = false
  const timer = createTimer(clock)
  const tiredTimer = createTimer(clock)

  let finish: (reason: 'time' | 'wake' | 'woken') => Promise<void> = async () => {}

  let armTired: (state: State) => void = () => {}

  const arm = (state: State): void => {
    armTired(state)
    const until = state.asleepUntil
    if (until === undefined || state.woke !== undefined) {
      timer.clear()
    }
    else {
      timer.arm(until, () => {
        void finish('time').catch(error => console.warn('[ravu] ending sleep failed:', errorMessageFrom(error)))
      })
    }
  }

  const folded = createFolded({
    afterEntry: async (state) => {
      if (state.woke !== undefined) {
        await finish(state.woke)
        return
      }
      arm(state)
    },
    afterSync: arm,
    clock,
    fold: (state, tick) => fold(state, tick, parameters),
    initialState: initialState(),
    journal,
    kinds: ['event', 'sleep', 'wake'],
  })

  armTired = (state) => {
    const left = VERY_TIRED * parameters.rest.plateau - state.rest
    if (isAsleep(state, clock.now()) || left <= 0 || state.lastAt === undefined) {
      tiredTimer.clear()
      return
    }
    const due = state.lastAt + Math.ceil(left * parameters.rest.rate)
    tiredTimer.arm(due, () => {
      void commitEntries([
        {
          data: { capability: 'ravu/sleep', text: VERY_TIRED_TEXT },
          key: `sleep-tired:${due}`,
          kind: 'event',
        },
      ])
        .then(async () => folded.sync())
        .then(() => arm(folded.current()))
        .catch(error => console.warn('[ravu] the tired wake failed:', errorMessageFrom(error)))
    })
  }

  finish = async (reason) => {
    if (ending)
      return
    ending = true
    try {
      const { asleepUntil, awakeAt } = folded.current()
      if (asleepUntil === undefined)
        return
      const startedAt = awakeAt ?? asleepUntil
      await commitEntries([
        {
          data: {
            reason: 'awake',
            until: Math.min(clock.now(), asleepUntil),
          },
          key: `defer:awake:${startedAt}:${asleepUntil}`,
          kind: 'defer',
        },
        {
          data: { phase: 'end', reason },
          key: `sleep-end:${startedAt}:${asleepUntil}`,
          kind: 'sleep',
        },
      ])
      await folded.sync()
    }
    finally {
      ending = false
      arm(folded.current())
    }
  }

  const sleep = tool({
    description: `Go to sleep when you are very tired. You sleep until you are rested, at most ${parameters.rest.relief / HOUR} hours, or until an earlier Wake you have set. Messages wait in the Journal. A message from the owner wakes you, and so does anyone else writing to you ${parameters.repeatWakeCount} times; woken early, you stay tired.`,
    execute: async () => {
      await folded.sync()
      const now = clock.now()
      const state = folded.current()
      if (state.asleepUntil !== undefined && state.woke === undefined) {
        return `You are already asleep until ${format.format(state.asleepUntil)}.`
      }
      if (state.rest < VERY_TIRED * parameters.rest.plateau)
        return 'You are not tired enough to fall asleep yet.'
      const nextAt = foldWakes(await journal.query({
        kinds: ['wake'],
      })).flatMap(wake => wake.phase === 'pending' && wake.nextAt > now
        ? [wake.nextAt]
        : [])
      const until = Math.min(now + Math.ceil(state.rest * parameters.rest.relief), ...nextAt)
      await commitEntries([
        {
          data: {
            reason: 'asleep',
            until,
          },
          key: `defer:asleep:${now}:${until}`,
          kind: 'defer',
        },
        {
          data: { phase: 'start', until },
          key: `sleep:${now}`,
          kind: 'sleep',
        },
      ])
      await folded.sync()
      arm(folded.current())
      return `You are asleep until ${format.format(until)}.`
    },
    inputSchema: {
      properties: {},
      type: 'object',
    },
    name: 'sleep',
  })

  return {
    context: async () => {
      await folded.sync()
      return render(folded.current(), clock.now(), format, parameters.rest.plateau)
    },
    name: 'ravu/sleep',
    setup: async (ravu) => {
      commitEntries = ravu.commit
      await folded.setup(ravu)
      const woke = folded.current().woke
      if (woke !== undefined)
        await finish(woke)
      arm(folded.current())
      return () => {
        timer.clear()
        tiredTimer.clear()
      }
    },
    tools: () => [sleep],
  }
}

const sleepModule: PluginModule = ({ keys, options, provide }) => {
  const parsed = sleepOptionsSchema.parse(options ?? {})
  provide('@ravu/plugin-sleep', {
    build: ({ dependsOn }) => createSleep({
      clock: dependsOn.clock,
      journal: dependsOn.journal,
      parameters: {
        ...parsed,
        timeZone: dependsOn.settings.timeZone,
      },
    }),
    dependsOn: {
      clock: keys.clock,
      journal: keys.journal,
      settings: keys.settings,
    },
  })
}

export default sleepModule
