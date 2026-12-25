/* eslint-disable no-template-curly-in-string -- ${NAME} is the placeholder syntax */
import process from 'node:process'

import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Readable as ReadableStream, Writable as WritableStream } from 'node:stream'

import { errorMessageFrom } from '@moeru/std/error'
import { stringify } from 'smol-toml'
import { beforeEach, describe, expect, it } from 'vitest'

import { setup } from '../src/setup'
import { fakeExecutable, makeHome, removeHome } from './helpers'
import { createScriptedModel } from './model'

interface BotApi {
  apiRoot: string
  getMeCalls: () => number
  getUpdatesCalls: () => number
  getUpdatesQueries: () => string[]
  server: ReturnType<typeof Bun.serve>
}

const createBotApi = (): BotApi => {
  let getMe = 0
  let getUpdates = 0
  const getUpdatesQueries: string[] = []
  const server = Bun.serve({
    fetch: (request) => {
      const { pathname, search } = new URL(request.url)
      if (pathname.endsWith('/getMe')) {
        getMe++
        return Response.json({
          ok: true,
          result: { username: 'ravu_test_bot' },
        })
      }
      if (pathname.endsWith('/getUpdates')) {
        getUpdates++
        getUpdatesQueries.push(search)
        return Response.json({
          ok: true,
          result: [
            {
              message: {
                from: {
                  first_name: 'Ada',
                  id: 42,
                  is_bot: false,
                  username: 'ada',
                },
                message_id: 1,
                text: 'hi',
              },
              update_id: 1,
            },
          ],
        })
      }
      return new Response('not found', { status: 404 })
    },
    port: 0,
  })
  return {
    apiRoot: server.url.origin,
    getMeCalls: () => getMe,
    getUpdatesCalls: () => getUpdates,
    getUpdatesQueries: () => getUpdatesQueries,
    server,
  }
}

const makeTools = (home: string): string => {
  const bin = join(home, 'bin')
  mkdirSync(bin, { recursive: true })
  for (const name of [
    'agent-browser',
    'bwrap',
    'docker',
    'git',
    'socat',
    'rg',
    'unshare',
    'uv',
  ])
    fakeExecutable(join(bin, name), 'exit 0')
  fakeExecutable(join(bin, 'systemctl'), 'exit 0')
  fakeExecutable(join(bin, 'loginctl'), 'echo Linger=yes')
  return bin
}

const ENTER = '\r'
const UP = '\x1B[A'
const DOWN = '\x1B[B'
const CANCEL = '\x03'

const modelsDev = {
  openai: {
    env: ['OPENAI_API_KEY'],
    id: 'openai',
    models: {
      'gpt-6-luna': {
        api: {
          responses: { base_url: 'https://api.openai.com/v1' },
        },
        id: 'gpt-6-luna',
        limit: { context: 400000 },
        name: 'GPT-6 Luna',
      },
    },
    name: 'OpenAI',
  },
}

const createSetupFetch = (modelsFailures = 0): typeof globalThis.fetch => {
  let remaining = modelsFailures
  return Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    if (url.href === 'https://models.dev/experimental/v2.0/api.json?type=chat')
      return Response.json(modelsDev)
    if (url.href === 'http://embeddings.test/v1/embeddings') {
      return request.headers.get('authorization') === 'Bearer embed-key'
        ? Response.json({
            data: [
              {
                embedding: [0.1, 0.2, 0.3],
              },
            ],
          })
        : new Response('{"error":"unauthorized"}', { status: 401 })
    }
    if (url.pathname.endsWith('/models')) {
      if (remaining > 0) {
        remaining--
        return new Response('{"error":"down"}', { status: 500 })
      }
      return Response.json({
        data: [
          { id: 'gpt-test' },
        ],
      })
    }
    return fetch(request)
  }, {
    preconnect: () => {},
  })
}

interface SetupOptions {
  apiRoot: string
  bin: string
  codexLog?: string
  flags?: {
    baseUrl?: string
    character?: string
    model?: string
    plugins?: string[]
    provider?: string[]
    timeZone?: string
  }
  force?: boolean
  home: string
  modelsFailures?: number
  plugin?: string
  service?: boolean
  steps: Step[]
}

interface Step {
  keys: string
  prompt: string
}

const unitPath = (): string => join(process.env.XDG_CONFIG_HOME ?? '', 'systemd', 'user', 'ravu.service')

const environment = [
  'OPENAI_API_KEY',
  'PATH',
  'NO_COLOR',
  'RAVU_TEST_CODEX_LOG',
  'RAVU_MODEL_API_KEY',
  'TAVILY_API_KEY',
  'TELEGRAM_BOT_TOKEN',
]

