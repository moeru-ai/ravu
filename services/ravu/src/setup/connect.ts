import type { BaseURLs, Catalog, CatalogProvider, Provider, WireApi } from '@ravu/providers'
import type { SetupTerminal } from '@ravu/setup'

import type { FileConfig, RavuHome } from '../config'

import process from 'node:process'

import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { autocomplete, confirm, log, password, select, text } from '@clack/prompts'
import { catalogBaseURLs, catalogEnvKey, chatProviders, envKeyOf, fetchCatalog, httpChatOf, keyIsOptional, PROVIDERS, WIRE_APIS } from '@ravu/providers'
import { ask, askSecret, withSpinner } from '@ravu/setup'
import { writeSecret } from '@ravu/setup/home'
import { generateText } from '@xsai/text'

import { codexAuthPath, codexCliAuthPath, createLanguageModel, isWebAddress, readCodexCliSignIn, readConfigTable, readFileConfig, readSecretsFile, signInToCodex, writeConfigFile } from '../config'
import { listEndpointModels } from './model'
import { warnIfRunning } from './restart'

export interface ConnectOptions {
  baseUrl?: string
  fetch?: typeof globalThis.fetch
  model?: string
  provider?: string
  terminal?: SetupTerminal
}

const askWebAddress = async (terminal: SetupTerminal, keep: string | undefined): Promise<string> =>
  ask(text({
    ...terminal,
    defaultValue: keep,
    message: 'Base URL',
    placeholder: keep,
    validate: (value) => {
      if (value === undefined || value === '') {
        return keep === undefined
          ? 'An http or https address is needed.'
          : undefined
      }
      return isWebAddress(value)
        ? undefined
        : `${value} is not an http or https address.`
    },
  })).then(value => value.endsWith('/')
    ? value
    : `${value}/`)

const askProvider = async (terminal: SetupTerminal, current: string | undefined, catalog: Catalog | undefined): Promise<string> => {
  const builtIn = chatProviders().map(provider => provider.name)
  const listed = Object.entries(catalog ?? {})
    .filter(([id]) => !builtIn.includes(id))
    .toSorted(([left], [right]) => left.localeCompare(right))
  const known = [
    ...builtIn,
    ...listed.map(([id]) => id),
  ]
  const name = await ask(autocomplete({
    ...terminal,
    initialValue: current !== undefined && known.includes(current)
      ? current
      : current === undefined
        ? 'openai'
        : 'another',
    maxItems: 12,
    message: 'Model provider',
    options: [
      ...builtIn.map(provider => ({ label: provider, value: provider })),
      ...listed.map(([id, provider]) => ({ hint: provider.name, label: id, value: id })),
      { hint: 'any server with a base URL', label: 'another', value: 'another' },
    ],
  }))
  return name === 'another'
    ? current !== undefined && !known.includes(current)
      ? current
      : 'custom'
    : name
}

const askProviderKey = async (terminal: SetupTerminal, name: string, existing: string | undefined, optional: boolean): Promise<string | undefined> => {
  const label = `${name} API key`
  for (;;) {
    const value = await ask(password({
      ...terminal,
      message: existing === undefined
        ? optional
          ? `${label}, or press Enter to go without one`
          : label
        : `${label}, or press Enter to keep the one there`,
    }))
    if (value !== '')
      return value
    if (existing !== undefined)
      return existing
    if (optional)
      return undefined
    log.error(`Paste the ${name} API key, or press Ctrl-C to stop.`, { output: terminal.output })
  }
}

const askCodexSignIn = async (terminal: SetupTerminal, home: RavuHome): Promise<void> => {
  const path = codexAuthPath(home.config)
  const keep = existsSync(path) && await ask(confirm({
    ...terminal,
    initialValue: true,
    message: 'Keep the Codex sign-in',
  }))
  if (keep)
    return
  const useCodexCli = !existsSync(path) && readCodexCliSignIn() !== undefined && await ask(confirm({
    ...terminal,
    initialValue: true,
    message: `Use the Codex CLI sign-in at ${codexCliAuthPath()}`,
  }))
  if (useCodexCli)
    return
  await withSpinner(terminal, 'Waiting for the Codex sign-in', async (update) => {
    await signInToCodex(home.config, (info) => {
      update(`Open ${info.url} and enter the code ${info.userCode}.`)
    })
  })
  log.success(`Signed in to Codex. The tokens are in ${path}.`, { output: terminal.output })
}

