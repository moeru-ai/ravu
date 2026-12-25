import type { Catalog, WireApi } from '@ravu/providers'
import type { SetupTerminal } from '@ravu/setup'

import type { FileConfig, RavuHome, ResolvedProvider } from '../config'

import process from 'node:process'

import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { autocomplete, log } from '@clack/prompts'
import { chatProviders, fetchCatalog, findProvider, WIRE_APIS } from '@ravu/providers'
import { ask } from '@ravu/setup'
import { z } from 'zod'

import { hasCodexSignIn, providerOf, readConfigTable, readFileConfig, readSecretsFile, writeConfigFile } from '../config'
import { warnIfRunning } from './restart'

export interface ModelOptions {
  decision?: boolean
  fallback?: boolean
  fetch?: typeof globalThis.fetch
  reference?: string
  terminal?: SetupTerminal
}

interface Choice {
  model: ModelEntry
  provider: ResolvedProvider
}

interface ModelEntry {
  api?: WireApi
  contextWindow?: number
  id: string
  name?: string
}

const endpointModelsSchema = z.object({
  data: z.array(z.object({
    id: z.string(),
    name: z.string().optional(),
  })),
})

const endpointHeaders = (api: WireApi, key: string, headers: Record<string, string> | undefined): Record<string, string> => api === 'messages'
  ? { ...headers, 'anthropic-version': '2023-06-01', 'x-api-key': key }
  : { ...headers, authorization: `Bearer ${key}` }