const runSetup = async (options: SetupOptions): Promise<{ configHome: string, output: string }> => {
  const configHome = join(options.home, 'config-home')
  const ravugram = join(configHome, 'ravu', 'ravugram')
  mkdirSync(ravugram, { recursive: true })
  const skill = join(configHome, 'ravu', '.agents', 'skills', 'agent-browser')
  mkdirSync(skill, { recursive: true })
  writeFileSync(join(skill, 'SKILL.md'), '---\nname: agent-browser\ndescription: Browser automation.\n---\n')
  const ravugramPath = join(ravugram, 'config.toml')
  const existing = existsSync(ravugramPath)
    ? Bun.TOML.parse(readFileSync(ravugramPath, 'utf8'))
    : {}
  writeFileSync(ravugramPath, stringify({ ...existing, api_root: options.apiRoot }))

  const saved = new Map(environment.map(name => [name, process.env[name]]))
  const chunks: string[] = []
  const input = new ReadableStream({
    read: () => {},
  })
  const output = new WritableStream({
    write: (chunk, _encoding, callback) => {
      chunks.push(String(chunk))
      callback()
    },
  })
  process.env.PATH = options.bin
  process.env.NO_COLOR = '1'
  process.env.RAVU_TEST_CODEX_LOG = options.codexLog
  delete process.env.OPENAI_API_KEY
  delete process.env.RAVU_MODEL_API_KEY
  delete process.env.TAVILY_API_KEY
  delete process.env.TELEGRAM_BOT_TOKEN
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
    throw new Error(`setup stopped before it asked for ${prompt}:\n${chunks.join('')}`)
  }
  const feed = async (): Promise<void> => {
    for (const step of options.steps) {
      await waitForPrompt(step.prompt)
      input.push(step.keys)
    }
    input.push(null)
  }
  try {
    await Promise.all([
      feed(),
      setup({
        config: join(configHome, 'ravu'),
        data: join(options.home, 'data-home'),
        fromEnv: false,
      }, {
        args: [],
        command: process.execPath,
      }, {
        fetch: createSetupFetch(options.modelsFailures),
        flags: options.flags,
        force: options.force,
        plugin: options.plugin,
        service: options.service ?? true,
        terminal: { input, output },
      }),
    ])
  }
  catch (error) {
    throw new Error(`${errorMessageFrom(error)}\n${chunks.join('')}`)
  }
  finally {
    for (const [name, value] of saved) {
      if (value === undefined)
        delete process.env[name]
      else
        process.env[name] = value
    }
  }
  return {
    configHome,
    output: chunks.join(''),
  }
}

const createEmbeddingsApi = (): { server: ReturnType<typeof Bun.serve>, url: string } => {
  const server = Bun.serve({
    fetch: async (request) => {
      const { pathname } = new URL(request.url)
      if (pathname.endsWith('/embeddings')) {
        return request.headers.get('authorization') === 'Bearer embed-key'
          ? Response.json({
              data: [
                {
                  embedding: [0.1, 0.2, 0.3],
                },
              ],
            })
          : new Response('{"error":"unauthorized"}', { status: 401 })
      }
      return new Response('not found', { status: 404 })
    },
    port: 0,
  })
  return {
    server,
    url: `${server.url.origin}/v1/`,
  }
}

