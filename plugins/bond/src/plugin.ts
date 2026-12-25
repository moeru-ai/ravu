import type { Clock, Plugin, PluginModule, Ravu } from '@ravu/core'
import type { Journal } from '@ravu/journal'
import type { Feelings } from '@ravu/plugin-feelings'

import type { Bond } from './bonds'

import { createFolded, dayOf, systemClock, systemNote } from '@ravu/core'
import { feelingsKey, WARM_OPINION_THRESHOLD } from '@ravu/plugin-feelings'
import { tool } from '@xsai/text'
import { escapeText } from 'entities'
import { z } from 'zod'

import { fold, initialState } from './bonds'

const optionsSchema = z.strictObject({
  lock: z.strictObject({
    enabled: z.boolean().default(true),
  }).default({ enabled: true }),
  partnerText: z.string().optional(),
})

type BondOptions = z.infer<typeof optionsSchema> & {
  clock?: Clock
  feelings: Feelings
  journal: Pick<Journal, 'query'>
  timeZone: string
}

const takeBondInputSchema = z.strictObject({
  personId: z.string().min(1).describe('The Person id, including its capability prefix.'),
  reason: z.string().min(1).describe('Why you want to take this step.'),
})

const endBondInputSchema = z.strictObject({
  personId: z.string().min(1).describe('The Person id of the partner.'),
  reason: z.string().min(1).describe('Why you are ending the bond.'),
})

const NO_WARM_OPINION = 'Your regard for this person is not warm enough.'
const ALREADY_BONDED = 'A bond with this person already exists.'
const LOCKED_PERSON = 'The bond lock does not allow this person.'
const NO_BOND = 'There is no bond with this person to end.'

const render = (bonds: readonly Bond[], partnerText: string | undefined, now: number, timeZone: string): string | undefined => {
  if (bonds.length === 0)
    return undefined
  return systemNote('bond', [
    'Your bonds:',
    ...bonds.map(bond => `- You are partners with ${escapeText(bond.personId)} since ${dayOf(bond.beganAt, now, timeZone)}, because ${escapeText(bond.reason)}.`),
    ...(partnerText === undefined
      ? []
      : [
          escapeText(partnerText),
        ]),
  ])
}

const createBonds = ({ clock = systemClock, feelings, journal, lock, partnerText, timeZone }: BondOptions): Plugin => {
  let commitEntries: Ravu['commit']
  const folded = createFolded({
    clock,
    fold: (state, tick) => fold(state, tick),
    initialState: initialState(),
    journal,
    kinds: ['bond', 'event'],
  })

  const takeBond = tool({
    description: 'You may take a step toward someone when your regard for them has become warm. Nothing makes you do it.',
    execute: async ({ personId, reason }, options) => {
      if (await feelings.opinion(personId) < WARM_OPINION_THRESHOLD)
        return NO_WARM_OPINION
      if (folded.current().bonds.some(bond => bond.personId === personId))
        return ALREADY_BONDED
      if (lock.enabled && !folded.current().owners.includes(personId))
        return LOCKED_PERSON
      await commitEntries([
        {
          data: {
            action: 'begin',
            personId,
            reason,
          },
          key: options?.callId === undefined
            ? undefined
            : `bond:begin:${options.callId}`,
          kind: 'bond',
        },
      ])
      return 'ok'
    },
    inputSchema: takeBondInputSchema,
    name: 'take_bond',
  })

  const endBond = tool({
    description: 'End a bond that is already in force, and say why you are ending it.',
    execute: async ({ personId, reason }, options) => {
      if (!folded.current().bonds.some(bond => bond.personId === personId))
        return NO_BOND
      await commitEntries([
        {
          data: {
            action: 'end',
            personId,
            reason,
          },
          key: options?.callId === undefined
            ? undefined
            : `bond:end:${options.callId}`,
          kind: 'bond',
        },
      ])
      return 'ok'
    },
    inputSchema: endBondInputSchema,
    name: 'end_bond',
  })

  return {
    context: async () => {
      await folded.sync()
      return render(folded.current().bonds, partnerText, clock.now(), timeZone)
    },
    name: 'ravu/bond',
    setup: async (ravu) => {
      commitEntries = ravu.commit
      await folded.setup(ravu)
    },
    tools: () => [takeBond, endBond],
  }
}

const bond: PluginModule = ({ keys, options, provide }) => {
  const { lock, partnerText } = optionsSchema.parse(options ?? {})
  provide('@ravu/plugin-bond', {
    build: ({ dependsOn }) => createBonds({
      clock: dependsOn.clock,
      feelings: dependsOn.feelings,
      journal: dependsOn.journal,
      lock,
      partnerText,
      timeZone: dependsOn.settings.timeZone,
    }),
    dependsOn: {
      clock: keys.clock,
      feelings: feelingsKey,
      journal: keys.journal,
      settings: keys.settings,
    },
  })
}

export default bond
