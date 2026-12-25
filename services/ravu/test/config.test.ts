/* eslint-disable no-template-curly-in-string -- ${NAME} is the placeholder syntax */
import process from 'node:process'

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { generateText } from '@xsai/text'
import { stringify } from 'smol-toml'
import { afterEach, expect, it } from 'vitest'

import { createLanguageModel, loadConfig, readConfigFile, readConfigTable, writeConfigFile } from '../src/config'

const homes: string[] = []

const makeHome = (config: Record<string, unknown>, secrets = ''): string => {
  const home = mkdtempSync(join(tmpdir(), 'ravu-config-'))
  homes.push(home)
  writeFileSync(join(home, 'config.toml'), stringify(config))
  if (secrets !== '')
    writeFileSync(join(home, 'secrets.env'), secrets, { mode: 0o600 })
  return home
}

const writeHome = (home: string, config: Record<string, unknown>): void => {
  writeFileSync(join(home, 'config.toml'), stringify(config))
}

afterEach(() => {
  for (const home of homes.splice(0))
    rmSync(home, { force: true, recursive: true })
  delete process.env.RAVU_TEST_MODEL_KEY
  delete process.env.RAVU_TEST_BOT_TOKEN
  delete process.env.RAVU_TEST_OWN_TOOL
})

it('reads the guard from the plugins table alone', () => {
  const home = makeHome({
    plugins: { guard: false },
  })
  expect(loadConfig({ config: home, data: home, fromEnv: true }).config.plugins.guard).toBe(false)

  writeHome(home, {
    approvals: 'yolo',
    plugins: { guard: true },
  })
  expect(() => loadConfig({ config: home, data: home, fromEnv: true })).toThrow(/approvals/)
})

it('gives her local shell this environment without the keys RAVU uses itself', () => {
  const home = makeHome(
    {
      model: 'test-model',
      model_provider: 'test',
      model_providers: {
        test: { base_url: 'https://api.example.com/v1/', env_key: 'RAVU_TEST_MODEL_KEY' },
      },
    },
    'RAVU_TEST_BOT_TOKEN=bot-test\n',
  )
  process.env.RAVU_TEST_MODEL_KEY = 'sk-model-test'
  process.env.RAVU_TEST_BOT_TOKEN = 'bot-test'
  process.env.RAVU_TEST_OWN_TOOL = 'kept'

  const local = loadConfig({ config: home, data: home, fromEnv: true }).config.plugins['shell-local'] as { env: Record<string, string> }
  expect(local.env.RAVU_TEST_OWN_TOOL).toBe('kept')
  expect(local.env.RAVU_TEST_MODEL_KEY).toBeUndefined()
  expect(local.env.RAVU_TEST_BOT_TOKEN).toBeUndefined()
  expect(local.env.AGENT_BROWSER_CONFIG).toBeUndefined()
})

it('hands her local shell the env the owner wrote', () => {
  const home = makeHome({
    plugins: {
      'shell-local': {
        env: { OWN: 'kept' },
      },
    },
  })

  const local = loadConfig({ config: home, data: home, fromEnv: true }).config.plugins['shell-local'] as { env: Record<string, string> }
  expect(local.env.OWN).toBe('kept')
})

it('points her local shell at the agent-browser config setup wrote', () => {
  const home = makeHome({})
  writeFileSync(join(home, 'agent-browser.json'), JSON.stringify({ headed: true }))

  const local = loadConfig({ config: home, data: home, fromEnv: true }).config.plugins['shell-local'] as { env: Record<string, string> }
  expect(local.env.AGENT_BROWSER_CONFIG).toBe(join(home, 'agent-browser.json'))
})

it('fills the variables docker forwards from their references and hides their values from the journal', () => {
  const home = makeHome(
    {
      plugins: {
        'shell-docker': {
          env: { ANTHROPIC_API_KEY: '${ANTHROPIC_API_KEY}' },
        },
      },
    },
    'ANTHROPIC_API_KEY=sk-ant-test\n',
  )

  const loaded = loadConfig({ config: home, data: home, fromEnv: true })
  expect(loaded.config.plugins['shell-docker']).toEqual({
    env: { ANTHROPIC_API_KEY: 'sk-ant-test' },
  })
  expect(loaded.secrets).toEqual(new Set(['sk-ant-test']))
})

