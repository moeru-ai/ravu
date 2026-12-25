import type { Provider as CatalogProvider } from '@xsai-ext/providers/core'

import anthropic from '@xsai-ext/providers-data/anthropic'
import deepseek from '@xsai-ext/providers-data/deepseek'
import openai from '@xsai-ext/providers-data/openai'
import opencodeGo from '@xsai-ext/providers-data/opencode-go'
import openrouter from '@xsai-ext/providers-data/openrouter'

export type BaseURLs = Partial<Record<WireApi, string>>

export type ChatPart = CodexChat | HttpChat

export interface CodexChat {
  api: 'codex'
  model: string
}

export interface CustomProvider {
  api: WireApi
  baseURLs: BaseURLs
  envKey: string
  headers?: Record<string, string>
  name: string
}

export interface HttpChat {
  api: WireApi
  baseURLs: BaseURLs
  embeddingModel?: string
  envKey: string
  headers?: () => Record<string, string>
  model: string
}

export interface ListedProvider {
  envKey?: string
  hint: string
  provider: Provider
}

export type Part = 'image' | 'search' | 'stt' | 'tts'

export interface Provider {
  chat?: ChatPart
  image?: true
  name: string
  search?: SearchPart
  stt?: true
  tts?: true
}

export interface SearchPart {
  envKey?: string
  optional?: boolean
  server?: ServerSearchTool
}

export interface ServerSearchTool {
  [key: string]: unknown
  type: string
}

export type WireApi = 'chat' | 'messages' | 'responses'

export const WIRE_APIS = ['responses', 'messages', 'chat'] as const satisfies readonly WireApi[]

const ANTHROPIC_SEARCH: ServerSearchTool = { name: 'web_search', type: 'web_search_20250305' }

const withSlash = (url: string): string => url.endsWith('/')
  ? url
  : `${url}/`

export const BUILTIN_CATALOG: Readonly<Record<string, CatalogProvider>> = {
  anthropic,
  deepseek,
  openai,
  'opencode-go': opencodeGo,
  openrouter,
}

const httpChat = (id: keyof typeof BUILTIN_CATALOG, api: WireApi, model: string, extra?: Partial<HttpChat>): HttpChat => {
  const listed = BUILTIN_CATALOG[id]
  const baseURLs: BaseURLs = {}
  for (const wireApi of WIRE_APIS) {
    const baseURL = listed.defaults?.[wireApi]?.baseURL
    if (baseURL !== undefined)
      baseURLs[wireApi] = withSlash(baseURL)
  }
  return {
    api,
    baseURLs,
    envKey: listed.env[0],
    model,
    ...extra,
  }
}

export const PROVIDERS: readonly Provider[] = [
  {
    chat: httpChat('openai', 'responses', 'gpt-6-luna', { embeddingModel: 'text-embedding-3-small' }),
    image: true,
    name: 'openai',
    search: {
      server: { type: 'web_search' },
    },
    stt: true,
    tts: true,
  },
  {
    chat: httpChat('anthropic', 'messages', 'claude-haiku-5-5'),
    name: 'anthropic',
    search: { server: ANTHROPIC_SEARCH },
  },
  {
    chat: httpChat('deepseek', 'messages', 'deepseek-flash'),
    name: 'deepseek',
    search: {},
    stt: true,
    tts: true,
  },
  {
    chat: httpChat('openrouter', 'responses', 'openai/gpt-4.1-mini', { embeddingModel: 'openai/text-embedding-3-small' }),
    name: 'openrouter',
    search: {
      server: { type: 'openrouter:web_search' },
    },
  },
  {
    chat: httpChat('opencode-go', 'responses', 'gpt-6-luna', {
      headers: () => ({
        'User-Agent': 'ravu',
        'x-opencode-session': crypto.randomUUID(),
      }),
    }),
    name: 'opencode-go',
  },
  {
    name: 'tavily',
    search: { envKey: 'TAVILY_API_KEY', optional: true },
  },
  {
    name: 'edge',
    tts: true,
  },
  {
    chat: { api: 'codex', model: 'gpt-6-luna' },
    name: 'codex',
  },
]

export const findProvider = (name: string): Provider | undefined => PROVIDERS.find(provider => provider.name === name)

export const httpChatOf = (provider: Provider | undefined): HttpChat | undefined => provider?.chat?.api === 'codex'
  ? undefined
  : provider?.chat

export const baseURLOf = (part: Part, name: string, given: string | undefined): string => {
  const provider = findProvider(name)
  const chat = provider?.[part] === true
    ? httpChatOf(provider)
    : undefined
  const baseURL = given ?? chat?.baseURLs[chat.api]
  if (baseURL === undefined)
    throw new TypeError(`Unknown ${part} provider '${name}': give a baseURL.`)
  return baseURL
}

export const chatProviders = (): readonly Provider[] => PROVIDERS.filter(provider => provider.chat !== undefined)

export const envKeyOf = (provider: Provider): string | undefined => httpChatOf(provider)?.envKey ?? provider.search?.envKey

export const keyIsOptional = (provider: Provider): boolean => provider.search?.optional === true

const keyState = (provider: Provider, environment: Record<string, string | undefined>): { hint: string, rank: number } => {
  const envKey = envKeyOf(provider)
  const present = envKey !== undefined && (environment[envKey] ?? '') !== ''
  if (present)
    return { hint: 'key present', rank: 1 }
  if (envKey === undefined || keyIsOptional(provider))
    return { hint: 'no key', rank: 0 }
  return { hint: `needs ${envKey}`, rank: 2 }
}

export const providersWith = (part: Part, environment: Record<string, string | undefined>): ListedProvider[] => PROVIDERS
  .filter(provider => provider[part] !== undefined)
  .map((provider) => {
    const { hint, rank } = keyState(provider, environment)
    return { hint, provider, rank }
  })
  .toSorted((left, right) => left.rank - right.rank || left.provider.name.localeCompare(right.provider.name))
  .map(({ hint, provider }) => ({
    envKey: envKeyOf(provider),
    hint,
    provider,
  }))
