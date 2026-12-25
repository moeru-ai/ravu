import type { Journal } from '@ravu/journal'
import type { DecisionModel } from '@xsai/decide'
import type { LanguageModel, StopCondition, Tool } from '@xsai/text'

import type { Clock } from '../host/clock'
import type { PluginModule, RavuHost } from '../host/host'
import type { Manifests, RavuSettings } from '../host/keys'

import { createRavuHost } from '../host/host'

export { call, say, scripted, stream, toolCall, user } from './model'
export type { Reply } from './model'

export interface FakeHostOptions {
  clock: Clock
  contextWindow?: number
  decision: DecisionModel
  journal: Journal
  manifests?: Manifests
  mcp?: unknown
  model: LanguageModel
  module?: PluginModule
  options?: unknown
  settings: RavuSettings
  stopWhen?: StopCondition
  tools?: readonly Tool[]
  workspace?: string
}

export const createFakeHost = async ({ clock, contextWindow, decision, journal, manifests, mcp, model, module, options, settings, stopWhen, tools, workspace }: FakeHostOptions): Promise<RavuHost> => {
  const host = createRavuHost({
    character: settings.character,
    clock,
    configHome: settings.configHome,
    contextWindow,
    decision,
    disabledSkills: settings.disabledSkills,
    home: settings.home,
    journal,
    manifests,
    mcp,
    model,
    stopWhen,
    timeZone: settings.timeZone,
    tools,
    workspace: workspace ?? settings.workspace,
  })
  if (module !== undefined)
    await host.add('testing', module, options)
  await host.start()
  return host
}