const checkKey = async (
  name: string,
  api: WireApi,
  baseURL: string,
  key: string,
  headers: Record<string, string> | undefined,
  model: string,
  fetch: typeof globalThis.fetch,
): Promise<void> => {
  if (model !== '') {
    await generateText(createLanguageModel({
      api,
      apiKey: key,
      baseURL,
      ...(headers !== undefined && { headers }),
      model,
      provider: name,
    }, fetch), {
      input: [
        { content: 'Reply with OK.', role: 'user' },
      ],
      signal: AbortSignal.timeout(60_000),
    })
    return
  }

  await listEndpointModels({
    api,
    baseURL,
    ...(headers !== undefined && { headers }),
  }, key, fetch)
}

interface HttpSettings {
  api: WireApi
  baseURLs: BaseURLs
  checkModel: string
  custom: boolean
  envKey: string
  headers?: Record<string, string>
}

const catalogSettings = (listed: CatalogProvider): HttpSettings | undefined => {
  const baseURLs = catalogBaseURLs(listed)
  const api = WIRE_APIS.find(candidate => baseURLs[candidate] !== undefined)
  if (api === undefined)
    return undefined
  const checkModel = Object.entries(listed.models).find(([, model]) => model.routes[api] !== undefined)?.[0] ?? ''
  return {
    api,
    baseURLs,
    checkModel,
    custom: true,
    envKey: catalogEnvKey(listed) ?? 'RAVU_MODEL_API_KEY',
  }
}

const storedBaseURL = (stored: FileConfig['model_providers'][string] | undefined): string | undefined =>
  typeof stored?.base_url === 'string'
    ? stored.base_url
    : undefined

const askHttpSettings = async (
  terminal: SetupTerminal,
  builtIn: Provider | undefined,
  listed: CatalogProvider | undefined,
  stored: FileConfig['model_providers'][string] | undefined,
  overrides: { baseUrl?: string, model?: string },
): Promise<HttpSettings> => {
  const builtInHttp = stored === undefined && overrides.baseUrl === undefined
    ? httpChatOf(builtIn)
    : undefined
  const fromCatalog = builtInHttp === undefined && stored === undefined && overrides.baseUrl === undefined && listed !== undefined
    ? catalogSettings(listed)
    : undefined
  if (fromCatalog !== undefined)
    return fromCatalog
  if (stored !== undefined && typeof stored.base_url !== 'string' && overrides.baseUrl === undefined) {
    const api = stored.wire_api ?? WIRE_APIS.find(candidate => typeof stored.base_url !== 'string' && stored.base_url[candidate] !== undefined) ?? 'responses'
    return {
      api,
      baseURLs: stored.base_url,
      checkModel: Object.entries(listed?.models ?? {}).find(([, model]) => model.routes[api] !== undefined)?.[0] ?? '',
      custom: true,
      envKey: stored.env_key,
      ...(stored.http_headers !== undefined && { headers: stored.http_headers }),
    }
  }
  if (builtInHttp !== undefined) {
    return {
      api: builtInHttp.api,
      baseURLs: builtInHttp.baseURLs,
      checkModel: builtInHttp.model,
      custom: false,
      envKey: builtInHttp.envKey,
      ...(builtInHttp.headers !== undefined && {
        headers: builtInHttp.headers(),
      }),
    }
  }
  if (overrides.baseUrl !== undefined) {
    const api = stored?.wire_api ?? 'responses'
    return {
      api,
      baseURLs: {
        [api]: overrides.baseUrl.endsWith('/')
          ? overrides.baseUrl
          : `${overrides.baseUrl}/`,
      },
      checkModel: overrides.model ?? '',
      custom: true,
      envKey: stored?.env_key ?? 'RAVU_MODEL_API_KEY',
      ...(stored?.http_headers !== undefined && { headers: stored.http_headers }),
    }
  }
  const api = await ask(select<WireApi>({
    ...terminal,
    initialValue: stored?.wire_api ?? 'responses',
    message: 'API',
    options: [
      { hint: 'OpenAI Responses', label: 'responses', value: 'responses' },
      { hint: 'Anthropic Messages', label: 'messages', value: 'messages' },
      { hint: 'OpenAI Chat Completions', label: 'chat', value: 'chat' },
    ],
  }))
  return {
    api,
    baseURLs: { [api]: await askWebAddress(terminal, storedBaseURL(stored)) },
    checkModel: '',
    custom: true,
    envKey: stored?.env_key ?? 'RAVU_MODEL_API_KEY',
    ...(stored?.http_headers !== undefined && { headers: stored.http_headers }),
  }
}

