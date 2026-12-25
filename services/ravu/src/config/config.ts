import type { BaseURLs, CustomProvider, ServerSearchTool, WireApi } from '@ravu/providers'
import type { RavuHome } from '@ravu/setup/home'
import type { LanguageModel } from '@xsai/text'

import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { env } from 'node:process'

import { findProvider, httpChatOf, WIRE_APIS } from '@ravu/providers'
import { expandVariables, readSecretsFile } from '@ravu/setup/home'
import { chat } from '@xsai/text-chat'
import { messages } from '@xsai/text-messages'
import { responses } from '@xsai/text-responses'
import { stringify } from 'smol-toml'
import { z } from 'zod'

import { writeFileAtomic } from '../atomic'
import { codexLanguageModel } from './codex'

export type { RavuHome } from '@ravu/setup/home'
export { readSecretsFile, resolveRavuHome } from '@ravu/setup/home'

const headersSchema = z.record(z.string(), z.string())
const contextWindowSchema = z.number().int().positive().optional()
const providerNameSchema = z.string().min(1)
const decisionTypeSchema = z.enum(['chat', 'decisions', 'systemone'])
const subscriptionSchema = z.strictObject({
  arguments: z.record(z.string(), z.unknown()).optional(),
  delivery: z.enum(['poll', 'push']).optional(),
  name: z.string(),
})
export const mcpServerConfigSchema = z.union([
  z.strictObject({
    args: z.array(z.string()).optional(),
    command: z.string().min(1),
    cwd: z.string().optional(),
    enabled: z.boolean().optional(),
    env: headersSchema.optional(),
    subscriptions: z.array(subscriptionSchema).optional(),
  }),
  z.strictObject({
    enabled: z.boolean().optional(),
    headers: headersSchema.optional(),
    subscriptions: z.array(subscriptionSchema).optional(),
    url: z.string().min(1),
  }),
])
const wireApiSchema = z.enum(['chat', 'messages', 'responses'])
const modelReferenceSchema = z.strictObject({
  model: z.string().min(1),
  model_provider: providerNameSchema,
  reasoning_effort: z.string().optional(),
  wire_api: wireApiSchema.optional(),
})
const fileProviderSchema = z.strictObject({
  base_url: z.union([
    z.string().min(1),
    z.partialRecord(wireApiSchema, z.string().min(1)),
  ]),
  env_key: z.string().min(1).default('RAVU_MODEL_API_KEY'),
  http_headers: headersSchema.optional(),
  wire_api: wireApiSchema.optional(),
})
export const fileConfigSchema = z.strictObject({
  character: z.string().min(1).optional(),
  context_window: contextWindowSchema,
  decision: modelReferenceSchema.extend({
    type: decisionTypeSchema.optional(),
  }).optional(),
  fallback_models: z.array(modelReferenceSchema).default([]),
  mcp_servers: z.record(z.string(), mcpServerConfigSchema).default({}),
  model: z.string().min(1).optional(),
  model_provider: providerNameSchema.optional(),
  model_providers: z.record(z.string(), fileProviderSchema).default({}),
  plugins: z.record(z.string(), z.union([
    z.boolean(),
    z.looseObject({
      enabled: z.boolean().optional(),
    }),
  ])).default({}),
  reasoning_effort: z.string().optional(),
  skills: z.strictObject({
    disabled: z.array(z.string()).default([]),
  }).default({ disabled: [] }),
  time_zone: z.string().default('UTC'),
  wire_api: wireApiSchema.optional(),
  workspace: z.string().optional(),
})

export type FileConfig = z.infer<typeof fileConfigSchema>

export const pluginOptions = (configured: ConfigFile['plugins'][string] | undefined): Record<string, unknown> =>
  typeof configured === 'object'
    ? Object.fromEntries(Object.entries(configured).filter(([key]) => key !== 'enabled'))
    : {}

export type McpServerConfig = z.infer<typeof mcpServerConfigSchema>

