import type { PluginModule } from '@ravu/core'

import { providerOptionsSchema, resolveApiKey, transcriptionModel } from '@ravu/providers'
import { z } from 'zod'

const optionsSchema = providerOptionsSchema.extend({
  language: z.string().optional(),
  provider: z.string().default('openai'),
})

const sttModule: PluginModule = ({ keys, options, provide }) => {
  const parsed = optionsSchema.parse(options ?? {})
  const apiKey = resolveApiKey(parsed.provider, parsed.apiKey)
  provide(keys.transcription, {
    build: () => transcriptionModel(parsed.provider, { ...parsed, apiKey }),
    dependsOn: {},
  })
}

export default sttModule
