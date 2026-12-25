/* eslint-disable no-template-curly-in-string -- ${NAME} is the placeholder syntax */
import type { PluginManifest } from '../src/plugins'

import process from 'node:process'

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'
import { xdgConfig, xdgData } from 'xdg-basedir'

import { createFakeBotApi } from '../../../services/ravugram/test/helpers'
import { readCharacter } from '../src/character'
import { loadConfig, readConfigTable, resolveDecisionConfig, resolveRavuHome, resolveWorkspace } from '../src/config'
import { installedManifest, loadPlugins } from '../src/plugins'
import { manifestsFor } from '../src/plugins/manifests'
import { executeRavu, makeHome, removeHome, runRavu, startRavu, writeCharacter, writeConfig, writePlugin, writeRavugramConfig } from './helpers'
import { createDecisionModel, createScriptedModel } from './model'

const echoServer = join(import.meta.dirname, 'fixtures/echo-secret.ts')

const fixtureManifest = (): PluginManifest => ({
  mcpServers: {
    fixture: {
      args: [echoServer],
      command: 'bun',
      env: {
        RAVU_TEST_SECRET: '${RAVU_TEST_SECRET}',
      },
    },
  },
  plugin: 'plugin.js',
  skills: ['skills/sample'],
})

const fixtureFiles: Record<string, string> = {
  'plugin.js': `import { writeFileSync } from 'node:fs'
writeFileSync(process.env.RAVU_TEST_MARKER, 'loaded')
export default ({ keys, provide }) => {
  provide('fixture/plugin', {
    dependsOn: { journal: keys.journal },
    build: ({ dependsOn }) => {
      if (dependsOn.journal == null)
        throw new Error('the Journal was not available')
      return { name: 'fixture' }
    },
  })
}
`,
  'skills/sample/SKILL.md': `---
name: sample
description: A sample skill.
---

Read this when the test needs a skill.
`,
}

const cleanup: (() => void)[] = []

afterEach(() => {
  cleanup.splice(0).forEach(fn => fn())
})

describe('plugins', () => {
  it('lists an installed plugin without running it', async () => {
    const home = makeHome()
    cleanup.push(() => removeHome(home))
    const marker = join(home, 'loaded')
    await writePlugin(home, 'fixture', fixtureManifest(), fixtureFiles)

    const result = await executeRavu(home, ['plugin', 'list'])

    expect(result.code).toBe(0)
    expect(result.stdout).toContain('fixture\tpackage\tenabled')
    expect(existsSync(marker)).toBe(false)
  })

  it('enables and disables a default', async () => {
    const home = makeHome()
    cleanup.push(() => removeHome(home))
    writeConfig(home, {
      plugins: { telegram: false },
    })

    expect((await executeRavu(home, ['plugin', 'list'])).stdout).toContain('telegram\tbuilt-in\tdisabled')
    expect((await executeRavu(home, ['plugin', 'list'])).stdout).toContain('shell\tbuilt-in\tenabled')

    expect((await executeRavu(home, ['plugin', 'enable', 'telegram'])).code).toBe(0)
    expect((await executeRavu(home, ['plugin', 'list'])).stdout).toContain('telegram\tbuilt-in\tenabled')

    expect((await executeRavu(home, ['plugin', 'disable', 'shell'])).code).toBe(0)
    expect((await executeRavu(home, ['plugin', 'list'])).stdout).toContain('shell\tbuilt-in\tdisabled')
  })

  it('keeps the options of a plugin that it disables and enables', async () => {
    const home = makeHome()
    cleanup.push(() => removeHome(home))
    writeConfig(home, {
      plugins: {
        'memory-baseline-dreaming': { hour: 3 },
        'telegram': false,
      },
    })
    const table = (): unknown => (readConfigTable(join(home, 'config.toml')).plugins as Record<string, unknown>)['memory-baseline-dreaming']
    const loaded = (): unknown => loadPlugins({
      character: {
        folder: home,
        path: home,
        plugins: {},
        text: '',
      },
      home: { config: home, data: home, fromEnv: true },
      pluginsConfig: readConfigTable(join(home, 'config.toml')).plugins as Record<string, Record<string, unknown>>,
      secrets: new Set(),
      workspace: home,
    }).find(plugin => plugin.name === 'memory-baseline-dreaming')?.options

    await executeRavu(home, ['plugin', 'disable', 'memory-baseline-dreaming'])
    expect(table()).toEqual({ enabled: false, hour: 3 })
    expect((await executeRavu(home, ['plugin', 'list'])).stdout).toContain('memory-baseline-dreaming\tbuilt-in\tdisabled')

    await executeRavu(home, ['plugin', 'enable', 'memory-baseline-dreaming'])
    expect(table()).toEqual({ hour: 3 })
    expect((await executeRavu(home, ['plugin', 'list'])).stdout).toContain('memory-baseline-dreaming\tbuilt-in\tenabled')
    expect(loaded()).toEqual({ hour: 3 })
  })

  it('adds a plugin from a local path', async () => {
    const home = makeHome()
    const source = mkdtempSync(join(tmpdir(), 'ravu-plugin-source-'))
    cleanup.push(() => {
      removeHome(home)
      rmSync(source, { force: true, recursive: true })
    })
    mkdirSync(source, { recursive: true })
    writeFileSync(join(source, 'package.json'), JSON.stringify({
      name: 'local-plugin',
      ravu: {},
      type: 'module',
      version: '1.0.0',
    }))

    const added = await executeRavu(home, ['plugin', 'add', `file:${source}`])
    expect(added.code).toBe(0)

    const listed = await executeRavu(home, ['plugin', 'list'])
    expect(listed.stdout).toContain('local-plugin\tpackage\tenabled')
  })

  it('runs an installed plugin\'s command with the arguments after its name', async () => {
    const home = makeHome()
    cleanup.push(() => removeHome(home))
    await writePlugin(home, 'commander', { command: './cli.ts' }, {
      'cli.ts': 'export default async args => console.log(args.join(\' \'))\n',
    })

    const result = await runRavu(home, [
      'plugin',
      'commander',
      'report',
      '--since',
      'today',
    ])

    expect(result.stdout).toBe('report --since today\n')
    expect((await executeRavu(home, ['plugin', 'list-everything'])).stderr).toContain('list-everything')
  })
})

