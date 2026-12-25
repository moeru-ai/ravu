import type { WebSearchBackend } from '@ravu/providers'

import { deepseekBackend, tavilyBackend } from '@ravu/providers'

export const BACKENDS = ['tavily', 'deepseek'] as const

export type Backend = typeof BACKENDS[number]

export const isBackend = (value: string): value is Backend => (BACKENDS as readonly string[]).includes(value)

export const backendOf = (name: Backend, apiKey: string | undefined): WebSearchBackend => name === 'tavily'
  ? tavilyBackend({ apiKey })
  : deepseekBackend({ apiKey })
