import type { SetupTerminal } from '@ravu/setup'

import type { RavuHome } from '../src/config'

import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'

import { writeSecret } from '@ravu/setup/home'
import { afterEach, expect, it } from 'vitest'

import { readConfigFile, readConfigTable, writeConfigFile } from '../src/config'
import { removePid, writePid } from '../src/service'
import { Cancelled, connectCommand, modelCommand } from '../src/setup'
import { listEndpointModels } from '../src/setup/model'
import { makeHome } from './helpers'

const ENTER = '\r'
const DOWN = '\x1B[B'
const CANCEL = '\x03'

interface Run {
  code: boolean
  output: string
}

interface Step {
  keys: string
  prompt: string
}

const roots: string[] = []

const makeRavuHome = (): RavuHome => {
  const root = makeHome()
  roots.push(root)
  return {
    config: join(root, 'config'),
    data: join(root, 'data'),
    fromEnv: false,
  }
}

const interactive = async (
  work: (terminal: SetupTerminal) => Promise<void>,
  steps: Step[],
): Promise<Run> => {
  const chunks: string[] = []
  const input = new Readable({
    read: () => {},
  })
  const output = new Writable({
    write: (chunk, _encoding, callback) => {
      chunks.push(String(chunk))
      callback()
    },
  })
  let seen = 0
  const waitForPrompt = async (prompt: string): Promise<void> => {
    for (let attempt = 0; attempt < 500; attempt++) {
      const index = chunks.join('').indexOf(`◆  ${prompt}`, seen)
      if (index !== -1) {
        seen = index
        return
      }
      await Bun.sleep(5)
    }
    throw new Error(`the command stopped before it asked for ${prompt}:\n${chunks.join('')}`)
  }
  const feed = async (): Promise<void> => {
    for (const step of steps) {
      await waitForPrompt(step.prompt)
      input.push(step.keys)
    }
    input.push(null)
  }
  const [code] = await Promise.all([
    work({ input, output }).then(() => true, (error: unknown) => {
      if (error instanceof Cancelled)
        return false
      throw error
    }),
    feed(),
  ])
  return {
    code,
    output: chunks.join(''),
  }
}

const answer = (): Response => {
  const event = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`
  const created = event({
    response: { id: 'resp-1', model: 'scripted', status: 'in_progress' },
    type: 'response.created',
  })
  const completed = event({
    response: {
      id: 'resp-1',
      model: 'scripted',
      output: [
        {
          content: [
            { text: 'OK', type: 'output_text' },
          ],
          id: 'msg-1',
          role: 'assistant',
          type: 'message',
        },
      ],
      status: 'completed',
    },
    type: 'response.completed',
  })
  return new Response(`${created}${completed}data: [DONE]\n\n`, {
    headers: { 'content-type': 'text/event-stream' },
  })
}

const fakeFetch = (
  modelsDev: unknown,
  models: undefined | { id: string }[] = [
    { id: 'custom-model' },
  ],
): typeof globalThis.fetch => Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(input, init)
  const url = new URL(request.url)
  if (url.href === 'https://models.dev/experimental/v2.0/api.json?type=chat') {
    return modelsDev === undefined
      ? new Response('down', { status: 500 })
      : Response.json(modelsDev)
  }
  if (url.pathname.endsWith('/models'))
    return Response.json({ data: models ?? [] })
  if (url.pathname.endsWith('/responses'))
    return answer()
  return new Response('not found', { status: 404 })
}, {
  preconnect: () => {},
})

const modelsDev = {
  openai: {
    env: ['OPENAI_API_KEY'],
    id: 'openai',
    models: {
      'gpt-one': {
        api: {
          responses: { base_url: 'https://api.openai.com/v1' },
        },
        id: 'gpt-one',
        limit: { context: 1000 },
        name: 'GPT One',
      },
      'gpt-two': {
        api: {
          responses: { base_url: 'https://api.openai.com/v1' },
        },
        id: 'gpt-two',
        limit: { context: 2000 },
        name: 'GPT Two',
      },
    },
    name: 'OpenAI',
  },
}

const writeCustomConfig = (home: RavuHome): void => {
  writeConfigFile(join(home.config, 'config.toml'), {
    model_providers: {
      custom: {
        base_url: 'https://custom.example/v1/',
        env_key: 'CUSTOM_KEY',
        wire_api: 'responses',
      },
    },
  })
}

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { force: true, recursive: true })
})

it('connects a custom provider asked through clack', async () => {
  const home = makeRavuHome()
  const result = await interactive(async terminal => connectCommand(home, {
    fetch: fakeFetch({}),
    terminal,
  }), [
    { keys: `${DOWN.repeat(6)}${ENTER}`, prompt: 'Model provider' },
    { keys: ENTER, prompt: 'API' },
    { keys: `https://models.example/v1/${ENTER}`, prompt: 'Base URL' },
    { keys: `custom-key${ENTER}`, prompt: 'API key' },
  ])

  expect(result.code).toBe(true)
  expect(result.output).toContain('Connected custom.')
  expect(readConfigTable(join(home.config, 'config.toml'))).toEqual({
    model_providers: {
      custom: {
        base_url: 'https://models.example/v1/',
        env_key: 'RAVU_MODEL_API_KEY',
        wire_api: 'responses',
      },
    },
  })
  expect(readFileSync(join(home.config, 'secrets.env'), 'utf8')).toBe('RAVU_MODEL_API_KEY=custom-key\n')
})