it('gives a Worker in her container her own model and key, and nothing to a Codex sign-in', () => {
  const home = makeHome(
    {
      model: 'test-model',
      model_provider: 'test',
      model_providers: {
        test: { base_url: 'https://api.example.com/v1/', env_key: 'RAVU_TEST_MODEL_KEY', wire_api: 'chat' },
      },
      plugins: {
        'shell-docker': {
          env: { OWN: 'kept' },
        },
      },
    },
    'RAVU_TEST_MODEL_KEY=sk-model-test\n',
  )

  expect(loadConfig({ config: home, data: home, fromEnv: true }).config.plugins['shell-docker']).toEqual({
    env: {
      FWT_API_KEY: 'sk-model-test',
      FWT_BASE_URL: 'https://api.example.com/v1/',
      FWT_MODEL: 'test-model',
      FWT_PROTOCOL: 'chat',
      OWN: 'kept',
    },
  })

  writeHome(home, {
    model: 'gpt-6',
    model_provider: 'codex',
    plugins: { 'shell-docker': true },
  })
  expect(loadConfig({ config: home, data: home, fromEnv: true }).config.plugins['shell-docker']).toEqual({ env: {} })
})

it('hands her shell the backend the owner wrote and the secrets to redact, and nothing else', () => {
  const home = makeHome(
    {
      model: 'test-model',
      model_provider: 'test',
      model_providers: {
        test: { base_url: 'https://api.example.com/v1/', env_key: 'RAVU_TEST_MODEL_KEY' },
      },
      plugins: {
        shell: { backend: 'ssh' },
      },
    },
    'RAVU_TEST_BOT_TOKEN=bot-test\n',
  )
  process.env.RAVU_TEST_MODEL_KEY = 'sk-model-test'
  process.env.RAVU_TEST_BOT_TOKEN = 'bot-test'

  const loaded = loadConfig({ config: home, data: home, fromEnv: true })
  expect(loaded.config.plugins.shell).toEqual({
    backend: 'ssh',
    secrets: ['sk-model-test'],
  })
  expect(loaded.config.plugins['shell-ssh']).toBeUndefined()
})

it('leaves her shell off when the owner turns its plugin off', () => {
  const home = makeHome({
    plugins: { shell: false },
  })
  expect(loadConfig({ config: home, data: home, fromEnv: true }).config.plugins.shell).toBe(false)
})

it('hands her ssh backend the table the owner wrote', () => {
  const home = makeHome({
    plugins: {
      'shell-ssh': {
        host: 'her.example.com',
        identity_file: '~/.ssh/id_ravu',
        port: 2222,
        user: 'her',
      },
    },
  })
  expect(loadConfig({ config: home, data: home, fromEnv: true }).config.plugins['shell-ssh']).toEqual({
    host: 'her.example.com',
    identity_file: '~/.ssh/id_ravu',
    port: 2222,
    user: 'her',
  })
})

it('reads wire_api chat as Chat Completions, as Codex does', () => {
  const home = makeHome({
    model: 'chat-model',
    model_provider: 'custom',
    model_providers: {
      custom: { base_url: 'https://api.example.com/v1/', env_key: 'CUSTOM_KEY', wire_api: 'chat' },
    },
  })

  expect(readConfigFile(join(home, 'config.toml')).model).toMatchObject({ api: 'chat', model: 'chat-model' })
})

it('has no model until the owner sets one', () => {
  const home = makeHome({})
  expect(readConfigFile(join(home, 'config.toml')).model).toBeUndefined()
})

it('reads a model and its provider from the provider table', () => {
  const home = makeHome({
    model: 'custom-model',
    model_provider: 'custom',
    model_providers: {
      custom: {
        base_url: 'https://api.example.com/v1/',
        env_key: 'CUSTOM_KEY',
        http_headers: { 'x-test': 'yes' },
        wire_api: 'messages',
      },
    },
  })

  expect(readConfigFile(join(home, 'config.toml')).model).toEqual({
    api: 'messages',
    apiKey: '${CUSTOM_KEY}',
    baseURL: 'https://api.example.com/v1/',
    headers: { 'x-test': 'yes' },
    model: 'custom-model',
    provider: 'custom',
  })
})

it('keeps a built-in provider out of the file and reads its key from the environment', () => {
  const home = makeHome({ model: 'gpt-4.1-mini', model_provider: 'openai' })
  const config = readConfigFile(join(home, 'config.toml'))
  expect(config.model).toEqual({
    api: 'responses',
    apiKey: '${OPENAI_API_KEY}',
    baseURL: 'https://api.openai.com/v1/',
    model: 'gpt-4.1-mini',
    provider: 'openai',
  })
  expect(readConfigTable(join(home, 'config.toml'))).toEqual({
    model: 'gpt-4.1-mini',
    model_provider: 'openai',
  })
})

it('refuses a model without a provider and a provider that does not exist', () => {
  const home = makeHome({ model: 'gpt-4.1-mini' })
  expect(() => readConfigFile(join(home, 'config.toml'))).toThrow(/no model_provider/)

  writeHome(home, { model: 'gpt-4.1-mini', model_provider: 'missing' })
  expect(() => readConfigFile(join(home, 'config.toml'))).toThrow(/Unknown model provider 'missing'/)
})

