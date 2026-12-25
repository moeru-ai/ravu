import { readFileSync } from 'node:fs'

import { defineConfig, mergeConfig } from 'vitest/config'

import shared from '../../vitest.config.ts'

export default mergeConfig(shared, defineConfig({
  plugins: [
    {
      enforce: 'pre',
      load: id => id.endsWith('.md') || id.endsWith('.yaml')
        ? `export default ${JSON.stringify(readFileSync(id, 'utf8'))}`
        : undefined,
      name: 'text-files',
    },
  ],
  test: {
    testTimeout: 60_000,
  },
}))