const writeCharacterFolder = (folder: string, name = 'tess'): void => {
  mkdirSync(join(folder, 'agents'), { recursive: true })
  writeFileSync(join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: A test character.\n---\n\nYou are a test character.\n`)
  writeFileSync(join(folder, 'agents', 'ravu.yaml'), 'character: {}\n')
}

const writeCharacterSource = (home: string): string => {
  const source = join(home, 'source')
  writeCharacterFolder(join(source, 'tess'))
  return source
}

const writeInstalledCharacter = (configRoot: string): void =>
  writeCharacterFolder(join(configRoot, 'characters', '.agents', 'skills', 'tess'))

const writeSecrets = (home: string, contents: string): string => {
  const path = join(home, 'config-home', 'ravu', 'secrets.env')
  mkdirSync(join(home, 'config-home', 'ravu'), { recursive: true })
  writeFileSync(path, contents)
  chmodSync(path, 0o600)
  return path
}

const seedSpeechKey = (home: string): void => {
  writeSecrets(home, 'OPENAI_API_KEY=sk-test\n')
}

const anotherProvider = DOWN.repeat(6)

const skipSpeech = `${DOWN}${DOWN}${DOWN}${ENTER}`

const commonSteps = (model: { url: URL }, source: string, timeZone = 'Asia/Tokyo'): Step[] => [
  { keys: `${anotherProvider}${ENTER}`, prompt: 'Model provider' },
  { keys: ENTER, prompt: 'API' },
  { keys: `${model.url.origin}/v1/${ENTER}`, prompt: 'Base URL' },
  { keys: `good-key${ENTER}`, prompt: 'API key' },
  { keys: `${DOWN}${ENTER}`, prompt: 'Model' },
  { keys: `${DOWN.repeat(5)}${ENTER}`, prompt: 'Character' },
  { keys: `${source}${ENTER}`, prompt: 'Source of the character' },
  { keys: `${timeZone}${ENTER}`, prompt: 'Time zone' },
  { keys: ENTER, prompt: 'Where she talks' },
]

const pluginSteps: Step[] = [
  { keys: skipSpeech, prompt: 'Speech to text' },
  { keys: `test-token${ENTER}`, prompt: 'Bot token' },
  { keys: ENTER, prompt: 'Make them the owner' },
  { keys: ENTER, prompt: 'Text to speech' },
  { keys: ENTER, prompt: 'Search backends' },
  { keys: ENTER, prompt: 'tavily API key, or press Enter to go without one' },
]

const browserStep: Step = { keys: ENTER, prompt: 'Her browser' }

const localPluginSteps: Step[] = [...pluginSteps, browserStep]

describe('ravu setup', () => {
  beforeEach(() => {
    rmSync(join(process.env.XDG_CONFIG_HOME ?? '', 'systemd'), { force: true, recursive: true })
  })

  it('sets up from nothing and writes the config, the secrets and the bot', async () => {
    const home = makeHome()
    const bot = createBotApi()
    const model = createScriptedModel([
      { text: 'OK' },
      { text: 'OK' },
    ])
    try {
      const bin = makeTools(home)
      seedSpeechKey(home)
      const source = writeCharacterSource(home)

      const result = await runSetup({
        apiRoot: bot.apiRoot,
        bin,
        home,
        steps: [
          ...commonSteps(model, source),
          { keys: ENTER, prompt: 'Embeddings for her memory' },
          { keys: ENTER, prompt: 'Where her shell runs' },
          ...pluginSteps,
          { keys: `${DOWN}${ENTER}`, prompt: 'Her browser' },
        ],
      })

      expect(result.output).toContain('ravu setup')
      expect(result.output).toContain('Model provider')
      expect(result.output).toContain('BotFather')
      expect(result.output).toContain('Send this bot any message now.')
      expect(result.output).toContain('That is Ada (@ada).')
      expect(result.output).toContain('she answers on Telegram, starting with the message you sent her bot')

      const config = Bun.TOML.parse(readFileSync(join(result.configHome, 'ravu', 'config.toml'), 'utf8')) as {
        plugins: { 'ravuchat': unknown, 'stt': unknown, 'telegram': unknown, 'tts': { provider: unknown }, 'web-search': unknown }
      }
      expect(config).toMatchObject({
        character: 'tess',
        model: 'gpt-test',
        model_provider: 'custom',
        model_providers: {
          custom: {
            base_url: `${model.url.origin}/v1/`,
            env_key: 'RAVU_MODEL_API_KEY',
            wire_api: 'responses',
          },
        },
        time_zone: 'Asia/Tokyo',
      })
      expect(config.plugins.telegram).toBe(true)
      expect(config.plugins.ravuchat).toBe(false)
      expect(config.plugins.stt).toBe(false)
      expect(config.plugins.tts.provider).toEqual(expect.any(String))
      expect(config.plugins['web-search']).toEqual({
        backends: ['tavily'],
      })
      const secrets = join(result.configHome, 'ravu', 'secrets.env')
      expect(readFileSync(secrets, 'utf8')).toBe('OPENAI_API_KEY=sk-test\nRAVU_MODEL_API_KEY=good-key\nTELEGRAM_BOT_TOKEN=test-token\n')
      expect(statSync(secrets).mode & 0o777).toBe(0o600)
      expect(readFileSync(join(result.configHome, 'ravu', 'characters', '.agents', 'skills', 'tess', 'SKILL.md'), 'utf8')).toContain('You are a test character.')
      expect(Bun.TOML.parse(readFileSync(join(result.configHome, 'ravu', 'ravugram', 'config.toml'), 'utf8'))).toEqual({
        api_root: bot.apiRoot,
        owner_user_id: 42,
      })
      expect(existsSync(unitPath())).toBe(true)
      expect(model.requests).toHaveLength(1)
      expect(bot.getMeCalls()).toBe(2)
      expect(bot.getUpdatesCalls()).toBe(1)
      expect(bot.getUpdatesQueries()).toEqual(['?timeout=0'])
    }
    finally {
      await model.server.stop(true)
      await bot.server.stop(true)
      removeHome(home)
    }
  })

  it('asks where her shell runs and states the warning for local mode', async () => {
    const home = makeHome()
    const bot = createBotApi()
    const model = createScriptedModel([
      { text: 'OK' },
      { text: 'OK' },
    ])
    try {
      const bin = makeTools(home)
      seedSpeechKey(home)
      const source = writeCharacterSource(home)

      const result = await runSetup({
        apiRoot: bot.apiRoot,
        bin,
        home,
        steps: [
          ...commonSteps(model, source),
          { keys: ENTER, prompt: 'Embeddings for her memory' },
          { keys: ENTER, prompt: 'Where her shell runs' },
          ...pluginSteps,
          { keys: `${DOWN}${ENTER}`, prompt: 'Her browser' },
        ],
      })

      expect(result.output).toContain('Where her shell runs')
      expect(result.output).toContain('A classifier cannot see what a shell script or a browser will do once allowed')
      expect(result.output).toContain('Her browser')
      const config = Bun.TOML.parse(readFileSync(join(result.configHome, 'ravu', 'config.toml'), 'utf8')) as {
        plugins: Record<string, unknown>
      }
      expect(config.plugins.shell).toEqual({ backend: 'local' })
      expect(config.plugins['shell-local']).toBe(true)
      expect(JSON.parse(readFileSync(join(result.configHome, 'ravu', 'agent-browser.json'), 'utf8'))).toEqual({
        headed: true,
        profile: join(home, 'data-home', 'browser', 'profile'),
      })
    }
    finally {
      await model.server.stop(true)
      await bot.server.stop(true)
      removeHome(home)
    }
  })

  it('stops before asking questions when a required tool is missing', async () => {
    const home = makeHome()
    const bin = join(home, 'bin')
    mkdirSync(bin, { recursive: true })
    fakeExecutable(join(bin, 'git'), 'exit 0')
    try {
      await expect(runSetup({
        apiRoot: 'http://127.0.0.1:1',
        bin,
        home,
        steps: [],
      })).rejects.toThrow('Required tools are missing')
    }
    finally {
      removeHome(home)
    }
  })

  it('offers docker as a place for her shell and reports whether it answers', async () => {
    const home = makeHome()
    const bot = createBotApi()
    const model = createScriptedModel([
      { text: 'OK' },
      { text: 'OK' },
      { text: 'OK' },
    ])
    try {
      const bin = makeTools(home)
      seedSpeechKey(home)
      const source = writeCharacterSource(home)

      const result = await runSetup({
        apiRoot: bot.apiRoot,
        bin,
        home,
        steps: [
          ...commonSteps(model, source),
          { keys: ENTER, prompt: 'Embeddings for her memory' },
          { keys: `${DOWN}${ENTER}`, prompt: 'Where her shell runs' },
          ...pluginSteps,
        ],
      })

      expect(result.output).toContain('Where her shell runs')
      expect(result.output).not.toContain('Her browser')
      expect(result.output).toContain('Docker container')
      expect(result.output).toContain('shell-docker: docker answers')
      const config = Bun.TOML.parse(readFileSync(join(result.configHome, 'ravu', 'config.toml'), 'utf8')) as {
        plugins: Record<string, unknown>
      }
      expect(config.plugins.shell).toEqual({ backend: 'docker' })
      expect(config.plugins['shell-docker']).toBe(true)
      expect(config.plugins['shell-local']).toBe(false)
      expect(config.plugins['shell-ssh']).toBe(false)
    }
    finally {
      await model.server.stop(true)
      await bot.server.stop(true)
      removeHome(home)
    }
  })

  it('offers ssh as a place for her shell and writes its settings', async () => {
    const home = makeHome()
    const bot = createBotApi()
    const model = createScriptedModel([
      { text: 'OK' },
      { text: 'OK' },
      { text: 'OK' },
    ])
    try {
      const bin = makeTools(home)
      seedSpeechKey(home)
      fakeExecutable(join(bin, 'ssh'), 'echo ok')
      const source = writeCharacterSource(home)

      const result = await runSetup({
        apiRoot: bot.apiRoot,
        bin,
        home,
        steps: [
          ...commonSteps(model, source),
          { keys: ENTER, prompt: 'Embeddings for her memory' },
          { keys: `${DOWN}${DOWN}${ENTER}`, prompt: 'Where her shell runs' },
          { keys: `her.example.com${ENTER}`, prompt: 'Host' },
          { keys: `her${ENTER}`, prompt: 'User' },
          { keys: `2222${ENTER}`, prompt: 'Port' },
          { keys: ENTER, prompt: 'Identity file' },
          { keys: ENTER, prompt: 'Command that starts cua-driver there' },
          ...pluginSteps,
        ],
      })

      expect(result.output).toContain('Where her shell runs')
      expect(result.output).not.toContain('Her browser')
      expect(result.output).toContain('machine you reach over SSH')
      expect(result.output).toContain('shell-ssh: her@her.example.com answers')
      const config = Bun.TOML.parse(readFileSync(join(result.configHome, 'ravu', 'config.toml'), 'utf8')) as {
        plugins: Record<string, unknown>
      }
      expect(config.plugins.shell).toEqual({ backend: 'ssh' })
      expect(config.plugins['shell-ssh']).toEqual({
        host: 'her.example.com',
        port: 2222,
        user: 'her',
      })
      expect(config.plugins['shell-local']).toBe(false)
      expect(config.plugins['shell-docker']).toBe(false)
    }
    finally {
      await model.server.stop(true)
      await bot.server.stop(true)
      removeHome(home)
    }
  })

  it('writes an embedding endpoint it has checked', async () => {
    const home = makeHome()
    const bot = createBotApi()
    const model = createScriptedModel([
      { text: 'OK' },
      { text: 'OK' },
      { text: 'OK' },
    ])
    const embeddings = createEmbeddingsApi()
    try {
      const source = writeCharacterSource(home)
      seedSpeechKey(home)

      const result = await runSetup({
        apiRoot: bot.apiRoot,
        bin: makeTools(home),
        home,
        steps: [
          ...commonSteps(model, source),
          { keys: `${UP}${ENTER}`, prompt: 'Embeddings for her memory' },
          { keys: `${embeddings.url}${ENTER}`, prompt: 'Embeddings base URL' },
          { keys: `qwen3-embedding${ENTER}`, prompt: 'Embedding model' },
          { keys: `wrong-key${ENTER}`, prompt: 'Embeddings API key' },
          { keys: `${UP}${ENTER}`, prompt: 'Embeddings for her memory' },
          { keys: `${embeddings.url}${ENTER}`, prompt: 'Embeddings base URL' },
          { keys: `qwen3-embedding${ENTER}`, prompt: 'Embedding model' },
          { keys: `embed-key${ENTER}`, prompt: 'Embeddings API key' },
          { keys: ENTER, prompt: 'Where her shell runs' },
          ...localPluginSteps,
        ],
      })

      expect(result.output).toContain('qwen3-embedding did not work: HTTP 401')
      expect(result.output).toContain('qwen3-embedding returns 3 numbers per text')
      const config = Bun.TOML.parse(readFileSync(join(result.configHome, 'ravu', 'config.toml'), 'utf8')) as { plugins: unknown }
      expect(config.plugins).toMatchObject({
        'memory-baseline': {
          embedding: {
            apiKey: '${RAVU_EMBEDDING_API_KEY}',
            baseURL: embeddings.url,
            model: 'qwen3-embedding',
          },
        },
      })
      const secrets = readFileSync(join(result.configHome, 'ravu', 'secrets.env'), 'utf8')
      expect(secrets).toContain('RAVU_EMBEDDING_API_KEY=embed-key')
    }
    finally {
      await embeddings.server.stop(true)
      await model.server.stop(true)
      await bot.server.stop(true)
      removeHome(home)
    }
  })

  it('keeps every earlier answer and changes only the one typed', async () => {
    const home = makeHome()
    const bot = createBotApi()
    const model = createScriptedModel([
      { text: 'OK' },
    ])
    try {
      const bin = makeTools(home)
      seedSpeechKey(home)
      const configRoot = join(home, 'config-home', 'ravu')
      mkdirSync(configRoot, { recursive: true })
      writeFileSync(join(configRoot, 'config.toml'), stringify({
        character: 'tess',
        model: 'gpt-test',
        model_provider: 'custom',
        model_providers: {
          custom: {
            base_url: `${model.url.origin}/v1/`,
            env_key: 'RAVU_MODEL_API_KEY',
            wire_api: 'responses',
          },
        },
        time_zone: 'Asia/Tokyo',
      }))
      writeInstalledCharacter(configRoot)
      const secrets = writeSecrets(home, 'OPENAI_API_KEY=sk-test\nRAVU_MODEL_API_KEY=good-key\nTELEGRAM_BOT_TOKEN=test-token\n')
      const ravugram = join(configRoot, 'ravugram')
      mkdirSync(ravugram, { recursive: true })
      writeFileSync(join(ravugram, 'config.toml'), stringify({ api_root: bot.apiRoot, owner_user_id: 42 }))

      const result = await runSetup({
        apiRoot: bot.apiRoot,
        bin,
        home,
        steps: [
          { keys: ENTER, prompt: 'Model provider' },
          { keys: ENTER, prompt: 'API' },
          { keys: ENTER, prompt: 'Base URL' },
          { keys: ENTER, prompt: 'API key' },
          { keys: ENTER, prompt: 'Model' },
          { keys: ENTER, prompt: 'Character' },
          { keys: `Europe/Berlin${ENTER}`, prompt: 'Time zone' },
          { keys: ENTER, prompt: 'Where she talks' },
          { keys: ENTER, prompt: 'Embeddings for her memory' },
          { keys: ENTER, prompt: 'Where her shell runs' },
          { keys: skipSpeech, prompt: 'Speech to text' },
          { keys: ENTER, prompt: 'Text to speech' },
          { keys: ENTER, prompt: 'Search backends' },
          { keys: ENTER, prompt: 'tavily API key, or press Enter to go without one' },
          browserStep,
        ],
      })

      expect(Bun.TOML.parse(readFileSync(join(configRoot, 'config.toml'), 'utf8'))).toMatchObject({
        character: 'tess',
        model: 'gpt-test',
        model_provider: 'custom',
        plugins: {
          shell: { backend: 'local' },
        },
        time_zone: 'Europe/Berlin',
      })
      expect(readFileSync(secrets, 'utf8')).toBe('OPENAI_API_KEY=sk-test\nTELEGRAM_BOT_TOKEN=test-token\nRAVU_MODEL_API_KEY=good-key\n')
      expect(model.requests).toHaveLength(1)
      expect(bot.getMeCalls()).toBe(2)
      expect(bot.getUpdatesCalls()).toBe(0)
      expect(result.output).not.toContain('That key did not work')
    }
    finally {
      await model.server.stop(true)
      await bot.server.stop(true)
      removeHome(home)
    }
  })

  it('asks for a model key again when its test call fails, and installs no service when told not to', async () => {
    const home = makeHome()
    const bot = createBotApi()
    const model = createScriptedModel([
      { text: 'OK' },
    ])
    try {
      const bin = makeTools(home)
      seedSpeechKey(home)
      const source = writeCharacterSource(home)

      const result = await runSetup({
        apiRoot: bot.apiRoot,
        bin,
        home,
        modelsFailures: 1,
        service: false,
        steps: [
          { keys: `${anotherProvider}${ENTER}`, prompt: 'Model provider' },
          { keys: ENTER, prompt: 'API' },
          { keys: `${model.url.origin}/v1/${ENTER}`, prompt: 'Base URL' },
          { keys: `bad-key${ENTER}`, prompt: 'API key' },
          { keys: `good-key${ENTER}`, prompt: 'API key' },
          { keys: `${DOWN}${ENTER}`, prompt: 'Model' },
          { keys: `${DOWN.repeat(5)}${ENTER}`, prompt: 'Character' },
          { keys: `${source}${ENTER}`, prompt: 'Source of the character' },
          { keys: `Asia/Tokyo${ENTER}`, prompt: 'Time zone' },
          { keys: ENTER, prompt: 'Where she talks' },
          { keys: ENTER, prompt: 'Embeddings for her memory' },
          { keys: ENTER, prompt: 'Where her shell runs' },
          ...localPluginSteps,
        ],
      })

      expect(result.output).toContain('That key did not work')
      expect(readFileSync(join(result.configHome, 'ravu', 'secrets.env'), 'utf8')).toBe('OPENAI_API_KEY=sk-test\nRAVU_MODEL_API_KEY=good-key\nTELEGRAM_BOT_TOKEN=test-token\n')
      expect(model.requests).toHaveLength(1)
      expect(result.output).toContain('start her with `ravu serve`')
      expect(existsSync(unitPath())).toBe(false)
    }
    finally {
      await model.server.stop(true)
      await bot.server.stop(true)
      removeHome(home)
    }
  })

  it('asks for the character from the installed ones', async () => {
    const home = makeHome()
    const bot = createBotApi()
    const model = createScriptedModel([
      { text: 'OK' },
    ])
    try {
      const bin = makeTools(home)
      seedSpeechKey(home)
      const configRoot = join(home, 'config-home', 'ravu')
      mkdirSync(configRoot, { recursive: true })
      writeFileSync(join(configRoot, 'config.toml'), stringify({
        model: 'gpt-test',
        model_provider: 'custom',
        model_providers: {
          custom: { base_url: `${model.url.origin}/v1/`, env_key: 'RAVU_MODEL_API_KEY' },
        },
        time_zone: 'Asia/Tokyo',
      }))
      writeCharacterFolder(join(configRoot, 'characters', '.agents', 'skills', 'ada'), 'ada')
      writeCharacterFolder(join(configRoot, 'characters', '.agents', 'skills', 'tess'))
      writeSecrets(home, 'OPENAI_API_KEY=sk-test\nRAVU_MODEL_API_KEY=good-key\nTELEGRAM_BOT_TOKEN=test-token\n')
      const ravugram = join(configRoot, 'ravugram')
      mkdirSync(ravugram, { recursive: true })
      writeFileSync(join(ravugram, 'config.toml'), stringify({ api_root: bot.apiRoot, owner_user_id: 42 }))

      const result = await runSetup({
        apiRoot: bot.apiRoot,
        bin,
        home,
        steps: [
          { keys: ENTER, prompt: 'Model provider' },
          { keys: ENTER, prompt: 'API' },
          { keys: ENTER, prompt: 'Base URL' },
          { keys: ENTER, prompt: 'API key' },
          { keys: ENTER, prompt: 'Model' },
          { keys: `${DOWN}${ENTER}`, prompt: 'Character' },
          { keys: ENTER, prompt: 'Time zone' },
          { keys: ENTER, prompt: 'Where she talks' },
          { keys: ENTER, prompt: 'Embeddings for her memory' },
          { keys: ENTER, prompt: 'Where her shell runs' },
          { keys: skipSpeech, prompt: 'Speech to text' },
          { keys: ENTER, prompt: 'Text to speech' },
          { keys: ENTER, prompt: 'Search backends' },
          { keys: ENTER, prompt: 'tavily API key, or press Enter to go without one' },
          browserStep,
        ],
      })

      expect(result.output).toContain('ada')
      expect(result.output).toContain('tess')
      expect(Bun.TOML.parse(readFileSync(join(configRoot, 'config.toml'), 'utf8'))).toMatchObject({ character: 'tess' })
    }
    finally {
      await model.server.stop(true)
      await bot.server.stop(true)
      removeHome(home)
    }
  })

  it('installs a built-in character under the name the owner gives her', async () => {
    const home = makeHome()
    const bot = createBotApi()
    const model = createScriptedModel([
      { text: 'OK' },
    ])
    try {
      const bin = makeTools(home)
      seedSpeechKey(home)
      const configRoot = join(home, 'config-home', 'ravu')
      mkdirSync(configRoot, { recursive: true })
      writeFileSync(join(configRoot, 'config.toml'), stringify({
        model: 'gpt-test',
        model_provider: 'custom',
        model_providers: {
          custom: { base_url: `${model.url.origin}/v1/`, env_key: 'RAVU_MODEL_API_KEY' },
        },
        time_zone: 'Asia/Tokyo',
      }))
      writeSecrets(home, 'OPENAI_API_KEY=sk-test\nRAVU_MODEL_API_KEY=good-key\nTELEGRAM_BOT_TOKEN=test-token\n')
      const ravugram = join(configRoot, 'ravugram')
      mkdirSync(ravugram, { recursive: true })
      writeFileSync(join(ravugram, 'config.toml'), stringify({ api_root: bot.apiRoot, owner_user_id: 42 }))

      await runSetup({
        apiRoot: bot.apiRoot,
        bin,
        home,
        steps: [
          { keys: ENTER, prompt: 'Model provider' },
          { keys: ENTER, prompt: 'API' },
          { keys: ENTER, prompt: 'Base URL' },
          { keys: ENTER, prompt: 'API key' },
          { keys: ENTER, prompt: 'Model' },
          { keys: ENTER, prompt: 'Character' },
          { keys: `ゆき${ENTER}`, prompt: 'Her name' },
          { keys: `yuki${ENTER}`, prompt: 'A short ID for her files' },
          { keys: ENTER, prompt: 'Time zone' },
          { keys: ENTER, prompt: 'Where she talks' },
          { keys: ENTER, prompt: 'Embeddings for her memory' },
          { keys: ENTER, prompt: 'Where her shell runs' },
          { keys: skipSpeech, prompt: 'Speech to text' },
          { keys: ENTER, prompt: 'Text to speech' },
          { keys: ENTER, prompt: 'Search backends' },
          { keys: ENTER, prompt: 'tavily API key, or press Enter to go without one' },
          browserStep,
        ],
      })

      expect(Bun.TOML.parse(readFileSync(join(configRoot, 'config.toml'), 'utf8'))).toMatchObject({ character: 'yuki' })
      expect(readFileSync(join(configRoot, 'characters', '.agents', 'skills', 'yuki', 'SKILL.md'), 'utf8')).toContain('# ゆき')
    }
    finally {
      await model.server.stop(true)
      await bot.server.stop(true)
      removeHome(home)
    }
  })

  it('writes nothing when the owner cancels a prompt', async () => {
    const home = makeHome()
    try {
      const bin = makeTools(home)
      seedSpeechKey(home)

      const result = runSetup({
        apiRoot: 'http://127.0.0.1:1',
        bin,
        home,
        steps: [
          { keys: CANCEL, prompt: 'Model provider' },
        ],
      })

      await expect(result).rejects.toThrow('Cancelled.')
      expect(existsSync(join(home, 'config-home', 'ravu', 'config.toml'))).toBe(false)
    }
    finally {
      removeHome(home)
    }
  })

  it('skips a plugin that is already set up, and sets up the one it is named', async () => {
    const home = makeHome()
    const bot = createBotApi()
    try {
      const bin = makeTools(home)
      const configRoot = join(home, 'config-home', 'ravu')
      mkdirSync(configRoot, { recursive: true })
      writeFileSync(join(configRoot, 'config.toml'), stringify({
        plugins: {
          stt: { provider: 'deepseek' },
        },
      }))
      writeSecrets(home, 'DEEPSEEK_API_KEY=sk-deepseek\nOPENAI_API_KEY=sk-test\nTELEGRAM_BOT_TOKEN=test-token\n')

      const skipped = await runSetup({
        apiRoot: bot.apiRoot,
        bin,
        home,
        plugin: 'stt',
        steps: [],
      })

      expect(skipped.output).toContain('stt is already set up.')
      expect(Bun.TOML.parse(readFileSync(join(configRoot, 'config.toml'), 'utf8'))).toMatchObject({
        plugins: {
          stt: { provider: 'deepseek' },
        },
      })

      const forced = await runSetup({
        apiRoot: bot.apiRoot,
        bin,
        flags: {
          provider: ['openai'],
        },
        force: true,
        home,
        plugin: 'stt',
        steps: [],
      })

      expect(forced.output).not.toContain('stt is already set up.')
      expect(Bun.TOML.parse(readFileSync(join(configRoot, 'config.toml'), 'utf8'))).toMatchObject({
        plugins: {
          stt: {
            apiKey: '${OPENAI_API_KEY}',
            provider: 'openai',
          },
        },
      })
    }
    finally {
      await bot.server.stop(true)
      removeHome(home)
    }
  })

  it('sets up a plugin even when the model in the config is broken', async () => {
    const home = makeHome()
    try {
      const bin = makeTools(home)
      const configRoot = join(home, 'config-home', 'ravu')
      mkdirSync(configRoot, { recursive: true })
      writeFileSync(join(configRoot, 'config.toml'), stringify({
        model: 'broken',
        model_provider: 'missing',
      }))
      process.env.DEEPSEEK_API_KEY = 'ds-test'

      const result = await runSetup({
        apiRoot: 'http://127.0.0.1:1',
        bin,
        flags: {
          provider: ['deepseek'],
        },
        home,
        plugin: 'stt',
        steps: [],
      })

      expect(Bun.TOML.parse(readFileSync(join(configRoot, 'config.toml'), 'utf8'))).toMatchObject({
        plugins: {
          stt: { apiKey: '${DEEPSEEK_API_KEY}', provider: 'deepseek' },
        },
      })
      expect(result.output).not.toContain('Invalid RAVU config')
    }
    finally {
      delete process.env.DEEPSEEK_API_KEY
      removeHome(home)
    }
  })

  it('sets up one plugin without asking when the flags answer it', async () => {
    const home = makeHome()
    const bot = createBotApi()
    try {
      const bin = makeTools(home)
      const configRoot = join(home, 'config-home', 'ravu')
      mkdirSync(configRoot, { recursive: true })
      writeSecrets(home, 'TAVILY_API_KEY=tvly-test\nTELEGRAM_BOT_TOKEN=test-token\n')
      process.env.DEEPSEEK_API_KEY = 'ds-test'

      const result = await runSetup({
        apiRoot: bot.apiRoot,
        bin,
        flags: {
          provider: ['tavily', 'deepseek'],
        },
        home,
        plugin: 'web-search',
        steps: [],
      })

      expect(result.output).not.toContain('Search backends')
      expect(Bun.TOML.parse(readFileSync(join(configRoot, 'config.toml'), 'utf8'))).toMatchObject({
        plugins: {
          'web-search': {
            apiKeys: {
              deepseek: '${DEEPSEEK_API_KEY}',
              tavily: '${TAVILY_API_KEY}',
            },
            backends: ['deepseek', 'tavily'],
          },
        },
      })
    }
    finally {
      delete process.env.DEEPSEEK_API_KEY
      await bot.server.stop(true)
      removeHome(home)
    }
  })

  it('asks nothing when the flags answer the whole setup', async () => {
    const home = makeHome()
    const model = createScriptedModel([
      { text: 'OK' },
    ])
    try {
      const bin = makeTools(home)
      const configRoot = join(home, 'config-home', 'ravu')
      writeInstalledCharacter(configRoot)
      writeSecrets(home, 'RAVU_MODEL_API_KEY=good-key\n')

      const result = await runSetup({
        apiRoot: 'http://127.0.0.1:1',
        bin,
        flags: {
          baseUrl: `${model.url.origin}/v1`,
          character: 'tess',
          model: 'gpt-test',
          plugins: [],
          provider: ['custom'],
          timeZone: 'Asia/Tokyo',
        },
        home,
        steps: [],
      })

      expect(result.output).not.toContain('Plugins')
      expect(result.output).not.toContain('Model provider')
      expect(result.output).not.toContain('API key')
      expect(Bun.TOML.parse(readFileSync(join(configRoot, 'config.toml'), 'utf8'))).toMatchObject({
        character: 'tess',
        model: 'gpt-test',
        model_provider: 'custom',
        plugins: {
          'memory-baseline': false,
          'shell': false,
        },
        time_zone: 'Asia/Tokyo',
      })
    }
    finally {
      await model.server.stop(true)
      removeHome(home)
    }
  })
})

describe('ravu setup with codex', () => {
  it('signs her in by device code and asks no API key', async () => {
    const home = makeHome()
    const bot = createBotApi()
    try {
      await import('./fixtures/codex-fetch')
      const bin = makeTools(home)
      seedSpeechKey(home)
      const source = writeCharacterSource(home)
      const codexLog = join(home, 'codex.log')

      const result = await runSetup({
        apiRoot: bot.apiRoot,
        bin,
        codexLog,
        home,
        steps: [
          { keys: `${DOWN.repeat(5)}${ENTER}`, prompt: 'Model provider' },
          { keys: `${DOWN}${ENTER}`, prompt: 'Model' },
          { keys: `${DOWN.repeat(5)}${ENTER}`, prompt: 'Character' },
          { keys: `${source}${ENTER}`, prompt: 'Source of the character' },
          { keys: `Asia/Tokyo${ENTER}`, prompt: 'Time zone' },
          { keys: ENTER, prompt: 'Where she talks' },
          { keys: ENTER, prompt: 'Embeddings for her memory' },
          { keys: ENTER, prompt: 'Where her shell runs' },
          ...localPluginSteps,
        ],
      })

      expect(result.output).toContain('Model provider')
      expect(result.output).toContain('codex')
      expect(result.output).toContain('Open https://auth.openai.com/codex/device and enter the code TEST-CODE.')
      expect(result.output).toContain('Signed in to Codex.')
      expect(result.output).not.toContain('◆  API key')
      expect(result.output).toContain('codex sign-in:')
      expect(result.output).toContain('model: OK')

      const configRoot = join(result.configHome, 'ravu')
      const config = Bun.TOML.parse(readFileSync(join(configRoot, 'config.toml'), 'utf8'))
      expect(config).toMatchObject({
        character: 'tess',
        context_window: 400000,
        model: 'gpt-6-luna',
        model_provider: 'codex',
        time_zone: 'Asia/Tokyo',
      })
      expect(readFileSync(join(configRoot, 'secrets.env'), 'utf8')).toBe('OPENAI_API_KEY=sk-test\nTELEGRAM_BOT_TOKEN=test-token\n')

      const authPath = join(configRoot, 'codex-auth.json')
      expect(statSync(authPath).mode & 0o777).toBe(0o600)
      const signIn = JSON.parse(readFileSync(authPath, 'utf8')) as { access: string, accountId: string, refresh: string, sessionId: string }
      expect(signIn).toMatchObject({
        access: 'access-1',
        accountId: 'account-test',
        refresh: 'refresh-1',
      })
      expect(readFileSync(codexLog, 'utf8').trim().split('\n')).toEqual([
        'device code',
        'device token',
        'token 1 authorization_code',
        `model ${signIn.sessionId} account-test`,
      ])
    }
    finally {
      await bot.server.stop(true)
      removeHome(home)
    }
  })

  it('keeps the sign-in unless the owner says no', async () => {
    const home = makeHome()
    const bot = createBotApi()
    try {
      await import('./fixtures/codex-fetch')
      const bin = makeTools(home)
      const configRoot = join(home, 'config-home', 'ravu')
      mkdirSync(configRoot, { recursive: true })
      writeFileSync(join(configRoot, 'config.toml'), stringify({
        character: 'tess',
        model: 'gpt-6-luna',
        model_provider: 'codex',
        plugins: {
          'memory-baseline': false,
          'stt': false,
          'tts': { provider: 'openai' },
          'web-search': {
            backends: ['tavily'],
          },
        },
        time_zone: 'Asia/Tokyo',
      }))
      writeInstalledCharacter(configRoot)
      const secrets = writeSecrets(home, 'OPENAI_API_KEY=sk-test\nTELEGRAM_BOT_TOKEN=test-token\n')
      const ravugram = join(configRoot, 'ravugram')
      mkdirSync(ravugram, { recursive: true })
      writeFileSync(join(ravugram, 'config.toml'), stringify({ api_root: bot.apiRoot, owner_user_id: 42 }))
      const authPath = join(configRoot, 'codex-auth.json')
      const kept = {
        access: 'kept-access',
        accountId: 'account-test',
        expires: Date.now() + 3_600_000,
        refresh: 'kept-refresh',
        sessionId: 'kept-session',
      }
      writeFileSync(authPath, JSON.stringify(kept), { mode: 0o600 })
      const codexLog = join(home, 'codex.log')
      const steps = [
        { keys: ENTER, prompt: 'Model provider' },
        { keys: ENTER, prompt: 'Keep the Codex sign-in' },
        { keys: ENTER, prompt: 'Model' },
        { keys: ENTER, prompt: 'Character' },
        { keys: ENTER, prompt: 'Time zone' },
        { keys: ENTER, prompt: 'Plugins' },
        { keys: ENTER, prompt: 'Where her shell runs' },
        browserStep,
      ]

      const keptRun = await runSetup({
        apiRoot: bot.apiRoot,
        bin,
        codexLog,
        home,
        steps,
      })

      expect(keptRun.output).toContain('Keep the Codex sign-in')
      expect(keptRun.output).toContain('model: OK')
      expect(JSON.parse(readFileSync(authPath, 'utf8'))).toEqual(kept)
      expect(readFileSync(codexLog, 'utf8').trim().split('\n')).toEqual(['model kept-session account-test'])

      const newRun = await runSetup({
        apiRoot: bot.apiRoot,
        bin,
        codexLog,
        home,
        steps: [
          { keys: ENTER, prompt: 'Model provider' },
          { keys: 'n', prompt: 'Keep the Codex sign-in' },
          { keys: ENTER, prompt: 'Model' },
          { keys: ENTER, prompt: 'Character' },
          { keys: ENTER, prompt: 'Time zone' },
          { keys: ENTER, prompt: 'Plugins' },
        ],
      })

      expect(newRun.output).toContain('Open https://auth.openai.com/codex/device and enter the code TEST-CODE.')
      const signedIn = JSON.parse(readFileSync(authPath, 'utf8')) as { refresh: string, sessionId: string }
      expect(signedIn.refresh).not.toBe('kept-refresh')
      expect(signedIn.sessionId).not.toBe('kept-session')
      expect(readFileSync(secrets, 'utf8')).toBe('OPENAI_API_KEY=sk-test\nTELEGRAM_BOT_TOKEN=test-token\n')
    }
    finally {
      await bot.server.stop(true)
      removeHome(home)
    }
  })
})
