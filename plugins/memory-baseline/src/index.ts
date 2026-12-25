import type { PluginModule } from '@ravu/core'

import type { SqliteMemory } from './sqlite'

import { join } from 'node:path'

import { memoryProviderKey } from '@ravu/plugin-memory'
import { embeddings } from '@xsai/embed'
import { defineKey } from 'injeca'
import { z } from 'zod'

import { createSqliteMemory } from './sqlite'

export { createSqliteMemory } from './sqlite'
export type { BaselineDocument, SqliteMemory } from './sqlite'

export const memoryBaselineKey = defineKey<SqliteMemory>('@ravu/plugin-memory-baseline')

const optionsSchema = z.strictObject({
  embedding: z.strictObject({
    apiKey: z.string(),
    baseURL: z.string(),
    headers: z.record(z.string(), z.string()).optional(),
    model: z.string(),
  }).optional(),
})

const memoryBaseline: PluginModule = ({ keys, options, provide }) => {
  const { embedding } = optionsSchema.parse(options ?? {})
  provide(memoryBaselineKey, {
    build: ({ dependsOn }) => createSqliteMemory({
      ...(embedding !== undefined && {
        embedding: {
          model: embeddings(embedding),
          name: `${embedding.baseURL} ${embedding.model}`,
        },
      }),
      path: join(dependsOn.settings.home, 'memory.db'),
      timeZone: dependsOn.settings.timeZone,
    }),
    dependsOn: { settings: keys.settings },
  })
  provide(memoryProviderKey, {
    build: ({ dependsOn }) => dependsOn.baseline,
    dependsOn: { baseline: memoryBaselineKey },
  })
}

export default memoryBaseline
