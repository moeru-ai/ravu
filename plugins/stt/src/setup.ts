import type { SetupCheck, SetupContext } from '@ravu/setup'

import { select, text } from '@clack/prompts'
import { checkProvider, connectProvider, providersWith } from '@ravu/providers'

const COMPATIBLE = 'compatible'
const SKIP = 'skip'
const DEFAULT_MODEL = 'whisper-1'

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
  checkProvider('stt', context.config.options('stt'), context.config.environment)

export const step = async (context: SetupContext): Promise<void> => {
  const providers = providersWith('stt', context.config.environment)
  const given = context.flags.provider?.[0]
  const chosen = context.flags.baseUrl !== undefined
    ? COMPATIBLE
    : given ?? await context.ask(select({
      ...context.terminal,
      message: 'Speech to text',
      options: [
        ...providers.map(listed => ({
          hint: listed.hint,
          label: listed.provider.name,
          value: listed.provider.name,
        })),
        { hint: 'Whisper.cpp and the like', label: 'another OpenAI-compatible server', value: COMPATIBLE },
        { hint: 'leave the plugin off', label: 'skip', value: SKIP },
      ],
    }))
  if (chosen === SKIP) {
    context.config.setEnabled('stt', false)
    return
  }
  if (chosen === COMPATIBLE) {
    const compatible = await askCompatible(context)
    context.config.setOptions('stt', {
      provider: 'openai',
      ...compatible,
    })
    return
  }
  const { envKey, provider } = await connectProvider(context, { plugin: 'stt', provider: chosen, providers })
  context.config.setOptions('stt', {
    provider: provider.name,
    ...(envKey !== undefined && { apiKey: `\${${envKey}}` }),
  })
}