describe('manifests', () => {
  it('gives consumers resolved skill paths and the config MCP servers', async () => {
    const home = makeHome()
    cleanup.push(() => removeHome(home))
    const dir = await writePlugin(home, 'fixture', {
      skills: ['skills/sample'],
    }, fixtureFiles)
    writeCharacter(home)
    const plugins = loadPlugins({
      character: readCharacter({ config: home, data: home, fromEnv: true }, 'test'),
      home: { config: home, data: home, fromEnv: true },
      pluginsConfig: { shell: false, telegram: false },
      secrets: new Set(),
      workspace: join(home, 'workspace'),
    })
    const manifests = manifestsFor(plugins, {
      extra: {
        command: 'bun',
        env: { TOKEN: '7' },
      },
    }, { args: [], command: '/ravu' })

    expect(manifests.fixture?.skills).toEqual([
      join(dir, 'skills/sample'),
    ])
    expect(manifests.mcp?.mcpServers).toMatchObject({
      extra: {
        command: process.execPath,
        env: { BUN_BE_BUN: '1', TOKEN: '7' },
      },
    })
  })

  it('rejects a manifest whose MCP server or skills are malformed', () => {
    expect(() => installedManifest({
      mcpServers: {
        bad: { command: 1 },
      },
    }, 'a manifest')).toThrow(/Invalid plugin manifest at a manifest/)
    expect(() => installedManifest({
      skills: [1],
    }, 'a manifest')).toThrow(/Invalid plugin manifest at a manifest/)
  })

  it('writes a built-in skill into the runtime and lists it in the manifest', () => {
    const home = makeHome()
    cleanup.push(() => removeHome(home))
    writeCharacter(home)
    const plugins = loadPlugins({
      character: readCharacter({ config: home, data: home, fromEnv: true }, 'test'),
      environment: {},
      home: { config: home, data: home, fromEnv: true },
      pluginsConfig: { telegram: false },
      secrets: new Set(),
      workspace: join(home, 'workspace'),
    })
    const baseline = plugins.find(plugin => plugin.name === 'skills-baseline')!
    const manifests = manifestsFor(plugins, {}, { args: [], command: '/ravu' })
    const builtIn = join(home, 'runtime', 'builtin-skills', 'skills-baseline')

    expect(baseline.manifest.skills).toEqual([
      'delegate',
      'documents',
      'places',
      'video',
      'weather',
      'web-pages',
    ])
    expect(readFileSync(join(builtIn, 'delegate', 'SKILL.md'), 'utf8')).toContain('acpx <worker> sessions ensure')
    expect(readFileSync(join(builtIn, 'documents', 'SKILL.md'), 'utf8')).toContain('pymupdf')
    expect(manifests.shell?.skills).toBeUndefined()
    expect(existsSync(join(home, 'runtime', 'builtin-skills', 'skill-creator', 'skill-creator', 'scripts', 'quick_validate.py'))).toBe(true)
    expect(manifests['skills-baseline']?.skills).toEqual([
      join(builtIn, 'delegate'),
      join(builtIn, 'documents'),
      join(builtIn, 'places'),
      join(builtIn, 'video'),
      join(builtIn, 'weather'),
      join(builtIn, 'web-pages'),
    ])
  })
})