it('connects a built-in provider given as an argument', async () => {
  const home = makeRavuHome()
  const result = await interactive(async terminal => connectCommand(home, {
    fetch: fakeFetch(modelsDev),
    provider: 'openai',
    terminal,
  }), [
    { keys: `openai-key${ENTER}`, prompt: 'API key' },
  ])

  expect(result.code).toBe(true)
  expect(readConfigTable(join(home.config, 'config.toml'))).toEqual({})
  expect(readFileSync(join(home.config, 'secrets.env'), 'utf8')).toBe('OPENAI_API_KEY=openai-key\n')
})

it('connects a search-only provider by its key alone', async () => {
  const home = makeRavuHome()
  const result = await interactive(async terminal => connectCommand(home, {
    fetch: fakeFetch({}),
    provider: 'tavily',
    terminal,
  }), [
    { keys: `tvly-key${ENTER}`, prompt: 'tavily API key, or press Enter to go without one' },
  ])

  expect(result.code).toBe(true)
  expect(result.output).toContain('Connected tavily.')
  expect(readConfigTable(join(home.config, 'config.toml'))).toEqual({})
  expect(readFileSync(join(home.config, 'secrets.env'), 'utf8')).toBe('TAVILY_API_KEY=tvly-key\n')
})

it('leaves a search-only provider keyless when the key is skipped', async () => {
  const home = makeRavuHome()
  const result = await interactive(async terminal => connectCommand(home, {
    fetch: fakeFetch({}),
    provider: 'tavily',
    terminal,
  }), [
    { keys: ENTER, prompt: 'tavily API key, or press Enter to go without one' },
  ])

  expect(result.code).toBe(true)
  expect(result.output).toContain('tavily stays keyless.')
  expect(existsSync(join(home.config, 'secrets.env'))).toBe(false)
})

it('writes nothing when connect is cancelled', async () => {
  const home = makeRavuHome()
  const result = await interactive(async terminal => connectCommand(home, {
    fetch: fakeFetch({}),
    terminal,
  }), [
    { keys: CANCEL, prompt: 'Model provider' },
  ])

  expect(result.code).toBe(false)
  expect(existsSync(join(home.config, 'config.toml'))).toBe(false)
  expect(existsSync(join(home.config, 'secrets.env'))).toBe(false)
})

it('picks a model through clack and writes its context window', async () => {
  const home = makeRavuHome()
  mkdirSync(home.config, { recursive: true })
  writeSecret(join(home.config, 'secrets.env'), 'OPENAI_API_KEY', 'openai-key')

  const result = await interactive(async terminal => modelCommand(home, {
    fetch: fakeFetch(modelsDev),
    terminal,
  }), [
    { keys: `${DOWN}${ENTER}`, prompt: 'Model' },
  ])

  expect(result.code).toBe(true)
  expect(result.output).toContain('Her model is gpt-two on openai.')
  expect(readConfigFile(join(home.config, 'config.toml')).model).toMatchObject({
    contextWindow: 2000,
    model: 'gpt-two',
    provider: 'openai',
  })
  expect(readConfigTable(join(home.config, 'config.toml'))).toMatchObject({
    context_window: 2000,
    model: 'gpt-two',
    model_provider: 'openai',
  })
})