export type ModelConfig = {
  api: 'codex'
  contextWindow?: number
  model: string
  provider: string
  reasoningEffort?: string
} | {
  api: WireApi
  apiKey: string
  baseURL: string
  contextWindow?: number
  headers?: Record<string, string>
  model: string
  provider: string
  reasoningEffort?: string
}

export type ResolvedProvider = CustomProvider | { api: 'codex', name: string }

const fileProviderOf = (name: string, fromFile: FileConfig['model_providers'][string]): CustomProvider => {
  const baseURLs: BaseURLs = typeof fromFile.base_url === 'string'
    ? { [fromFile.wire_api ?? 'responses']: fromFile.base_url }
    : fromFile.base_url
  const api = fromFile.wire_api ?? WIRE_APIS.find(candidate => baseURLs[candidate] !== undefined)
  if (api === undefined || baseURLs[api] === undefined)
    throw new Error(`The model provider '${name}' has no base_url for wire_api '${api}'.`)
  return {
    api,
    baseURLs,
    envKey: fromFile.env_key,
    ...(fromFile.http_headers !== undefined && { headers: fromFile.http_headers }),
    name,
  }
}

export const providerOf = (name: string, providers: FileConfig['model_providers']): ResolvedProvider => {
  if (Object.hasOwn(providers, name))
    return fileProviderOf(name, providers[name])
  const builtIn = findProvider(name)
  if (builtIn === undefined)
    throw new Error(`Unknown model provider '${name}'. Add a [model_providers.${name}] table to config.toml.`)
  if (builtIn.chat?.api === 'codex')
    return { api: 'codex', name }
  const chat = httpChatOf(builtIn)
  if (chat === undefined)
    throw new Error(`The model provider '${name}' has no chat model.`)
  return {
    api: chat.api,
    baseURLs: chat.baseURLs,
    envKey: chat.envKey,
    ...(chat.headers !== undefined && {
      headers: chat.headers(),
    }),
    name,
  }
}

const effortOf = ({ reasoning_effort }: { reasoning_effort?: string }): { reasoningEffort?: string } =>
  reasoning_effort === undefined
    ? {}
    : { reasoningEffort: reasoning_effort }

const resolveModel = (
  reference: { model: string, model_provider: string, reasoning_effort?: string, wire_api?: WireApi },
  providers: FileConfig['model_providers'],
): ModelConfig => {
  const provider = providerOf(reference.model_provider, providers)
  if (provider.api === 'codex') {
    return {
      api: 'codex',
      model: reference.model,
      provider: provider.name,
      ...effortOf(reference),
    }
  }
  const api = reference.wire_api ?? provider.api
  const baseURL = provider.baseURLs[api]
  if (baseURL === undefined)
    throw new Error(`The model provider '${provider.name}' has no base_url for wire_api '${api}'.`)
  return {
    api,
    apiKey: `\${${provider.envKey}}`,
    baseURL,
    ...(provider.headers !== undefined && { headers: provider.headers }),
    model: reference.model,
    provider: provider.name,
    ...effortOf(reference),
  }
}

export const resolveModelReference = (reference: string, providers: FileConfig['model_providers']): ModelConfig => {
  const slash = reference.indexOf('/')
  if (slash <= 0 || slash === reference.length - 1)
    throw new Error(`Give the model as provider/model, not '${reference}'.`)
  return resolveModel({
    model: reference.slice(slash + 1),
    model_provider: reference.slice(0, slash),
  }, providers)
}

