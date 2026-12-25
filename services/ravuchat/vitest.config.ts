import { defineConfig, mergeConfig } from 'vitest/config'

import shared from '../../vitest.config'

export default mergeConfig(shared, defineConfig({
  test: {
    server: {
      deps: {
        inline: ['xdg-basedir'],
      },
    },
  },
}))