it('writes a model, a decision model and a fallback given as arguments without asking', async () => {
  const home = makeRavuHome()
  mkdirSync(home.config, { recursive: true })
  writeSecret(join(home.config, 'secrets.env'), 'OPENAI_API_KEY', 'openai-key')
  writePid(home.data)

  const fetch = fakeFetch(modelsDev)
  try {
    await modelCommand(home, { fetch, reference: 'openai/gpt-two' })
    await modelCommand(home, { decision: true, fetch, reference: 'openai/gpt-one' })
    await modelCommand(home, { fallback: true, fetch, reference: 'openai/gpt-two' })
  }
  finally {
    removePid(home.data)
  }

  expect(readConfigTable(join(home.config, 'config.toml'))).toEqual({
    context_window: 2000,
    decision: { model: 'gpt-one', model_provider: 'openai' },
    fallback_models: [
      { model: 'gpt-two', model_provider: 'openai' },
    ],
    model: 'gpt-two',
    model_provider: 'openai',
  })
})

it('says to restart a running RAVU after the model changes', async () => {
  const home = makeRavuHome()
  mkdirSync(home.config, { recursive: true })
  writeSecret(join(home.config, 'secrets.env'), 'OPENAI_API_KEY', 'openai-key')
  writePid(home.data)
  const chunks: string[] = []
  const output = new Writable({
    write: (chunk, _encoding, callback) => {
      chunks.push(String(chunk))
      callback()
    },
  })
  try {
    await modelCommand(home, {
      fetch: fakeFetch(modelsDev),
      reference: 'openai/gpt-two',
      terminal: { output },
    })
  }
  finally {
    removePid(home.data)
  }
  expect(chunks.join('')).toContain('Restart her to use the new model.')
})

it('falls back to the provider model list when models.dev has no entry', async () => {
  const home = makeRavuHome()
  writeCustomConfig(home)
  writeSecret(join(home.config, 'secrets.env'), 'CUSTOM_KEY', 'custom-key')

  const result = await interactive(async terminal => modelCommand(home, {
    fetch: fakeFetch(undefined),
    terminal,
  }), [
    { keys: ENTER, prompt: 'Model' },
  ])

  expect(result.code).toBe(true)
  expect(readConfigTable(join(home.config, 'config.toml'))).toMatchObject({
    model: 'custom-model',
    model_provider: 'custom',
  })
})

it('keeps the /v1 path when it lists models from a base URL without a trailing slash', async () => {
  let requested = ''
  const fetch = Object.assign(async (input: RequestInfo | URL) => {
    requested = new URL(String(input)).href
    return Response.json({
      data: [
        { id: 'custom-model' },
      ],
    })
  }, {
    preconnect: () => {},
  })

  expect(await listEndpointModels({
    api: 'responses',
    baseURL: 'https://example.test/v1',
  }, 'key', fetch)).toEqual([
    { id: 'custom-model' },
  ])
  expect(requested).toBe('https://example.test/v1/models')
})

it('refuses a model list whose entries are not models', async () => {
  const fetch = Object.assign(async () => Response.json({
    data: [null],
  }), {
    preconnect: () => {},
  })

  await expect(listEndpointModels({
    api: 'responses',
    baseURL: 'https://example.test/v1/',
  }, 'key', fetch)).rejects.toThrow('no model list')
})

it('keeps the fallbacks after the one it replaces', async () => {
  const home = makeRavuHome()
  mkdirSync(home.config, { recursive: true })
  writeSecret(join(home.config, 'secrets.env'), 'OPENAI_API_KEY', 'openai-key')
  writeConfigFile(join(home.config, 'config.toml'), {
    fallback_models: [
      { model: 'gpt-one', model_provider: 'openai' },
      { model: 'kept-one', model_provider: 'openai' },
      { model: 'kept-two', model_provider: 'openai' },
    ],
  })

  await modelCommand(home, {
    fallback: true,
    fetch: fakeFetch(modelsDev),
    reference: 'openai/gpt-two',
  })

  expect(readConfigTable(join(home.config, 'config.toml')).fallback_models).toEqual([
    { model: 'gpt-two', model_provider: 'openai' },
    { model: 'kept-one', model_provider: 'openai' },
    { model: 'kept-two', model_provider: 'openai' },
  ])
})