const configFileSchema = fileConfigSchema.transform((file) => {
  if (file.model !== undefined && file.model_provider === undefined)
    throw new Error('config.toml has a model but no model_provider.')
  const decision = file.decision === undefined
    ? undefined
    : {
        ...resolveModel(file.decision, file.model_providers),
        ...(file.decision.type !== undefined && { type: file.decision.type }),
      }
  return {
    ...(file.character !== undefined && { character: file.character }),
    ...(decision !== undefined && { decision }),
    disabledSkills: file.skills.disabled,
    fallbackModels: file.fallback_models.map(reference => resolveModel(reference, file.model_providers)),
    mcpServers: file.mcp_servers,
    ...(file.model !== undefined && file.model_provider !== undefined && {
      model: {
        ...resolveModel({
          model: file.model,
          model_provider: file.model_provider,
          reasoning_effort: file.reasoning_effort,
          wire_api: file.wire_api,
        }, file.model_providers),
        ...(file.context_window !== undefined && { contextWindow: file.context_window }),
      },
    }),
    plugins: file.plugins,
    timeZone: file.time_zone,
    ...(file.workspace !== undefined && { workspace: file.workspace }),
  }
})

export type ConfigFile = z.output<typeof configFileSchema>

export type DecisionConfig = NonNullable<ConfigFile['decision']>

export const serverSearch = (config: Pick<ModelConfig, 'api' | 'provider'>): ServerSearchTool | undefined =>
  findProvider(config.provider)?.chat?.api === config.api
    ? findProvider(config.provider)?.search?.server
    : undefined

export const createLanguageModel = (
  config: ModelConfig,
  fetch?: (request: Request) => Promise<Response>,
  search?: ServerSearchTool,
  configHome?: string,
): LanguageModel => {
  const { reasoningEffort, ...rest } = config
  const withEffort = (model: LanguageModel): LanguageModel => reasoningEffort === undefined
    ? model
    : async request => model({ reasoningEffort, ...request })
  if (rest.api === 'codex') {
    if (configHome === undefined)
      throw new Error('A Codex model needs the directory that holds codex-auth.json.')
    return withEffort(codexLanguageModel(configHome, rest.model, fetch))
  }
  const { api, ...http } = rest
  const options = fetch === undefined
    ? http
    : { ...http, fetch }
  const model = { chat, messages, responses }[api](options)
  if (search === undefined)
    return withEffort(model)
  return withEffort(async request => model({
    ...request,
    providerOptions: {
      ...request.providerOptions,
      [api]: {
        ...request.providerOptions?.[api],
        tools: [search],
      },
    },
  }))
}

export const resolveDecisionConfig = (config: { decision?: DecisionConfig, model: ModelConfig }): DecisionConfig => {
  const chosen = config.decision ?? config.model
  const { type = 'chat' } = config.decision ?? {}
  if (chosen.api === 'codex') {
    return {
      api: chosen.api,
      model: chosen.model,
      provider: chosen.provider,
      ...(chosen.reasoningEffort !== undefined && { reasoningEffort: chosen.reasoningEffort }),
      type: 'chat',
    }
  }
  const { api, apiKey, baseURL, headers, model, provider } = chosen
  return {
    api,
    apiKey,
    baseURL,
    ...(headers !== undefined && { headers }),
    model,
    provider,
    ...(chosen.reasoningEffort !== undefined && { reasoningEffort: chosen.reasoningEffort }),
    type,
  }
}

export const resolveWorkspace = (configured: string | undefined, home: RavuHome): string => {
  if (configured !== undefined)
    return resolve(configured)
  if (home.fromEnv)
    return join(home.data, 'workspace')
  return join(homedir(), 'Documents/ravu')
}

export const agentBrowserConfigPath = (configHome: string): string => join(configHome, 'agent-browser.json')

const configTableSchema = z.record(z.string(), z.unknown())

export const readConfigTable = (path: string): Record<string, unknown> => {
  if (!existsSync(path))
    return {}
  const parsed = configTableSchema.safeParse(Bun.TOML.parse(readFileSync(path, 'utf8')))
  if (!parsed.success)
    throw new Error(`Invalid TOML at ${path}:\n${z.prettifyError(parsed.error)}`)
  return parsed.data
}

export const readFileConfig = (path: string): FileConfig => {
  const parsed = fileConfigSchema.safeParse(readConfigTable(path))
  if (!parsed.success)
    throw new Error(`Invalid RAVU config at ${path}:\n${z.prettifyError(parsed.error)}`)
  return parsed.data
}

