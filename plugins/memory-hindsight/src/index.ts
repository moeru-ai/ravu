import type { PluginModule } from '@ravu/core'

import { memoryProviderKey } from '@ravu/plugin-memory'
import { z } from 'zod'

import { createHindsightMemory } from './hindsight'

export { createHindsightMemory } from './hindsight'

const optionsSchema = z.strictObject({
  apiKey: z.string().optional(),
  bank: z.string().default('ravu'),
  baseUrl: z.string().default('http://localhost:8888'),
})

const memoryHindsight: PluginModule = ({ dataDir, keys, options, provide }) => {
  const { apiKey, bank, baseUrl } = optionsSchema.parse(options ?? {})
  provide(memoryProviderKey, {
    build: ({ dependsOn }) => createHindsightMemory({
      ...(apiKey !== undefined && { apiKey }),
      bank,
      baseUrl,
      dataDir,
      journal: dependsOn.journal,
      timeZone: dependsOn.settings.timeZone,
    }),
    dependsOn: { journal: keys.journal, settings: keys.settings },
  })
}

export default memoryHindsight
