import type { SetupCheck, SetupContext } from '@ravu/setup'

import { log, password, select, text } from '@clack/prompts'
import { errorMessageFrom } from '@moeru/std/error'
import { httpChatOf, PROVIDERS } from '@ravu/providers'
import { expandVariables } from '@ravu/setup/home'
import { embed, embeddings } from '@xsai/embed'
import { z } from 'zod'

const EMBEDDING_KEY = 'RAVU_EMBEDDING_API_KEY'
const ENDPOINT = 'endpoint'
const KEEP = 'keep'
const NONE = 'none'

const embeddingSchema = z.strictObject({
  apiKey: z.string(),
  baseURL: z.string(),
  headers: z.record(z.string(), z.string()).optional(),
  model: z.string(),
})

type Embedding = z.infer<typeof embeddingSchema>

interface EmbeddingProvider {
  baseURL: string
  envKey: string
  model: string
  name: string
}

const embeddingOf = (context: SetupContext): Embedding | undefined => {
  const parsed = embeddingSchema.safeParse(context.config.options('memory-baseline').embedding)
  return parsed.success
    ? parsed.data
    : undefined
}

const embeddingProviders = (): EmbeddingProvider[] => PROVIDERS.flatMap((provider) => {
  const chat = httpChatOf(provider)
  const baseURL = chat?.baseURLs.responses ?? chat?.baseURLs.chat
  return chat?.embeddingModel === undefined || baseURL === undefined
    ? []
    : [
        {
          baseURL,
          envKey: chat.envKey,
          model: chat.embeddingModel,
          name: provider.name,
        },
      ]
})

const resolved = (context: SetupContext, embedding: Embedding): Embedding => ({
  ...embedding,
  apiKey: expandVariables(embedding.apiKey, name => context.config.environment[name] ?? '') as string,
})

const checkEmbedding = async (context: SetupContext, embedding: Embedding): Promise<SetupCheck> => {
  try {
    const result = await context.withSpinner('Checking the embedding model', async () => embed(embeddings(resolved(context, embedding)), {
      input: 'hello',
      signal: AbortSignal.timeout(30_000),
    }))
    return { detail: `${embedding.model} returns ${result.embedding.length} numbers per text`, status: 'pass' }
  }
  catch (error) {
    return {
      detail: `${embedding.model} did not work: ${errorMessageFrom(error) ?? String(error)}`,
      fix: 'run ravu setup memory-baseline',
      status: 'fail',
    }
  }
}

const confirmed = async (context: SetupContext, embedding: Embedding): Promise<boolean> => {
  const checked = await checkEmbedding(context, embedding)
  if (checked.status === 'pass')
    log.success(checked.detail, { output: context.terminal.output })
  else
    log.error(checked.detail, { output: context.terminal.output })
  return checked.status === 'pass'
}

const applyEndpoint = async (context: SetupContext): Promise<boolean> => {
  const baseURL = await context.ask(text({
    ...context.terminal,
    message: 'Embeddings base URL',
    placeholder: 'http://127.0.0.1:11434/v1/',
    validate: value => /^https?:\/\/\S+$/.test(value ?? '')
      ? undefined
      : 'An http or https address is needed.',
  }))
  const model = await context.ask(text({
    ...context.terminal,
    message: 'Embedding model',
    validate: value => value === undefined || value === ''
      ? 'A model is needed.'
      : undefined,
  }))
  const key = await context.ask(password({ ...context.terminal, message: 'Embeddings API key, or press Enter if it needs none' }))
  const embedding: Embedding = { apiKey: key, baseURL, model }
  if (!await confirmed(context, embedding))
    return false
  if (key !== '')
    context.config.setSecret(EMBEDDING_KEY, key)
  context.config.setOptions('memory-baseline', {
    embedding: {
      ...embedding,
      apiKey: key === ''
        ? ''
        : `\${${EMBEDDING_KEY}}`,
    },
  })
  return true
}

const applyProvider = async (context: SetupContext, provider: EmbeddingProvider): Promise<boolean> => {
  if ((context.config.environment[provider.envKey] ?? '') === '')
    await context.connect(provider.name)
  const embedding: Embedding = {
    apiKey: `\${${provider.envKey}}`,
    baseURL: provider.baseURL,
    model: provider.model,
  }
  if (!await confirmed(context, embedding))
    return false
  context.config.setOptions('memory-baseline', { embedding })
  return true
}

export const check = async (context: SetupContext): Promise<SetupCheck> => {
  const embedding = embeddingOf(context)
  if (embedding === undefined)
    return { detail: 'matches words alone', status: 'warn' }
  return checkEmbedding(context, embedding)
}

const askChoice = async (context: SetupContext, current: Embedding | undefined, providers: EmbeddingProvider[]): Promise<string> => {
  const providerChoices = providers.map(provider => ({
    hint: (context.config.environment[provider.envKey] ?? '') === ''
      ? `needs ${provider.envKey}`
      : 'key present',
    label: `${provider.model} on ${provider.name}`,
    value: provider.name,
  }))
  const keep = current === undefined
    ? []
    : [
        { label: `keep ${current.model}`, value: KEEP },
      ]
  return context.ask(select({
    ...context.terminal,
    initialValue: current === undefined
      ? NONE
      : KEEP,
    message: 'Embeddings for her memory',
    options: [
      ...keep,
      ...providerChoices,
      { hint: 'any OpenAI-compatible /embeddings, such as Ollama', label: 'another endpoint', value: ENDPOINT },
      { hint: 'match words alone', label: 'none', value: NONE },
    ],
  }))
}

export const step = async (context: SetupContext): Promise<void> => {
  log.info('Her memory finds what was said by meaning only with an embedding model. Without one it matches words alone.', { output: context.terminal.output })
  const current = embeddingOf(context)
  const providers = embeddingProviders()
  for (;;) {
    const choice = await askChoice(context, current, providers)
    if (choice === NONE) {
      if (current !== undefined)
        context.config.setOptions('memory-baseline', { embedding: undefined })
      return
    }
    if (choice === KEEP) {
      return
    }
    const provider = providers.find(candidate => candidate.name === choice)
    const applied = choice === ENDPOINT
      ? await applyEndpoint(context)
      : provider !== undefined && await applyProvider(context, provider)
    if (applied)
      return
  }
}
