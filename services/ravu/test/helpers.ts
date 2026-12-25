import type { PluginManifest } from '../src/plugins'

import process from 'node:process'

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createMemoryIo } from '@moeru/cliff/testing'
import { stringify } from 'smol-toml'

import { bundleInstalledPlugin } from '../src/plugins/commands'

export const cliEntry = join(import.meta.dirname, '../src/cli.ts')

export const makeHome = (): string => {
  process.env.RAVU_TEST_MODEL_KEY ??= 'test-key'
  return mkdtempSync(join(tmpdir(), 'ravu-test-'))
}

export const removeHome = (home: string): void => {
  rmSync(home, { force: true, recursive: true })
}

export const fakeExecutable = (path: string, body: string): void => {
  writeFileSync(path, `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
}

interface TestModel {
  api?: 'chat' | 'codex' | 'messages' | 'responses'
  apiKey?: string
  baseURL?: string
  contextWindow?: number
  headers?: Record<string, string>
  model: string
  type?: string
}

export const writeConfig = (home: string, config: Record<string, unknown>): void => {
  const providers: Record<string, unknown> = {}
  const reference = (value: unknown): Record<string, unknown> => {
    const model = value as TestModel
    if (model.api === 'codex')
      return { model: model.model, model_provider: 'codex' }
    const name = `test-${Object.keys(providers).length + 1}`
    providers[name] = {
      base_url: model.baseURL,
      env_key: /^\$\{(.+)\}$/.exec(model.apiKey ?? '')?.[1] ?? 'RAVU_TEST_MODEL_KEY',
      ...(model.headers !== undefined && { http_headers: model.headers }),
      ...(model.api !== undefined && model.api !== 'responses' && { wire_api: model.api }),
    }
    return {
      model: model.model,
      model_provider: name,
      ...(model.type !== undefined && { type: model.type }),
    }
  }
  const { decision, fallbackModels, mcpServers, model, timeZone, ...rest } = config
  const main = model as TestModel | undefined
  const file = {
    ...rest,
    plugins: {
      shell: { backend: 'local' },
      ...(rest.plugins as Record<string, unknown> | undefined),
    },
    ...(decision !== undefined && {
      decision: reference(decision),
    }),
    ...(fallbackModels !== undefined && {
      fallback_models: (fallbackModels as unknown[]).map(reference),
    }),
    ...(mcpServers !== undefined && { mcp_servers: mcpServers }),
    ...(main !== undefined && {
      ...reference(main),
      ...(main.contextWindow !== undefined && { context_window: main.contextWindow }),
    }),
    ...(timeZone !== undefined && { time_zone: timeZone }),
    ...(Object.keys(providers).length > 0 && { model_providers: providers }),
  }
  const path = join(home, 'config.toml')
  const current = existsSync(path)
    ? Bun.TOML.parse(readFileSync(path, 'utf8')) as { character?: unknown }
    : {}
  const character = config.character ?? current.character
  writeFileSync(path, stringify({
    ...file,
    ...(character !== undefined && { character }),
  }))
}

export const characterFolder = (home: string, name = 'test'): string =>
  join(home, 'characters', '.agents', 'skills', name)

export const writeCharacter = (home: string, options: { plugins?: Record<string, Record<string, unknown>>, text?: string } = {}): void => {
  const name = 'test'
  const folder = characterFolder(home, name)
  mkdirSync(join(folder, 'agents'), { recursive: true })
  writeFileSync(join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: A test character.\n---\n\n${options.text ?? 'You are a test character.'}\n`)
  if (options.plugins !== undefined)
    writeFileSync(join(folder, 'agents', 'ravu.yaml'), Bun.YAML.stringify(options.plugins))
  const path = join(home, 'config.toml')
  const current = existsSync(path)
    ? Bun.TOML.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    : {}
  writeFileSync(path, stringify({ ...current, character: name }))
}

export const writeRavugramConfig = (home: string, apiRoot: string): void => {
  const directory = join(home, 'ravugram')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'config.toml'), stringify({
    api_root: apiRoot,
    owner_user_id: 1,
    poll_interval_ms: 20,
    quiet_window_cap_ms: 5000,
    quiet_window_ms: 20,
    send_timeout_ms: 5000,
  }))
}

export const writePlugin = async (home: string, name: string, manifest: PluginManifest, files: Record<string, string> = {}): Promise<string> => {
  const dir = join(home, 'plugins', 'node_modules', name)
  mkdirSync(dir, { recursive: true })
  const packageJson = JSON.stringify({
    name,
    ravu: manifest,
    type: 'module',
    version: '1.0.0',
  }, null, 2)
  writeFileSync(join(dir, 'package.json'), `${packageJson}\n`)
  const installed = join(home, 'plugins', 'package.json')
  const dependencies = existsSync(installed)
    ? (JSON.parse(readFileSync(installed, 'utf8')) as { dependencies?: Record<string, string> }).dependencies ?? {}
    : {}
  writeFileSync(installed, JSON.stringify({
    dependencies: { ...dependencies, [name]: '1.0.0' },
    private: true,
  }))
  for (const [path, content] of Object.entries(files)) {
    const file = join(dir, path)
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, content)
  }
  await bundleInstalledPlugin(home, name)
  return dir
}

export const codexFetch = join(import.meta.dirname, 'fixtures/codex-fetch.ts')

export const runRavu = async (home: string, args: string[], overrides: Record<string, string | undefined> = {}, preload?: string): Promise<{ code: number, stderr: string, stdout: string }> => {
  const temporary = join(home, 'tmp')
  mkdirSync(temporary, { recursive: true })
  const env: Record<string, string | undefined> = {
    ...process.env,
    BUN_INSTALL_CACHE_DIR: join(home, 'cache'),
    RAVU_HOME: home,
    TMPDIR: temporary,
    ...overrides,
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined)
      delete env[key]
  }
  const child = Bun.spawn([
    process.execPath,
    ...(preload === undefined
      ? []
      : ['--preload', preload]),
    cliEntry,
    ...args,
  ], {
    env,
    stderr: 'pipe',
    stdout: 'pipe',
  })
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  return { code: await child.exited, stderr, stdout }
}

export const executeRavu = async (home: string, args: string[]): Promise<{ code: number, stderr: string, stdout: string }> => {
  const previous = process.env.RAVU_HOME
  process.env.RAVU_HOME = home
  const io = createMemoryIo()
  try {
    const { cli } = await import('../src/cli')
    const code = await cli.execute(args, io)
    return {
      code,
      stderr: io.stderr.text(),
      stdout: io.stdout.text(),
    }
  }
  finally {
    if (previous === undefined)
      delete process.env.RAVU_HOME
    else
      process.env.RAVU_HOME = previous
  }
}

export const startRavu = (home: string, env: Record<string, string> = {}): ReturnType<typeof Bun.spawn> =>
  Bun.spawn(['bun', cliEntry, 'serve'], {
    env: {
      ...process.env,
      RAVU_HOME: home,
      TELEGRAM_BOT_TOKEN: 'test-token',
      ...env,
    },
    stderr: Bun.file(join(home, 'serve.log')),
    stdin: 'pipe',
    stdout: 'pipe',
  })
