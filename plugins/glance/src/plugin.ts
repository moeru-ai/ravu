import type { Clock, Plugin, PluginModule, Ravu } from '@ravu/core'
import type { Journal } from '@ravu/journal'
import type { Feelings } from '@ravu/plugin-feelings'
import type { DecisionModel, DecisionQuestions } from '@xsai/decide'

import type { PendingPreview, State } from './glance'

import { errorMessageFrom } from '@moeru/std/error'
import { band, createFolded, createTimer, decideWithin, systemClock } from '@ravu/core'
import { feelingsKey, OPINION_BANDS } from '@ravu/plugin-feelings/key'
import { decide } from '@xsai/decide'
import { optional } from 'injeca'
import { z } from 'zod'

import {
  DEFAULT_QUIET_GAP_MS,
  fold,
  GLANCE_CAPABILITY,
  GLANCE_TEXT,
  initialState,
  nextGlance,
  PREVIEW_EVENT_NAME,
} from './glance'

export const DECISION_TIMEOUT_MS = 30_000

const optionsSchema = z.strictObject({
  quietGapMs: z.number().nonnegative().default(DEFAULT_QUIET_GAP_MS),
})

export interface GlanceOptions {
  clock?: Clock
  decision: DecisionModel
  feelings?: Feelings
  journal: Pick<Journal, 'query'>
  personality: string
  quietGapMs: number
}

const QUESTIONS = {
  glance: {
    instructions: [
      'Should she stop what she is doing to open this group chat right now? Judge only whether it is worth looking now, never whether she should reply. Most group messages can wait; say no unless there is a clear reason to look now.',
      'Yes when: someone is replying to her, referring to her, or implicitly following up on something she said, the owner needs her attention, or a specific topic she genuinely cares about just came up.',
      'No for: short reactions, stickers, single-word messages, or routine banter between others even if she knows or likes them.',
    ].join(' '),
    type: 'boolean',
  },
} as const satisfies DecisionQuestions

const createGlance = ({ clock = systemClock, decision, feelings, journal, personality, quietGapMs }: GlanceOptions): Plugin => {
  let commitEntries: Ravu['commit']
  let judging = false
  let stopped = false
  const timer = createTimer(clock)

  let evaluate: () => Promise<void> = async () => {}

  const arm = (state: State): void => {
    if (stopped || judging)
      return
    const next = nextGlance(state, clock.now(), quietGapMs)
    if (next.ready !== undefined) {
      timer.clear()
      void evaluate().catch(error => console.warn('[ravu] the glance failed:', errorMessageFrom(error)))
      return
    }
    if (next.dueAt === undefined) {
      timer.clear()
    }
    else {
      timer.arm(next.dueAt, () => {
        void evaluate().catch(error => console.warn('[ravu] the glance failed:', errorMessageFrom(error)))
      })
    }
  }

  const folded = createFolded({
    afterEntry: arm,
    afterSync: arm,
    clock,
    fold,
    initialState: initialState(),
    journal,
    kinds: [
      'defer',
      'erase',
      'event',
      'glance',
      'message',
      'turn',
    ],
  })

  const opinionsFor = async (previews: readonly PendingPreview[]): Promise<Record<string, string> | undefined> => {
    if (feelings === undefined)
      return undefined
    const senders = [
      ...new Set(previews.flatMap(preview => preview.people)),
    ]
    if (senders.length === 0)
      return undefined
    const entries = await Promise.all(senders.map(async sender => [
      sender,
      band(await feelings.opinion(sender), OPINION_BANDS) ?? 'neutral',
    ] as const))
    return Object.fromEntries(entries)
  }

  const ask = async (previews: readonly PendingPreview[]): Promise<{ answer: boolean, probability: number }> => {
    const opinions = await opinionsFor(previews)
    const result = await decideWithin(clock, DECISION_TIMEOUT_MS, async signal => decide(decision, {
      input: {
        ...(opinions !== undefined && { opinions }),
        personality,
        previews: previews.map(preview => preview.text),
      },
      questions: QUESTIONS,
      signal,
    }))
    if (result === undefined)
      throw new Error('The glance decision timed out.')
    const { probability } = result.answers.glance
    return {
      answer: probability >= 0.5,
      probability,
    }
  }

  evaluate = async (): Promise<void> => {
    if (stopped || judging)
      return
    judging = true
    try {
      await folded.sync()
      const next = nextGlance(folded.current(), clock.now(), quietGapMs)
      if (next.ready === undefined)
        return
      const { previews, scene } = next.ready
      const events = previews.map(preview => preview.id)
      const key = `glance:${events.join(':')}`
      try {
        const { answer, probability } = await ask(previews)
        if (stopped)
          return
        await folded.sync()
        const stillWaiting = answer
          && !folded.current().turning
          && (folded.current().scenes[scene]?.previews.some(preview => events.includes(preview.id)) ?? false)
        await commitEntries([
          {
            data: { answer, events, probability, scene },
            key,
            kind: 'glance',
          },
          ...(stillWaiting
            ? [
                {
                  data: { capability: GLANCE_CAPABILITY, text: GLANCE_TEXT },
                  key: `glance-wake:${events.join(':')}`,
                  kind: 'event' as const,
                },
              ]
            : []),
        ])
      }
      catch (error) {
        if (stopped)
          return
        await commitEntries([
          {
            data: { error: errorMessageFrom(error) ?? String(error), events, scene },
            key,
            kind: 'glance',
          },
        ])
      }
      await folded.sync()
    }
    finally {
      judging = false
      if (!stopped)
        arm(folded.current())
    }
  }

  return {
    name: 'ravu/glance',
    setup: async (ravu) => {
      stopped = false
      commitEntries = ravu.commit
      await folded.setup(ravu)
      if ((folded.current().previewDeferralUntil ?? 0) <= clock.now()) {
        await commitEntries([
          {
            data: {
              eventName: PREVIEW_EVENT_NAME,
              reason: 'waiting for a glance',
              until: Number.MAX_SAFE_INTEGER,
            },
            key: `defer:glance:${clock.now()}`,
            kind: 'defer',
          },
        ])
        await folded.sync()
      }
      arm(folded.current())
      return () => {
        stopped = true
        timer.clear()
      }
    },
  }
}

const glance: PluginModule = ({ keys, options, provide }) => {
  const { quietGapMs } = optionsSchema.parse(options ?? {})
  provide('@ravu/plugin-glance', {
    build: ({ dependsOn }) => createGlance({
      clock: dependsOn.clock,
      decision: dependsOn.decision,
      feelings: dependsOn.feelings?.value,
      journal: dependsOn.journal,
      personality: dependsOn.settings.character,
      quietGapMs,
    }),
    dependsOn: {
      clock: keys.clock,
      decision: keys.decision,
      feelings: optional(feelingsKey),
      journal: keys.journal,
      settings: keys.settings,
    },
  })
}

export default glance
