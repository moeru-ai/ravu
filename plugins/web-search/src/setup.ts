import type { ListedProvider } from '@ravu/providers'
import type { SetupCheck, SetupContext } from '@ravu/setup'

import type { Backend } from './backend'

import { multiselect } from '@clack/prompts'
import { connectProvider, missingKeyOf, providersWith } from '@ravu/providers'

import { isBackend } from './backend'

const currentBackends = (context: SetupContext): Backend[] => {
  const configured = context.config.options('web-search').backends
  return Array.isArray(configured)
    ? configured.filter(isBackend)
    : ['tavily']
}

export const check = async (context: SetupContext): Promise<SetupCheck> => {
  const options = context.config.options('web-search')
  const configured = options.backends
  if (!Array.isArray(configured))
    return { detail: 'no backend chosen', fix: 'run ravu setup web-search', status: 'fail' }
  const backends = configured.filter(isBackend)
  const apiKeys = typeof options.apiKeys === 'object' && options.apiKeys !== null
    ? options.apiKeys
    : {}
  for (const name of backends) {
    const missing = missingKeyOf(name, { apiKey: (apiKeys as Record<string, unknown>)[name] }, context.config.environment)
    if (missing !== undefined)
      return { detail: `${name} needs ${missing}`, fix: `run ravu connect ${name}`, status: 'fail' }
  }
  return {
    detail: backends.length === 0
      ? 'no backend'
      : backends.join(', '),
    status: 'pass',
  }
}

export const step = async (context: SetupContext): Promise<void> => {
  const given = context.flags.provider
  const unknown = given?.find(name => !isBackend(name))
  if (unknown !== undefined)
    throw new Error(`The web-search plugin has no backend '${unknown}'.`)
  const providers = providersWith('search', context.config.environment)
    .filter((listed): listed is ListedProvider & { provider: { name: Backend } } => isBackend(listed.provider.name))
  const chosen = given === undefined
    ? await context.ask(multiselect<ListedProvider>({
        ...context.terminal,
        initialValues: providers.filter(listed => currentBackends(context).includes(listed.provider.name)),
        message: 'Search backends',
        options: providers.map(listed => ({
          hint: listed.hint,
          label: listed.provider.name,
          value: listed,
        })),
        required: false,
      }))
    : providers.filter(listed => given.includes(listed.provider.name))
  const apiKeys: Record<string, string> = {}
  for (const { envKey, provider } of chosen) {
    await connectProvider(context, { plugin: 'web-search', provider: provider.name, providers })
    if (envKey !== undefined && (context.config.environment[envKey] ?? '') !== '')
      apiKeys[provider.name] = `\${${envKey}}`
  }
  context.config.setOptions('web-search', {
    ...(Object.keys(apiKeys).length > 0 && { apiKeys }),
    backends: chosen.map(listed => listed.provider.name),
  })
}