describe('config', () => {
  it('expands variables and collects secrets', () => {
    const home = makeHome()
    cleanup.push(() => {
      removeHome(home)
      delete process.env.RAVU_TEST_CONFIG_SECRET
    })
    process.env.RAVU_TEST_CONFIG_SECRET = 'config-secret'
    writeConfig(home, {
      mcpServers: {
        echo: {
          command: 'echo',
          env: {
            CHILD: '${RAVU_HOME}/child',
            TOKEN: '${RAVU_TEST_CONFIG_SECRET}',
          },
        },
      },
      model: {
        apiKey: '${RAVU_TEST_CONFIG_SECRET}',
        baseURL: 'https://example.invalid/v1/',
        model: 'test',
      },
      workspace: '${RAVU_HOME}/space',
    })

    const { config, secrets } = loadConfig({ config: home, data: home, fromEnv: true })

    expect(config.workspace).toBe(join(home, 'space'))
    expect(config.model).toMatchObject({ apiKey: 'config-secret' })
    const echo = config.mcpServers.echo as { env: Record<string, string> }
    expect(echo.env.CHILD).toBe(`${home}/child`)
    expect(secrets.has('config-secret')).toBe(true)
    expect(secrets.has(home)).toBe(false)
  })

  it('names a missing variable', () => {
    const home = makeHome()
    cleanup.push(() => removeHome(home))
    delete process.env.RAVU_TEST_MISSING_VARIABLE
    writeConfig(home, {
      model: {
        apiKey: '${RAVU_TEST_MISSING_VARIABLE}',
        baseURL: 'https://example.invalid/v1/',
        model: 'test',
      },
    })

    expect(() => loadConfig({ config: home, data: home, fromEnv: true })).toThrow(/RAVU_TEST_MISSING_VARIABLE/)
  })

  it('uses the model as the decision model unless another is set', () => {
    const model = {
      api: 'responses' as const,
      apiKey: 'first',
      baseURL: 'https://first.example/v1/',
      model: 'first-model',
      provider: 'first',
    }

    expect(resolveDecisionConfig({ model })).toEqual({
      api: 'responses',
      apiKey: 'first',
      baseURL: 'https://first.example/v1/',
      model: 'first-model',
      provider: 'first',
      type: 'chat',
    })
    expect(resolveDecisionConfig({
      decision: {
        api: 'messages',
        apiKey: 'decision',
        baseURL: 'https://decision.example/v1/',
        headers: { 'x-test': 'yes' },
        model: 'decision-model',
        provider: 'decision',
        reasoningEffort: 'low',
        type: 'decisions',
      },
      model,
    })).toEqual({
      api: 'messages',
      apiKey: 'decision',
      baseURL: 'https://decision.example/v1/',
      headers: { 'x-test': 'yes' },
      model: 'decision-model',
      provider: 'decision',
      reasoningEffort: 'low',
      type: 'decisions',
    })
  })

  it('resolves the workspace default', () => {
    expect(resolveWorkspace(undefined, { config: '/ravu', data: '/ravu', fromEnv: true })).toBe('/ravu/workspace')
    expect(resolveWorkspace('/custom', { config: '/ravu', data: '/ravu', fromEnv: true })).toBe('/custom')
    expect(resolveWorkspace(undefined, { config: '/ravu', data: '/ravu', fromEnv: false })).toMatch(/Documents\/ravu$/)
  })

  it('reads RAVU_HOME from the environment', () => {
    const previous = process.env.RAVU_HOME
    cleanup.push(() => {
      if (previous === undefined)
        delete process.env.RAVU_HOME
      else
        process.env.RAVU_HOME = previous
    })
    process.env.RAVU_HOME = join(tmpdir(), 'ravu-home')
    expect(resolveRavuHome()).toEqual({
      config: join(tmpdir(), 'ravu-home'),
      data: join(tmpdir(), 'ravu-home'),
      fromEnv: true,
    })
    process.env.RAVU_HOME = ''
    expect(resolveRavuHome()).toEqual({
      config: join(xdgConfig!, 'ravu'),
      data: join(xdgData!, 'ravu'),
      fromEnv: false,
    })
    delete process.env.RAVU_HOME
    expect(resolveRavuHome()).toEqual({
      config: join(xdgConfig!, 'ravu'),
      data: join(xdgData!, 'ravu'),
      fromEnv: false,
    })
  })

  it('stops startup until the owner sets a model', async () => {
    const home = makeHome()
    cleanup.push(() => removeHome(home))
    writeConfig(home, {})

    const result = await runRavu(home, ['serve'])

    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain('No model is set. Run `ravu setup`.')
  })

  it('expands ${workspace} to the resolved workspace', () => {
    const home = makeHome()
    cleanup.push(() => removeHome(home))
    writeConfig(home, {
      mcpServers: {
        echo: {
          command: 'echo',
          env: { SPACE: '${workspace}' },
        },
      },
      workspace: join(home, 'space'),
    })

    const { config } = loadConfig({ config: home, data: home, fromEnv: true })

    expect((config.mcpServers.echo as { env: Record<string, string> }).env.SPACE).toBe(join(home, 'space'))
  })

  it('refuses a config table that is not a TOML table', () => {
    const home = makeHome()
    cleanup.push(() => removeHome(home))
    writeFileSync(join(home, 'config.toml'), '[unclosed\n')

    expect(() => readConfigTable(join(home, 'config.toml'))).toThrow()
  })

  it('stops startup on a wrong config field', async () => {
    const home = makeHome()
    cleanup.push(() => removeHome(home))
    writeCharacter(home)
    writeConfig(home, { timeZone: 5 })

    const result = await runRavu(home, ['serve'])

    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain(`Invalid RAVU config at ${join(home, 'config.toml')}`)
    expect(result.stderr).toContain('time_zone')
  })
})

