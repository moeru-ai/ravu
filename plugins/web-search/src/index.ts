import type { Plugin, PluginModule } from '@ravu/core'
import type { WebSearchBackend, WebSearchResult } from '@ravu/providers'

import { errorMessageFrom } from '@moeru/std/error'
import { resolveApiKey } from '@ravu/providers'
import { tool } from '@xsai/text'
import { z } from 'zod'

import { backendOf, BACKENDS } from './backend'

export type { WebSearchBackend, WebSearchResult } from '@ravu/providers'

const optionsSchema = z.strictObject({
  apiKeys: z.record(z.string(), z.string()).default({}),
  backends: z.array(z.enum(BACKENDS)).default(['tavily']),
})

const searchInputSchema = z.object({
  query: z.string().describe('What to search for.'),
})

const LIMIT = 5

const answer = (name: string, found: readonly WebSearchResult[]): string => {
  if (found.length === 0)
    return `${name} found nothing.`
  const lines = found.map((result, index) => `${index + 1}. ${result.title}\n   ${result.url}\n   ${result.description}`)
  return `${name} answered.\n${lines.join('\n')}`
}

const search = async (backends: readonly WebSearchBackend[], query: string, signal?: AbortSignal): Promise<string> => {
  const errors: string[] = []
  for (const backend of backends) {
    try {
      return answer(backend.name, await backend.search(query, LIMIT, signal))
    }
    catch (error) {
      errors.push(`${backend.name}: ${errorMessageFrom(error) ?? String(error)}`)
    }
  }
  throw new Error(`Every search backend failed.\n${errors.join('\n')}`)
}

const webSearchTool = (backends: readonly WebSearchBackend[]) => tool({
  description: 'Search the web for current information. The answer names the backend that answered; write the links you use into your reply.',
  execute: async ({ query }, options) => search(backends, query, options?.signal),
  inputSchema: searchInputSchema,
  name: 'web_search',
})

export interface WebSearchOptions {
  backends: readonly WebSearchBackend[]
  providerSearch: boolean
}

export const webSearch = ({ backends, providerSearch }: WebSearchOptions): Plugin => ({
  name: 'ravu/web-search',
  tools: () => providerSearch || backends.length === 0
    ? []
    : [
        webSearchTool(backends),
      ],
})

const webSearchModule: PluginModule = ({ keys, options, provide }) => {
  const parsed = optionsSchema.parse(options ?? {})
  const backends = parsed.backends.map(name => backendOf(name, resolveApiKey(name, parsed.apiKeys[name])))
  provide('@ravu/plugin-web-search', {
    build: ({ dependsOn }) => webSearch({
      backends,
      providerSearch: dependsOn.settings.providerSearch === true,
    }),
    dependsOn: {
      settings: keys.settings,
    },
  })
}

export default webSearchModule
