import type { PluginModule } from '@ravu/core'

import { join } from 'node:path'

import { memoryProviderKey } from '@ravu/plugin-memory'
import { z } from 'zod'

import { createHonchoMemory } from './honcho'

export { createHonchoMemory } from './honcho'

const optionsSchema = z.strictObject({
  apiKey: z.string().optional(),
  baseUrl: z.string(),
  workspace: z.string().default('ravu'),
})

const memoryHoncho: PluginModule = ({ dataDir, keys, options, provide }) => {
  const { apiKey, baseUrl, workspace } = optionsSchema.parse(options ?? {})
  provide(memoryProviderKey, {
    build: ({ dependsOn }) => createHonchoMemory({
      ...(apiKey !== undefined && { apiKey }),
      baseUrl,
      journal: dependsOn.journal,
      path: join(dataDir, 'honcho.json'),
      timeZone: dependsOn.settings.timeZone,
      workspace,
    }),
    dependsOn: { journal: keys.journal, settings: keys.settings },
  })
}

export default memoryHoncho
