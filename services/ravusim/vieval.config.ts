import process from 'node:process'

import { resolve } from 'node:path'

import { defineConfig, loadEnv } from 'vieval'

const without = (process.env.RAVUSIM_WITHOUT ?? 'none')
  .split(',')
  .map(item => item.trim())
  .filter(item => item !== '')

export default defineConfig({
  env: loadEnv('test', resolve(import.meta.dirname, '../..'), ''),
  models: [
    {
      aliases: [],
      id: 'ravu',
      inferenceExecutor: 'ravu',
      inferenceExecutorId: 'ravu',
      model: 'ravu',
    },
  ],
  projects: [
    {
      include: ['eval/**/*.eval.ts'],
      name: 'ravusim',
      root: '.',
      runMatrix: {
        extend: {
          without: without.length > 0
            ? without
            : ['none'],
        },
      },
    },
  ],
})
