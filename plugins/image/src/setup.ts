import type { SetupCheck, SetupContext } from '@ravu/setup'

import { select, text } from '@clack/prompts'
import { checkProvider, connectProvider, providersWith } from '@ravu/providers'

const COMPATIBLE = 'compatible'
const DEFAULT_MODEL = 'gpt-image-1'

const askCompatible = async (context: SetupContext): Promise<{ baseURL: string, model: string }> => {
  const baseURL = context.flags.baseUrl ?? await context.ask(text({
    ...context.terminal,
    message: 'Base URL',
    placeholder: 'http://127.0.0.1:8080/v1/',
    validate: value => /^https?:\/\/\S+$/.test(value ?? '')
      ? undefined
      : 'An http or https address is needed.',
  }))
  const model = context.flags.model ?? await context.ask(text({
    ...context.terminal,
    defaultValue: DEFAULT_MODEL,
    message: 'Model',
    placeholder: DEFAULT_MODEL,
    validate: value => value === undefined || value === ''
      ? 'A model is needed.'
      : undefined,
  }))
  return {
    baseURL: baseURL.endsWith('/')
      ? baseURL
      : `${baseURL}/`,
    model,
  }
}

export const check = async (context: SetupContext): Promise<SetupCheck> =>
  checkProvider('image', context.config.options('image'), context.config.environment)

export const step = async (context: SetupContext): Promise<void> => {
  const providers = providersWith('image', context.config.environment)
  const given = context.flags.provider?.[0]
  const chosen = context.flags.baseUrl !== undefined
    ? COMPATIBLE
    : given ?? await context.ask(select({
      ...context.terminal,
      message: 'Image generation',
      options: [
        ...providers.map(listed => ({
          hint: listed.hint,
          label: listed.provider.name,
          value: listed.provider.name,
        })),
        { hint: 'any OpenAI-compatible server', label: 'another OpenAI-compatible server', value: COMPATIBLE },
      ],
    }))
  if (chosen === COMPATIBLE) {
    const compatible = await askCompatible(context)
    context.config.setOptions('image', {
      provider: 'openai',
      ...compatible,
    })
    return
  }
  const { envKey, provider } = await connectProvider(context, { plugin: 'image', provider: chosen, providers })
  context.config.setOptions('image', {
    provider: provider.name,
    ...(envKey !== undefined && { apiKey: `\${${envKey}}` }),
  })
}
