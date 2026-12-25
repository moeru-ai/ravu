import type { ListedProvider } from '@ravu/providers'

import { envKeyOf, findProvider, keyIsOptional } from '@ravu/providers'

export interface ProviderSetup {
  config: { environment: Record<string, string | undefined> }
  connect: (provider: string) => Promise<void>
}

const REFERENCE = /^\$\{([^}]+)\}$/

export const missingKeyOf = (
  provider: string,
  options: Record<string, unknown>,
  environment: Record<string, string | undefined>,
): string | undefined => {
  if (typeof options.baseURL === 'string' && options.baseURL !== '')
    return undefined
  const listed = findProvider(provider)
  if (listed === undefined || keyIsOptional(listed))
    return undefined
  const envKey = envKeyOf(listed)
  if (envKey === undefined)
    return undefined
  const apiKey = typeof options.apiKey === 'string'
    ? options.apiKey
    : ''
  const reference = REFERENCE.exec(apiKey)?.[1]
  if (apiKey !== '' && reference === undefined)
    return undefined
  const name = reference ?? envKey
  return (environment[name] ?? '') === ''
    ? name
    : undefined
}

export interface ProviderCheck {
  detail: string
  fix?: string
  status: 'fail' | 'pass'
}

export const checkProvider = (
  plugin: string,
  options: Record<string, unknown>,
  environment: Record<string, string | undefined>,
): ProviderCheck => {
  const { baseURL, provider } = options
  if (typeof provider !== 'string')
    return { detail: 'no provider chosen', fix: `run ravu setup ${plugin}`, status: 'fail' }
  const missing = missingKeyOf(provider, options, environment)
  if (missing !== undefined)
    return { detail: `${provider} needs ${missing}`, fix: `run ravu connect ${provider}`, status: 'fail' }
  return {
    detail: typeof baseURL === 'string'
      ? `${provider} at ${baseURL}`
      : provider,
    status: 'pass',
  }
}

export const connectProvider = async (
  setup: ProviderSetup,
  { plugin, provider, providers }: { plugin: string, provider: string, providers: readonly ListedProvider[] },
): Promise<ListedProvider> => {
  const listed = providers.find(candidate => candidate.provider.name === provider)
  if (listed === undefined)
    throw new Error(`The ${plugin} plugin has no provider '${provider}'.`)
  const { envKey } = listed
  if (envKey !== undefined && (setup.config.environment[envKey] ?? '') === '')
    await setup.connect(provider)
  return listed
}
