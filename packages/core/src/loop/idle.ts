import type { Plugin } from './types'

import { tool } from '@xsai/text'

export const IDLE = 'idle'

export const idleTool = (): Plugin => ({
  name: 'ravu/idle',
  tools: () => [
    tool({
      description: 'End your turn when you have nothing more to do or say.',
      execute: () => 'ok',
      inputSchema: { type: 'object' },
      name: IDLE,
    }),
  ],
})
