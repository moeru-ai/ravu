import type { Clock, Plugin, PluginModule, Ravu } from '@ravu/core'
import type { Journal } from '@ravu/journal'

import type { NeedKind, Parameters, State } from './needs'

import { errorMessageFrom } from '@moeru/std/error'
import { band, createFolded, createTimer, systemClock, systemNote } from '@ravu/core'
import { feelingStrength } from '@ravu/plugin-feelings/fold'
import { feelingsKey } from '@ravu/plugin-feelings/key'
import { optional } from 'injeca'
import { z } from 'zod'

import { fold, initialState, NEED_KINDS, PRESSURE_CAPABILITY, PRESSURE_TEXT, pressureWake } from './needs'

export interface NeedsOptions {
  clock?: Clock
  feelings: () => number
  journal: Pick<Journal, 'query'>
  parameters: Parameters
}

const limitsSchema = z.strictObject({
  minGapMs: z.number().nonnegative().optional(),
  quietHours: z.strictObject({
    from: z.number().int().min(0).max(23),
    to: z.number().int().min(0).max(23),
  }).optional(),
})

const needsOptionsSchema = z.strictObject({
  limits: limitsSchema.optional(),
  pressure: z.strictObject({
    calmMeanMs: z.number().positive().optional(),
    feelingScale: z.number().positive().optional(),
    urgentMeanMs: z.number().positive().optional(),
  }).optional(),
})

const NEED_BANDS: Readonly<Record<NeedKind, readonly (readonly [number, string | undefined])[]>> = {
  autonomy: [
    [0.5, undefined],
    [0.8, 'you have not done anything of your own for a while'],
    [Number.POSITIVE_INFINITY, 'you have not done anything of your own for a long time'],
  ],
  connection: [
    [0.5, undefined],
    [0.8, 'you have not talked with anyone for a while'],
    [Number.POSITIVE_INFINITY, 'you have not talked with anyone for a long time'],
  ],
}

const render = (state: State): string | undefined => {
  const needs = NEED_KINDS.flatMap((kind) => {
    const text = band(state.needs[kind], NEED_BANDS[kind])
    return text === undefined
      ? []
      : [text]
  })
  if (needs.length === 0)
    return undefined
  return systemNote('needs', [
    'What you need:',
    ...needs.map(need => `- ${need[0].toUpperCase()}${need.slice(1)}.`),
  ])
}

const createNeeds = ({ clock = systemClock, feelings, journal, parameters }: NeedsOptions): Plugin => {
  let commitEntries: Ravu['commit']
  const timer = createTimer(clock)

  let firePressure: () => Promise<void> = async () => {}

  const armPressure = (state: State): void => {
    const due = state.nextPressureAt
    if (due === undefined) {
      timer.clear()
    }
    else {
      timer.arm(due, () => {
        void firePressure().catch(error => console.warn('[ravu] the pressure wake failed:', errorMessageFrom(error)))
      })
    }
  }

  const folded = createFolded({
    afterEntry: armPressure,
    afterSync: armPressure,
    clock,
    fold: (state, tick) => fold(state, tick, parameters, feelings()),
    initialState: initialState(),
    journal,
    kinds: [
      'event',
      'message',
      'sleep',
      'step',
      'turn',
    ],
  })

  firePressure = async (): Promise<void> => {
    await folded.sync()
    const due = folded.current().nextPressureAt
    if (due !== undefined && due <= clock.now()) {
      const [stored] = await commitEntries([
        {
          data: { capability: PRESSURE_CAPABILITY, text: PRESSURE_TEXT },
          key: `pressure-wake:${due}`,
          kind: 'event',
        },
      ])
      if (stored?.kind === 'event') {
        await folded.sync()
      }
      else {
        await folded.apply({
          at: due,
          entry: pressureWake(due),
        })
      }
    }
    armPressure(folded.current())
  }

  return {
    context: async () => {
      await folded.sync()
      return render(folded.current())
    },
    name: 'ravu/needs',
    setup: async (ravu) => {
      commitEntries = ravu.commit
      await folded.setup(ravu)
      armPressure(folded.current())
      return timer.clear
    },
  }
}

const needs: PluginModule = ({ keys, options, provide }) => {
  const parsed = needsOptionsSchema.parse(options ?? {})
  provide('@ravu/plugin-needs', {
    build: ({ dependsOn }) => createNeeds({
      clock: dependsOn.clock,
      feelings: () => feelingStrength(dependsOn.feelings?.value.live() ?? []),
      journal: dependsOn.journal,
      parameters: {
        limits: parsed.limits,
        pressure: parsed.pressure,
        timeZone: dependsOn.settings.timeZone,
      },
    }),
    dependsOn: {
      clock: keys.clock,
      feelings: optional(feelingsKey),
      journal: keys.journal,
      settings: keys.settings,
    },
  })
}

export default needs