const connectWithoutEndpoint = async (
  home: RavuHome,
  terminal: SetupTerminal,
  name: string,
  builtIn: Provider | undefined,
  stored: FileConfig['model_providers'][string] | undefined,
  secretsPath: string,
): Promise<boolean> => {
  if (builtIn?.chat?.api === 'codex' && stored === undefined) {
    await askCodexSignIn(terminal, home)
    warnIfRunning(home, terminal, 'sign-in')
    return true
  }
  if (builtIn === undefined || builtIn.chat !== undefined)
    return false
  const envKey = envKeyOf(builtIn)
  if (envKey === undefined)
    throw new Error(`The provider '${name}' has nothing to connect.`)
  const existingKey = readSecretsFile(secretsPath)[envKey] ?? process.env[envKey]
  const key = await askProviderKey(terminal, name, existingKey, keyIsOptional(builtIn))
  if (key === undefined) {
    log.info(`${name} stays keyless.`, { output: terminal.output })
  }
  else {
    writeSecret(secretsPath, envKey, key)
    log.success(`Connected ${name}. The key is in ${secretsPath}.`, { output: terminal.output })
  }
  warnIfRunning(home, terminal, 'key')
  return true
}

export const connectCommand = async (home: RavuHome, options: ConnectOptions = {}): Promise<void> => {
  const terminal = options.terminal ?? {}
  const fetch = options.fetch ?? globalThis.fetch
  const configPath = join(home.config, 'config.toml')
  const secretsPath = join(home.config, 'secrets.env')
  const file = readFileConfig(configPath)
  const catalog = await withSpinner(terminal, 'Reading the models.dev catalog', async () => fetchCatalog(join(home.data, 'models.dev.json'), fetch))
  const name = options.provider ?? (options.baseUrl !== undefined
    ? 'custom'
    : await askProvider(terminal, file.model_provider, catalog))
  const builtIn = PROVIDERS.find(provider => provider.name === name)
  const stored = Object.hasOwn(file.model_providers, name)
    ? file.model_providers[name]
    : undefined

  if (await connectWithoutEndpoint(home, terminal, name, builtIn, stored, secretsPath))
    return

  const settings = await askHttpSettings(terminal, builtIn, catalog?.[name], stored, {
    ...(options.baseUrl !== undefined && { baseUrl: options.baseUrl }),
    ...(options.model !== undefined && { model: options.model }),
  })
  const secrets = readSecretsFile(secretsPath)
  const existingKey: string | undefined = Object.hasOwn(secrets, settings.envKey)
    ? secrets[settings.envKey]
    : process.env[settings.envKey]
  const key = options.baseUrl !== undefined && existingKey !== undefined
    ? existingKey
    : await askSecret(terminal, 'API key', existingKey, 'key', 'Paste an API key for the model provider, or press Enter if it needs none.', async (value) => {
        await checkKey(name, settings.api, settings.baseURLs[settings.api] ?? '', value, settings.headers, settings.checkModel, fetch)
        return 'The key works.'
      }, settings.custom)

  if (settings.custom) {
    writeConfigFile(configPath, {
      model_providers: {
        ...readConfigTable(configPath).model_providers as object,
        [name]: {
          ...(Object.keys(settings.baseURLs).length === 1
            ? { base_url: settings.baseURLs[settings.api], wire_api: settings.api }
            : { base_url: settings.baseURLs }),
          env_key: settings.envKey,
          ...(settings.headers !== undefined && { http_headers: settings.headers }),
        },
      },
    })
  }
  writeSecret(secretsPath, settings.envKey, key)
  log.success(`Connected ${name}. The key is in ${secretsPath}.`, { output: terminal.output })
  warnIfRunning(home, terminal, 'key')
}
