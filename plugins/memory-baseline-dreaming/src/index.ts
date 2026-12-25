import type { PluginModule } from '@ravu/core'

import { memoryBaselineKey } from '@ravu/plugin-memory-baseline'
import { wikiKey } from '@ravu/plugin-memory-baseline-wiki'
import { optional } from 'injeca'
import { z } from 'zod'

import { createDream } from './dream'

const optionsSchema = z.strictObject({
  deepAfter: z.number().positive().default(3 * 3_600_000),
})

const dreaming: PluginModule = ({ keys, options, provide }) => {
  const { deepAfter } = optionsSchema.parse(options ?? {})
  provide('@ravu/plugin-memory-baseline-dreaming', {
    build: ({ dependsOn }) => dependsOn.settings.workspace === undefined
      ? undefined
      : createDream({
          clock: dependsOn.clock,
          deepAfter,
          journal: dependsOn.journal,
          memory: dependsOn.baseline,
          model: dependsOn.model,
          timeZone: dependsOn.settings.timeZone,
          ...(dependsOn.wiki?.value === undefined
            ? {}
            : { wiki: dependsOn.wiki.value }),
          workspace: dependsOn.settings.workspace,
        }),
    dependsOn: {
      baseline: memoryBaselineKey,
      clock: keys.clock,
      journal: keys.journal,
      model: keys.model,
      settings: keys.settings,
      wiki: optional(wikiKey),
    },
  })
}

export default dreaming