export const readConfigFile = (path: string): ConfigFile => {
  const parsed = configFileSchema.safeParse(readConfigTable(path))
  if (!parsed.success)
    throw new Error(`Invalid RAVU config at ${path}:\n${z.prettifyError(parsed.error)}`)
  return parsed.data
}

export const writeConfigFile = (path: string, keys: Record<string, unknown>): void => {
  const table = {
    ...readConfigTable(path),
    ...keys,
  }
  mkdirSync(dirname(path), { recursive: true })
  writeFileAtomic(path, stringify(table))
}

export const readConfigFileIfValid = (path: string): ConfigFile | undefined => {
  try {
    return readConfigFile(path)
  }
  catch {
    return undefined
  }
}

export interface ExpandContext {
  configHome: string
  environment: Record<string, string | undefined>
  home: string
  secrets: Set<string>
  workspace?: string
}

export const expandValue = (value: unknown, context: ExpandContext): unknown => {
  const { configHome, environment, home, secrets, workspace } = context
  return expandVariables(value, (name) => {
    if (name === 'RAVU_CONFIG_HOME')
      return configHome
    if (name === 'RAVU_HOME')
      return home
    if (name === 'workspace' && workspace !== undefined)
      return workspace
    const found = environment[name]
    if (found === undefined)
      throw new Error(`Missing environment variable ${name}`)
    secrets.add(found)
    return found
  })
}

export interface LoadedConfig {
  config: ConfigFile
  environment: Record<string, string | undefined>
  secrets: Set<string>
}

export const loadConfig = (home: RavuHome): LoadedConfig => {
  const path = join(home.config, 'config.toml')
  const raw = readConfigFile(path)
  const secrets = new Set<string>()
  const secretsFile = readSecretsFile(join(home.config, 'secrets.env'))
  const environment = {
    ...env,
    ...secretsFile,
  }
  const base = {
    configHome: home.config,
    environment,
    home: home.data,
    secrets,
  }
  const workspace = resolveWorkspace(raw.workspace === undefined
    ? undefined
    : expandValue(raw.workspace, base) as string, home)
  const parsed = expandValue(raw, {
    ...base,
    workspace,
  }) as ConfigFile
  const localEnv = Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] =>
    entry[1] !== undefined && !Object.hasOwn(secretsFile, entry[0]) && !secrets.has(entry[1])))
  const browserConfig = agentBrowserConfigPath(home.config)
  const optionsOf = (name: string): Record<string, unknown> => {
    const configured = parsed.plugins[name]
    return typeof configured === 'object'
      ? configured
      : {}
  }
  const withOptions = (name: string, extra: Record<string, unknown>): ConfigFile['plugins'][string] => parsed.plugins[name] === false
    ? false
    : {
        ...optionsOf(name),
        ...extra,
      }
  const config: ConfigFile = {
    ...parsed,
    plugins: {
      ...parsed.plugins,
      'shell': withOptions('shell', {
        secrets: [...secrets],
      }),
      ...(parsed.plugins['shell-docker'] !== undefined && {
        'shell-docker': withOptions('shell-docker', {
          env: {
            ...optionsOf('shell-docker').env as Record<string, string> | undefined,
            ...(parsed.model !== undefined && parsed.model.api !== 'codex' && {
              FWT_API_KEY: parsed.model.apiKey,
              FWT_BASE_URL: parsed.model.baseURL,
              FWT_MODEL: parsed.model.model,
              FWT_PROTOCOL: parsed.model.api,
            }),
          },
        }),
      }),
      'shell-local': withOptions('shell-local', {
        env: {
          ...localEnv,
          ...optionsOf('shell-local').env as Record<string, string> | undefined,
          ...(existsSync(browserConfig) && { AGENT_BROWSER_CONFIG: browserConfig }),
        },
      }),
    },
  }
  return {
    config,
    environment,
    secrets,
  }
}

export const isWebAddress = (value: string): boolean => {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  }
  catch {
    return false
  }
}