describe('directories', () => {
  it('splits config from data when RAVU_HOME is unset', async () => {
    const home = makeHome()
    const configRoot = mkdtempSync(join(tmpdir(), 'ravu-config-'))
    const dataRoot = mkdtempSync(join(tmpdir(), 'ravu-data-'))
    const data = join(dataRoot, 'ravu')
    cleanup.push(() => {
      removeHome(home)
      rmSync(configRoot, { force: true, recursive: true })
      rmSync(dataRoot, { force: true, recursive: true })
    })
    await writePlugin(data, 'fixture', {})

    const overrides = { RAVU_HOME: undefined, XDG_CONFIG_HOME: configRoot, XDG_DATA_HOME: dataRoot }
    expect((await runRavu(home, ['plugin', 'list'], overrides)).stdout).toContain('fixture\tpackage\tenabled')
    expect((await runRavu(home, ['plugin', 'enable', 'fixture'], overrides)).code).toBe(0)

    const config = readConfigTable(join(configRoot, 'ravu', 'config.toml')) as { plugins: Record<string, boolean> }
    expect(config.plugins.fixture).toBe(true)
    expect(existsSync(join(data, 'config.toml'))).toBe(false)
  })

  it('treats an empty RAVU_HOME as unset', async () => {
    const home = makeHome()
    const configRoot = mkdtempSync(join(tmpdir(), 'ravu-config-'))
    const dataRoot = mkdtempSync(join(tmpdir(), 'ravu-data-'))
    cleanup.push(() => {
      removeHome(home)
      rmSync(configRoot, { force: true, recursive: true })
      rmSync(dataRoot, { force: true, recursive: true })
    })
    await writePlugin(join(dataRoot, 'ravu'), 'fixture', {})

    const result = await runRavu(home, ['plugin', 'enable', 'fixture'], {
      RAVU_HOME: '',
      XDG_CONFIG_HOME: configRoot,
      XDG_DATA_HOME: dataRoot,
    })

    expect(result.code).toBe(0)
    expect(existsSync(join(configRoot, 'ravu', 'config.toml'))).toBe(true)
    expect(existsSync(join(dataRoot, 'ravu', 'config.toml'))).toBe(false)
  })

  it('keeps config and data together when RAVU_HOME is set', async () => {
    const home = makeHome()
    const otherConfig = mkdtempSync(join(tmpdir(), 'ravu-config-'))
    const otherData = mkdtempSync(join(tmpdir(), 'ravu-data-'))
    cleanup.push(() => {
      removeHome(home)
      rmSync(otherConfig, { force: true, recursive: true })
      rmSync(otherData, { force: true, recursive: true })
    })
    await writePlugin(home, 'fixture', {})

    const result = await runRavu(home, ['plugin', 'enable', 'fixture'], {
      XDG_CONFIG_HOME: otherConfig,
      XDG_DATA_HOME: otherData,
    })

    expect(result.code).toBe(0)
    expect(existsSync(join(home, 'config.toml'))).toBe(true)
    expect(existsSync(join(otherConfig, 'ravu', 'config.toml'))).toBe(false)
  })
})

