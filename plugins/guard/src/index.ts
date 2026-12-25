import type { PluginModule } from '@ravu/core'

import { createGuard } from './plugin'

export { createClassifier } from './classifier'
export type { ClassifierOptions, ShellCall, Verdict } from './classifier'
export { createGuard } from './plugin'
export type { Guard, GuardOptions } from './plugin'
export { isReadOnly } from './safe'

const guardModule: PluginModule = ({ keys, provide }) => {
  provide('@ravu/plugin-guard', {
    build: ({ dependsOn }) => createGuard({
      clock: dependsOn.clock,
      decision: dependsOn.decision,
      journal: dependsOn.journal,
      workspace: dependsOn.settings.workspace,
    }).plugin,
    dependsOn: {
      clock: keys.clock,
      decision: keys.decision,
      journal: keys.journal,
      settings: keys.settings,
    },
  })
}

export default guardModule
