import type { SetupCheck, SetupContext } from '@ravu/setup'

import process from 'node:process'

import { select } from '@clack/prompts'
import { checkProvider, connectProvider, providersWith, speechPartOf } from '@ravu/providers'

export const check = async (context: SetupContext): Promise<SetupCheck> => {
  const options = context.config.options('tts')
  const checked = checkProvider('tts', options, context.config.environment)
  const { provider } = options
  if (checked.status === 'fail' || typeof provider !== 'string')
    return checked
  const { container } = speechPartOf(provider)
  if (container !== 'ogg' && Bun.which('ffmpeg', { PATH: process.env.PATH }) === null)
    return { detail: `${provider} returns ${container} and ffmpeg is not on PATH`, fix: 'install ffmpeg', status: 'warn' }
  return checked
}

export const step = async (context: SetupContext): Promise<void> => {
  const providers = providersWith('tts', context.config.environment)
  const chosen = context.flags.provider?.[0] ?? await context.ask(select({
    ...context.terminal,
    message: 'Text to speech',
    options: providers.map(listed => ({
      hint: listed.hint,
      label: listed.provider.name,
      value: listed.provider.name,
    })),
  }))
  const { envKey, provider } = await connectProvider(context, { plugin: 'tts', provider: chosen, providers })
  context.config.setOptions('tts', {
    provider: provider.name,
    ...(envKey !== undefined && { apiKey: `\${${envKey}}` }),
  })
}