export const listEndpointModels = async (
  provider: { api: WireApi, baseURL: string, headers?: Record<string, string> },
  key: string,
  fetch: typeof globalThis.fetch,
): Promise<ModelEntry[]> => {
  const baseURL = provider.baseURL.endsWith('/')
    ? provider.baseURL
    : `${provider.baseURL}/`
  const response = await fetch(new URL('models', baseURL), {
    headers: endpointHeaders(provider.api, key, provider.headers),
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok)
    throw new Error(`The provider returned ${response.status}`)
  const parsed = endpointModelsSchema.safeParse(await response.json())
  if (!parsed.success)
    throw new TypeError(`The provider returned no model list:\n${z.prettifyError(parsed.error)}`)
  return parsed.data.data.map(model => ({
    id: model.id,
    ...(model.name !== undefined && { name: model.name }),
  }))
}

const keyOf = (home: RavuHome, envKey: string): string | undefined => {
  const key = readSecretsFile(join(home.config, 'secrets.env'))[envKey] ?? process.env[envKey]
  return key === ''
    ? undefined
    : key
}

const connectedProviders = (home: RavuHome, file: FileConfig): ResolvedProvider[] => [
  ...new Set([
    ...chatProviders().map(provider => provider.name),
    ...Object.keys(file.model_providers),
  ]),
].map(name => providerOf(name, file.model_providers)).filter(provider => provider.api === 'codex'
  ? hasCodexSignIn(home.config)
  : keyOf(home, provider.envKey) !== undefined || Object.hasOwn(file.model_providers, provider.name))

const catalogModels = (catalog: Catalog | undefined, name: string, available: readonly WireApi[]): ModelEntry[] | undefined => {
  const listed = catalog?.[name]
  if (listed === undefined)
    return undefined
  return Object.entries(listed.models).flatMap(([id, model]) => {
    const api = WIRE_APIS.find(candidate => available.includes(candidate) && model.routes[candidate] !== undefined)
    const limit = model.limit?.context
    return api === undefined
      ? []
      : [
          {
            api,
            id,
            ...(typeof limit === 'number' && limit > 0
              ? { contextWindow: limit }
              : {}),
            name: model.name,
          },
        ]
  })
}

const modelsOf = async (
  home: RavuHome,
  file: FileConfig,
  provider: ResolvedProvider,
  catalog: Catalog | undefined,
  fetch: typeof globalThis.fetch,
): Promise<ModelEntry[]> => {
  if (provider.api === 'codex') {
    const listed = catalogModels(catalog, 'openai', ['responses'])
    const codex = findProvider('codex')?.chat
    return listed !== undefined && listed.length > 0
      ? listed
      : codex === undefined
        ? []
        : [
            { id: codex.model },
          ]
  }
  const listed = catalogModels(catalog, provider.name, WIRE_APIS.filter(api => provider.baseURLs[api] !== undefined))
  if (listed !== undefined && listed.length > 0)
    return listed
  const key = keyOf(home, provider.envKey)
  if (key === undefined && !Object.hasOwn(file.model_providers, provider.name))
    return []
  const baseURL = provider.baseURLs[provider.api]
  return baseURL === undefined
    ? []
    : listEndpointModels({
        api: provider.api,
        baseURL,
        ...(provider.headers !== undefined && { headers: provider.headers }),
      }, key ?? '', fetch).catch(() => [])
}

const choose = async (
  home: RavuHome,
  file: FileConfig,
  terminal: SetupTerminal,
  fetch: typeof globalThis.fetch,
  reference: string | undefined,
  current: string | undefined,
): Promise<Choice> => {
  const providers = connectedProviders(home, file)
  if (providers.length === 0)
    throw new Error('No model provider is connected. Run `ravu connect` first.')
  const catalog = await fetchCatalog(join(home.data, 'models.dev.json'), fetch)
  const choices: Choice[] = []
  for (const provider of providers) {
    for (const model of await modelsOf(home, file, provider, catalog, fetch))
      choices.push({ model, provider })
  }
  const valueOf = (choice: Choice): string => `${choice.provider.name}/${choice.model.id}`

  if (reference !== undefined) {
    const slash = reference.indexOf('/')
    if (slash <= 0 || slash === reference.length - 1)
      throw new Error(`Give the model as provider/model, not '${reference}'.`)
    const providerName = reference.slice(0, slash)
    const provider = providers.find(candidate => candidate.name === providerName)
    if (provider === undefined)
      throw new Error(`The provider '${providerName}' is not connected. Run \`ravu connect ${providerName}\` first.`)
    return choices.find(choice => valueOf(choice) === reference)
      ?? {
        model: {
          id: reference.slice(slash + 1),
        },
        provider,
      }
  }

  if (choices.length === 0)
    throw new Error('No model could be listed for the connected providers.')
  const value = await ask(autocomplete({
    ...terminal,
    ...(current !== undefined && choices.some(choice => valueOf(choice) === current) && { initialValue: current }),
    maxItems: 12,
    message: 'Model',
    options: choices.map(choice => ({
      hint: choice.model.contextWindow === undefined
        ? choice.provider.name
        : `${choice.provider.name}, ${choice.model.contextWindow} context`,
      label: choice.model.name === undefined || choice.model.name === choice.model.id
        ? choice.model.id
        : `${choice.model.name} (${choice.model.id})`,
      value: valueOf(choice),
    })),
  }))
  return choices.find(choice => valueOf(choice) === value) as Choice
}

export const modelCommand = async (home: RavuHome, options: ModelOptions): Promise<void> => {
  if (options.decision === true && options.fallback === true)
    throw new Error('Choose either --decision or --fallback, not both.')
  const terminal = options.terminal ?? {}
  const path = join(home.config, 'config.toml')
  const file = readFileConfig(path)
  const target = options.decision === true
    ? 'decision model'
    : options.fallback === true
      ? 'fallback model'
      : 'model'
  const current = {
    'decision model': file.decision,
    'fallback model': file.fallback_models[0],
    'model': file.model_provider === undefined
      ? undefined
      : { model: file.model ?? '', model_provider: file.model_provider },
  }[target]

  const { model, provider } = await choose(home, file, terminal, options.fetch ?? globalThis.fetch, options.reference, current === undefined
    ? undefined
    : `${current.model_provider}/${current.model}`)
  const wireApi = provider.api !== 'codex' && model.api !== provider.api
    ? model.api
    : undefined
  const reference = { model: model.id, model_provider: provider.name, wire_api: wireApi }
  const raw = readConfigTable(path)
  const keys: Record<string, unknown> = {
    'decision model': {
      decision: {
        ...raw.decision as object,
        ...reference,
      },
    },
    'fallback model': {
      fallback_models: [
        reference,
        ...file.fallback_models.slice(1),
      ],
    },
    'model': {
      context_window: model.contextWindow,
      model: model.id,
      model_provider: provider.name,
      wire_api: wireApi,
    },
  }[target]
  if (Object.entries(keys).some(([name, value]) => !isDeepStrictEqual(raw[name], value)))
    writeConfigFile(path, keys)
  log.success(`Her ${target} is ${model.id} on ${provider.name}.`, { output: terminal.output })
  warnIfRunning(home, terminal, target)
}
