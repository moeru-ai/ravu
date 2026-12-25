import type { Plugin } from '@ravu/core'

import type { Feeling } from './feelings'

import { defineKey } from 'injeca'

export interface Feelings extends Plugin {
  live: () => readonly Feeling[]
  opinion: (personId: string) => Promise<number>
}

export const WARM_OPINION_THRESHOLD = 4

export const OPINION_BANDS = [
  [-4, 'cold'],
  [-1, 'wary'],
  [1, 'neutral'],
  [WARM_OPINION_THRESHOLD, 'friendly'],
  [Number.POSITIVE_INFINITY, 'warm'],
] as const

export const feelingsKey = defineKey<Feelings>('@ravu/plugin-feelings')
