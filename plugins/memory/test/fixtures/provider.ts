import type { PluginModule } from '@ravu/core'

import type { MemoryProvider } from '../../src'

import memoryModule, { memoryProviderKey } from '../../src'

export const withProvider = (memory: MemoryProvider): { module: PluginModule } => ({
  module: (context) => {
    context.provide(memoryProviderKey, {
      build: () => memory,
      dependsOn: {},
    })
    memoryModule(context)
  },
})