it('reads fallback models in the shape of the main model, empty by default', () => {
  const home = makeHome({})
  expect(readConfigFile(join(home, 'config.toml')).fallbackModels).toEqual([])

  writeHome(home, {
    fallback_models: [
      { model: 'other', model_provider: 'other' },
    ],
    model_providers: {
      other: { base_url: 'https://api.example.com/v1/', env_key: 'OTHER_KEY', wire_api: 'messages' },
    },
  })
  expect(readConfigFile(join(home, 'config.toml')).fallbackModels).toEqual([
    {
      api: 'messages',
      apiKey: '${OTHER_KEY}',
      baseURL: 'https://api.example.com/v1/',
      model: 'other',
      provider: 'other',
    },
  ])

  writeHome(home, {
    fallback_models: [
      { model: 'other' },
    ],
  })
  expect(() => readConfigFile(join(home, 'config.toml'))).toThrow(/model_provider/)
})

it('fills a fallback key from the secrets file and hides it from the journal', () => {
  const home = makeHome(
    {
      fallback_models: [
        { model: 'other', model_provider: 'other' },
      ],
      model_providers: {
        other: { base_url: 'https://api.example.com/v1/', env_key: 'RAVU_TEST_FALLBACK_KEY' },
      },
    },
    'RAVU_TEST_FALLBACK_KEY=sk-fallback\n',
  )

  const loaded = loadConfig({ config: home, data: home, fromEnv: true })
  expect(loaded.config.fallbackModels[0]).toMatchObject({ apiKey: 'sk-fallback' })
  expect(loaded.secrets).toEqual(new Set(['sk-fallback']))
})

it('reads a Codex model, decision and fallback without a base URL or key', () => {
  const home = makeHome({
    decision: { model: 'gpt-6-luna', model_provider: 'codex', reasoning_effort: 'low' },
    fallback_models: [
      { model: 'gpt-6-sol', model_provider: 'codex' },
    ],
    model: 'gpt-6-luna',
    model_provider: 'codex',
  })

  const config = readConfigFile(join(home, 'config.toml'))
  expect(config.model).toEqual({ api: 'codex', model: 'gpt-6-luna', provider: 'codex' })
  expect(config.decision).toEqual({
    api: 'codex',
    model: 'gpt-6-luna',
    provider: 'codex',
    reasoningEffort: 'low',
  })
  expect(config.fallbackModels).toEqual([
    { api: 'codex', model: 'gpt-6-sol', provider: 'codex' },
  ])
})

it('carries reasoning_effort onto the main model and sends it with each request', async () => {
  const home = makeHome({
    model: 'deepseek-v4.1-flash',
    model_provider: 'opencode-go',
    reasoning_effort: 'high',
    wire_api: 'chat',
  }, 'OPENCODE_API_KEY=sk-test\n')

  const { config } = loadConfig({ config: home, data: home, fromEnv: true })
  expect(config.model).toMatchObject({ api: 'chat', reasoningEffort: 'high' })

  let body: Record<string, unknown> = {}
  const model = createLanguageModel(config.model!, async (request) => {
    body = await request.json() as Record<string, unknown>
    const chunk = {
      choices: [
        {
          delta: { content: 'hi', role: 'assistant' },
          finish_reason: 'stop',
          index: 0,
        },
      ],
      created: 0,
      id: 'x',
      model: 'm',
      object: 'chat.completion.chunk',
    }
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    })
  })
  await generateText(model, {
    input: [
      { content: 'hello', role: 'user' },
    ],
  })
  expect(body.reasoning_effort).toBe('high')
})

it('writes the keys it is given and keeps every other key in the file', () => {
  const home = makeHome({
    model: 'first-model',
    model_provider: 'custom',
    model_providers: {
      custom: { base_url: 'https://api.example.com/v1/', env_key: 'CUSTOM_KEY', wire_api: 'messages' },
    },
    time_zone: 'Asia/Tokyo',
  })
  const path = join(home, 'config.toml')

  writeConfigFile(path, { model: 'second-model' })

  expect(readConfigTable(path)).toEqual({
    model: 'second-model',
    model_provider: 'custom',
    model_providers: {
      custom: { base_url: 'https://api.example.com/v1/', env_key: 'CUSTOM_KEY', wire_api: 'messages' },
    },
    time_zone: 'Asia/Tokyo',
  })
  expect(readConfigFile(path).model).toMatchObject({
    api: 'messages',
    apiKey: '${CUSTOM_KEY}',
    model: 'second-model',
    provider: 'custom',
  })
})

it('reads the skills the owner turns off by name', () => {
  const home = makeHome({
    skills: {
      disabled: ['quiet', 'loud'],
    },
  })
  expect(readConfigFile(join(home, 'config.toml')).disabledSkills).toEqual(['quiet', 'loud'])
  const empty = makeHome({})
  expect(readConfigFile(join(empty, 'config.toml')).disabledSkills).toEqual([])

  writeHome(home, {
    skills: { disabled: 'quiet' },
  })
  expect(() => readConfigFile(join(home, 'config.toml'))).toThrow(/skills/)
})