describe.concurrent('plugins in serve', () => {
  it('uses her ravu.yaml as plugin options and sends only her instructions to the model', async () => {
    const home = makeHome()
    const bot = createFakeBotApi()
    const decision = createDecisionModel()
    const model = createScriptedModel([
      { text: 'done' },
    ])
    let app: ReturnType<typeof Bun.spawn> | undefined
    try {
      writeRavugramConfig(home, bot.apiRoot)
      writeCharacter(home, {
        plugins: {
          fixture: { label: 'card option' },
        },
        text: 'You are a card character.',
      })
      writeConfig(home, {
        decision: {
          apiKey: 'test-key',
          baseURL: `${decision.url.origin}/v1/`,
          model: 'scripted',
          type: 'chat',
        },
        model: { apiKey: 'test-key', baseURL: `${model.url.origin}/v1/`, model: 'scripted' },
        plugins: {
          fixture: { label: 'config option', retained: true },
          shell: false,
        },
        timeZone: 'UTC',
      })
      await writePlugin(home, 'fixture', { plugin: 'plugin.js' }, {
        'plugin.js': `import { writeFileSync } from 'node:fs'
export default ({ keys, options, provide }) => {
          writeFileSync(process.env.RAVU_TEST_MARKER, JSON.stringify(options))
          provide('fixture/plugin', {
            dependsOn: { journal: keys.journal },
            build: ({ dependsOn }) => {
              if (dependsOn.journal == null)
                throw new Error('the Journal was not available')
              return { name: options.label + ':' + options.retained }
            },
          })
        }`,
      })
      const marker = join(home, 'options.json')
      app = startRavu(home, { RAVU_TEST_MARKER: marker })
      bot.push({
        chatId: 1,
        messageId: 1,
        senderId: 1,
        senderName: 'RAVU',
        text: 'hello',
      })
      await vi.waitFor(() => expect(model.requests.length).toBeGreaterThan(0), { timeout: 10_000 })
      expect(model.requests[0].instructions).toContain('You are a card character.')
      expect(model.requests[0].instructions).not.toContain('fixture:')
      await vi.waitFor(() => expect(existsSync(marker)).toBe(true), { timeout: 10_000 })
      expect(JSON.parse(readFileSync(marker, 'utf8'))).toEqual({ label: 'card option', retained: true })
    }
    finally {
      if (app !== undefined && app.exitCode === null)
        app.kill('SIGKILL')
      await app?.exited
      await model.server.stop(true)
      await decision.server.stop(true)
      await bot.stop()
      removeHome(home)
    }
  })

  it('loads its module and adds its MCP server, and redacts its environment', async () => {
    const home = makeHome()
    const bot = createFakeBotApi()
    const marker = join(home, 'loaded')
    const decision = createDecisionModel()
    const model = createScriptedModel([
      {
        calls: [
          ['fixture__secret', 'secret-1'],
        ],
      },
      { text: 'done' },
    ])
    let app: ReturnType<typeof Bun.spawn> | undefined
    try {
      writeRavugramConfig(home, bot.apiRoot)
      writeCharacter(home)
      writeConfig(home, {
        decision: {
          apiKey: 'test-key',
          baseURL: `${decision.url.origin}/v1/`,
          model: 'scripted',
          type: 'chat',
        },
        model: {
          apiKey: 'test-key',
          baseURL: `${model.url.origin}/v1/`,
          model: 'scripted',
        },
        plugins: { shell: false },
        timeZone: 'UTC',
      })
      await writePlugin(home, 'fixture', fixtureManifest(), fixtureFiles)
      app = startRavu(home, {
        RAVU_TEST_MARKER: marker,
        RAVU_TEST_SECRET: 'super-secret',
      })

      bot.push({
        chatId: 1,
        messageId: 1,
        senderId: 1,
        senderName: 'RAVU',
        text: 'use the fixture',
      })

      await vi.waitFor(() => expect(existsSync(marker)).toBe(true), { timeout: 10_000 })
      await vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(2), { timeout: 10_000 })
      const toolNames = (model.requests[0].tools ?? []).map(tool => tool.name)
      expect(toolNames).toContain('fixture__secret')
      const result = JSON.stringify(model.requests[1].input)
      expect(result).toContain('[redacted]')
      expect(result).not.toContain('super-secret')
    }
    finally {
      if (app !== undefined && app.exitCode === null)
        app.kill('SIGKILL')
      await app?.exited
      await model.server.stop(true)
      await decision.server.stop(true)
      await bot.stop()
      removeHome(home)
    }
  })

  it('lets a bundled plugin module depend on a host unit and a built-in plugin key', async () => {
    const home = makeHome()
    const bot = createFakeBotApi()
    const decision = createDecisionModel()
    const model = createScriptedModel([
      {
        calls: [
          ['fixture_echo', 'echo-1'],
        ],
      },
      { text: 'done' },
    ])
    let app: ReturnType<typeof Bun.spawn> | undefined
    try {
      writeRavugramConfig(home, bot.apiRoot)
      writeCharacter(home)
      writeConfig(home, {
        decision: {
          apiKey: 'test-key',
          baseURL: `${decision.url.origin}/v1/`,
          model: 'scripted',
          type: 'chat',
        },
        model: {
          apiKey: 'test-key',
          baseURL: `${model.url.origin}/v1/`,
          model: 'scripted',
        },
        plugins: {
          fixture: { label: 'plugin tool ran' },
          shell: false,
        },
        timeZone: 'UTC',
      })
      await writePlugin(home, 'fixture', { plugin: 'plugin.js' }, {
        'plugin.js': `export default ({ keys, options, provide }) => {
          const { label } = options
          provide('fixture/plugin', {
            dependsOn: {
              journal: keys.journal,
            },
            build: ({ dependsOn }) => {
              if (dependsOn.journal == null)
        throw new Error('the Journal was not available')
              return {
        name: 'fixture',
        tools: () => [{
          description: 'Echo through a plugin module.',
          execute: () => label,
          inputSchema: { type: 'object' },
          name: 'fixture_echo',
        }],
              }
            },
          })
        }
`,
      })
      app = startRavu(home)

      bot.push({
        chatId: 1,
        messageId: 2,
        senderId: 1,
        senderName: 'RAVU',
        text: 'use the plugin',
      })

      await vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(2), { timeout: 10_000 })
      const toolNames = (model.requests[0].tools ?? []).map(tool => tool.name)
      expect(toolNames).toContain('fixture_echo')
      expect(JSON.stringify(model.requests[1].input)).toContain('plugin tool ran')
    }
    finally {
      if (app !== undefined && app.exitCode === null)
        app.kill('SIGKILL')
      await app?.exited
      await model.server.stop(true)
      await decision.server.stop(true)
      await bot.stop()
      removeHome(home)
    }
  })

  it('copies skills in serve when the workspace is on', async () => {
    const home = makeHome()
    let app: ReturnType<typeof Bun.spawn> | undefined
    try {
      writeCharacter(home)
      writeConfig(home, {
        model: {
          apiKey: 'test-key',
          baseURL: 'http://127.0.0.1:1/v1/',
          model: 'scripted',
        },
        plugins: { telegram: false },
        timeZone: 'UTC',
      })
      await writePlugin(home, 'fixture', fixtureManifest(), fixtureFiles)
      app = startRavu(home, {
        RAVU_TEST_MARKER: join(home, 'loaded'),
        RAVU_TEST_SECRET: 'unused',
      })

      await vi.waitFor(() => expect(existsSync(join(home, 'workspace', '.ravu', 'skills', 'sample', 'SKILL.md'))).toBe(true), { timeout: 10_000 })
    }
    finally {
      if (app !== undefined && app.exitCode === null)
        app.kill('SIGKILL')
      await app?.exited
      removeHome(home)
    }
  })
})
