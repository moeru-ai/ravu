import type { Journal } from '@ravu/journal'
import type { TranscriptionModel } from '@xsai/audio'
import type { DecisionModel } from '@xsai/decide'
import type { LanguageModel } from '@xsai/text'

import type { Clock } from './clock'

import { defineKey } from 'injeca'

export type Manifests = Record<string, Record<string, unknown>>

export interface RavuSettings {
  character: string
  configHome?: string
  disabledSkills?: readonly string[]
  home: string
  /** True when the model route searches the web on the server, so no `web_search` tool is needed. */
  providerSearch?: boolean
  timeZone: string
  workspace?: string
}

export const clockKey = defineKey<Clock>('@ravu/core/clock')
export const decisionKey = defineKey<DecisionModel>('@ravu/core/decision')
export const journalKey = defineKey<Pick<Journal, 'query'>>('@ravu/core/journal')
export const manifestsKey = defineKey<Manifests>('@ravu/core/manifests')
export const modelKey = defineKey<LanguageModel>('@ravu/core/model')
export const settingsKey = defineKey<RavuSettings>('@ravu/core/settings')
export const transcriptionKey = defineKey<TranscriptionModel>('@ravu/core/transcription')

export const keys = {
  clock: clockKey,
  decision: decisionKey,
  journal: journalKey,
  manifests: manifestsKey,
  model: modelKey,
  settings: settingsKey,
  transcription: transcriptionKey,
}
