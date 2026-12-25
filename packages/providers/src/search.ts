import { z } from 'zod'

export interface SearchOptions {
  apiKey?: string
  baseURL?: string
}

export interface WebSearchBackend {
  name: string
  needsKey: boolean
  search: (query: string, limit: number, signal?: AbortSignal) => Promise<WebSearchResult[]>
}

export interface WebSearchResult {
  description: string
  title: string
  url: string
}

const TAVILY_URL = 'https://api.tavily.com/search'
const DEEPSEEK_URL = 'https://api.deepseek.com/v1/tools/search'
const MAX_QUERY_LENGTH = 128

const tavilyAnswer = z.object({
  results: z.array(z.object({
    content: z.string().default(''),
    title: z.string().default(''),
    url: z.string().default(''),
  })).default([]),
})

const deepseekAnswer = z.object({
  results: z.array(z.object({
    summary: z.string().default(''),
    title: z.string().default(''),
    url: z.string().default(''),
  })).default([]),
})

const present = (key: string | undefined): key is string => key !== undefined && key !== ''

export const tavilyBackend = ({ apiKey, baseURL = TAVILY_URL }: SearchOptions): WebSearchBackend => {
  const ask = async (query: string, limit: number, signal?: AbortSignal, headers: Record<string, string> = {}): Promise<WebSearchResult[]> => {
    const response = await fetch(baseURL, {
      body: JSON.stringify({
        include_images: false,
        include_raw_content: false,
        max_results: limit,
        query,
      }),
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
      method: 'POST',
      signal,
    })
    if (!response.ok)
      throw new Error(`Tavily answered ${response.status}.`)
    const body = tavilyAnswer.parse(await response.json())
    return body.results.map(result => ({
      description: result.content,
      title: result.title,
      url: result.url,
    }))
  }
  return {
    name: 'tavily',
    needsKey: false,
    search: async (query, limit, signal) => {
      if (present(apiKey)) {
        try {
          return await ask(query, limit, signal, { Authorization: `Bearer ${apiKey}` })
        }
        catch {
          return ask(query, limit, signal, { 'X-Tavily-Access-Mode': 'keyless' })
        }
      }
      return ask(query, limit, signal, { 'X-Tavily-Access-Mode': 'keyless' })
    },
  }
}

export const deepseekBackend = ({ apiKey, baseURL = DEEPSEEK_URL }: SearchOptions): WebSearchBackend => ({
  name: 'deepseek',
  needsKey: true,
  search: async (query, limit, signal) => {
    if (!present(apiKey))
      throw new Error('DeepSeek needs its key: set DEEPSEEK_API_KEY or the plugin option apiKeys.deepseek.')
    const response = await fetch(baseURL, {
      body: JSON.stringify({
        count: limit,
        need_content: false,
        query: [...query].slice(0, MAX_QUERY_LENGTH).join(''),
      }),
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
      signal,
    })
    if (!response.ok)
      throw new Error(`DeepSeek answered ${response.status}.`)
    const body = deepseekAnswer.parse(await response.json())
    return body.results.map(result => ({
      description: result.summary,
      title: result.title,
      url: result.url,
    }))
  },
})