it('connects a custom provider that needs no key', async () => {
  const home = makeRavuHome()
  writeCustomConfig(home)
  const connected = await interactive(async terminal => connectCommand(home, {
    baseUrl: 'https://custom.example/v1/',
    fetch: fakeFetch({}),
    provider: 'custom',
    terminal,
  }), [
    { keys: ENTER, prompt: 'API key' },
  ])

  expect(connected.code).toBe(true)
  expect(connected.output).toContain('Connected custom.')
  expect(readFileSync(join(home.config, 'secrets.env'), 'utf8')).toBe('CUSTOM_KEY=\n')

  await modelCommand(home, {
    fetch: fakeFetch({}),
    reference: 'custom/custom-model',
  })
  expect(readConfigFile(join(home.config, 'config.toml')).model).toMatchObject({
    model: 'custom-model',
    provider: 'custom',
  })
})

const wideCatalog = {
  ...modelsDev,
  'moonshotai': {
    env: ['MOONSHOT_API_KEY'],
    id: 'moonshotai',
    models: {
      'kimi-k3': {
        api: {
          'chat-completions': { base_url: 'https://api.moonshot.ai/v1' },
          'messages': { base_url: 'https://api.moonshot.ai/anthropic/v1' },
          'responses': { base_url: 'https://api.moonshot.ai/v1' },
        },
        id: 'kimi-k3',
        name: 'Kimi K3',
      },
    },
    name: 'Moonshot AI',
  },
  'opencode-go': {
    env: ['OPENCODE_API_KEY'],
    id: 'opencode-go',
    models: {
      'claude-haiku-5-5': {
        api: {
          messages: { base_url: 'https://opencode.ai/inference/go/anthropic/v1' },
        },
        id: 'claude-haiku-5-5',
      },
      'gpt-6-luna': {
        api: {
          responses: { base_url: 'https://opencode.ai/inference/go/openai/v1' },
        },
        id: 'gpt-6-luna',
      },
      'speech-only': { api: {}, id: 'speech-only' },
    },
    name: 'OpenCode Go',
  },
}

it('connects a provider from models.dev and writes its address for each API', async () => {
  const home = makeRavuHome()
  const result = await interactive(async terminal => connectCommand(home, {
    fetch: fakeFetch(wideCatalog),
    provider: 'moonshotai',
    terminal,
  }), [
    { keys: `moonshot-key${ENTER}`, prompt: 'API key' },
  ])

  expect(result.code).toBe(true)
  expect(readConfigTable(join(home.config, 'config.toml'))).toEqual({
    model_providers: {
      moonshotai: {
        base_url: {
          chat: 'https://api.moonshot.ai/v1/',
          messages: 'https://api.moonshot.ai/anthropic/v1/',
          responses: 'https://api.moonshot.ai/v1/',
        },
        env_key: 'MOONSHOT_API_KEY',
      },
    },
  })
  expect(readFileSync(join(home.config, 'secrets.env'), 'utf8')).toBe('MOONSHOT_API_KEY=moonshot-key\n')
})

it('records the API of a model that its provider serves on another API', async () => {
  const home = makeRavuHome()
  mkdirSync(home.config, { recursive: true })
  writeSecret(join(home.config, 'secrets.env'), 'OPENCODE_API_KEY', 'go-key')
  const fetch = fakeFetch(wideCatalog)

  await modelCommand(home, { fetch, reference: 'opencode-go/claude-haiku-5-5' })
  await modelCommand(home, { decision: true, fetch, reference: 'opencode-go/gpt-6-luna' })

  const path = join(home.config, 'config.toml')
  expect(readConfigTable(path)).toEqual({
    decision: { model: 'gpt-6-luna', model_provider: 'opencode-go' },
    model: 'claude-haiku-5-5',
    model_provider: 'opencode-go',
    wire_api: 'messages',
  })
  expect(readConfigFile(path).model).toMatchObject({
    api: 'messages',
    baseURL: 'https://opencode.ai/inference/go/anthropic/v1/',
  })
  expect(readConfigFile(path).decision).toMatchObject({
    api: 'responses',
    baseURL: 'https://opencode.ai/inference/go/openai/v1/',
  })
})
