import process from 'node:process'

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { expect, inject, it, vi } from 'vitest'

import { createFakeBotApi } from '../../../services/ravugram/test/helpers'
import { makeHome, removeHome, writeCharacter, writeConfig, writeRavugramConfig } from './helpers'
import { createDecisionModel, createScriptedModel } from './model'

it('runs plugin list and serve as a compiled binary without bun on PATH', async () => {
  const home = makeHome()
  const binary = inject('ravuBinary')
  const decision = createDecisionModel()
  const model = createScriptedModel([
    {
      calls: [
        [
          'exec_command',
          'exec-1',
          JSON.stringify({ cmd: 'printf compiled' }),
        ],
      ],
    },
    {
      calls: [
        [
          'exec_command',
          'exec-2',
          JSON.stringify({ cmd: 'sleep 0.5; printf finished', yield_time_ms: 100 }),
        ],
      ],
    },
    { text: 'done' },
    { text: 'read it' },
  ])
  const bot = createFakeBotApi()
  let app: ReturnType<typeof Bun.spawn> | undefined
  try {
    const path = [
      dirname(Bun.which('bash')!),
      dirname(Bun.which('git')!),
      dirname(Bun.which('rg') ?? Bun.which('bash')!),
      '/usr/bin',
      '/bin',
    ].filter((directory, index, all) => all.indexOf(directory) === index).join(':')

    writeCharacter(home)
    writeRavugramConfig(home, bot.apiRoot)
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
        headers: { 'x-provider-session': 'ravu' },
        model: 'scripted',
      },
      plugins: { guard: false },
      timeZone: 'UTC',
    })

    const listed = Bun.spawn([binary, 'plugin', 'list'], {
      env: { ...process.env, PATH: path, RAVU_HOME: home },
      stderr: 'pipe',
      stdout: 'pipe',
    })
    const stdout = await new Response(listed.stdout).text()
    expect(await listed.exited).toBe(0)
    expect(stdout).toContain('shell\tbuilt-in\tenabled')

    app = Bun.spawn([binary, 'serve'], {
      env: {
        ...process.env,
        PATH: path,
        RAVU_HOME: home,
        TELEGRAM_BOT_TOKEN: 'test-token',
      },
      stderr: 'inherit',
      stdin: 'pipe',
      stdout: 'pipe',
    })
    bot.push({
      chatId: 1,
      messageId: 1,
      senderId: 1,
      senderName: 'RAVU',
      text: 'run a command',
    })

    await vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(2), { timeout: 20_000 })
    expect(model.requestHeaders[0].get('x-provider-session')).toBe('ravu')
    const result = JSON.stringify(model.requests[1].input)
    expect(result).toContain('compiled')
    expect(result).toContain('[exit code: 0]')

    await vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(4), { timeout: 20_000 })
    const woken = JSON.stringify(model.requests[3].input)
    expect(woken).toContain('[session ended]')
    expect(woken).toContain('finished')
    expect(woken).toContain('A skill is a set of instructions in a `SKILL.md` file.')
    expect(woken).toContain('- delegate: ')
    expect(readFileSync(join(home, 'workspace', '.ravu', 'skills', 'delegate', 'SKILL.md'), 'utf8')).toContain('acpx <worker> sessions ensure')
    expect(existsSync(join(home, 'workspace', '.ravu', 'skills', 'skill-creator', 'scripts', 'quick_validate.py'))).toBe(true)

    app.kill('SIGTERM')
    expect(await app.exited).toBe(0)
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

it('adds a packed plugin to a running compiled serve', async () => {
  const home = makeHome()
  const binary = inject('ravuBinary')
  const source = mkdtempSync(join(tmpdir(), 'ravu-binary-plugin-'))
  const tarballs = join(home, 'tarballs')
  const decision = createDecisionModel()
  const model = createScriptedModel([
    {
      calls: [
        ['idle', 'idle-1'],
      ],
    },
    {
      calls: [
        ['idle', 'idle-2'],
      ],
    },
  ])
  const bot = createFakeBotApi()
  let app: ReturnType<typeof Bun.spawn> | undefined
  try {
    mkdirSync(tarballs, { recursive: true })
    writeFileSync(join(source, 'package.json'), JSON.stringify({
      dependencies: { '@xsai/text': '1.0.0-beta.14' },
      name: 'ravu-binary-plugin',
      ravu: { plugin: 'plugin.js' },
      type: 'module',
      version: '1.0.0',
    }))
    writeFileSync(join(source, 'plugin.js'), `import { appendFileSync } from 'node:fs'
import { tool } from '@xsai/text'

export default ({ provide }) => {
  provide('binary/plugin', {
    dependsOn: {},
    build: () => ({
      name: 'binary',
      setup: () => appendFileSync(process.env.RAVU_BINARY_MARKER, 'setup\\n'),
      tools: () => [
        tool({
          description: 'A packed plugin tool.',
          execute: () => 'binary tool ran',
          inputSchema: { type: 'object' },
          name: 'binary_tool',
        }),
      ],
    }),
  })
}
`)
    const pack = Bun.spawn([
      'bun',
      'pm',
      'pack',
      '--destination',
      tarballs,
    ], {
      cwd: source,
      stderr: 'inherit',
      stdout: 'inherit',
    })
    expect(await pack.exited).toBe(0)
    const tarball = join(tarballs, 'ravu-binary-plugin-1.0.0.tgz')

    const path = [
      dirname(Bun.which('bash')!),
      dirname(Bun.which('git')!),
      dirname(Bun.which('rg') ?? Bun.which('bash')!),
      '/usr/bin',
      '/bin',
    ].filter((directory, index, all) => all.indexOf(directory) === index).join(':')
    const env = {
      ...process.env,
      BUN_INSTALL_CACHE_DIR: join(home, 'cache'),
      PATH: path,
      RAVU_BINARY_MARKER: join(home, 'binary-marker'),
      RAVU_HOME: home,
      TELEGRAM_BOT_TOKEN: 'test-token',
      TMPDIR: home,
    }

    writeCharacter(home)
    writeRavugramConfig(home, bot.apiRoot)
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
      plugins: { guard: false, shell: false },
      timeZone: 'UTC',
    })

    app = Bun.spawn([binary, 'serve'], {
      env,
      stderr: 'inherit',
      stdin: 'pipe',
      stdout: 'pipe',
    })
    bot.push({
      chatId: 1,
      messageId: 1,
      senderId: 1,
      senderName: 'RAVU',
      text: 'first',
    })
    await vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(1), { timeout: 20_000 })

    const added = Bun.spawn([
      binary,
      'plugin',
      'add',
      `file:${tarball}`,
    ], {
      env,
      stderr: 'pipe',
      stdout: 'pipe',
    })
    const [stdout, stderr] = await Promise.all([
      new Response(added.stdout).text(),
      new Response(added.stderr).text(),
    ])
    expect(await added.exited, `${stdout}\n${stderr}`).toBe(0)
    await vi.waitFor(() => expect(existsSync(join(home, 'binary-marker'))).toBe(true), { timeout: 20_000 })

    bot.push({
      chatId: 1,
      messageId: 2,
      senderId: 1,
      senderName: 'RAVU',
      text: 'second',
    })
    await vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(2), { timeout: 20_000 })
    const toolNames = (model.requests[1].tools ?? []).map(tool => tool.name)
    expect(toolNames).toContain('binary_tool')

    app.kill('SIGTERM')
    expect(await app.exited).toBe(0)
  }
  finally {
    if (app !== undefined && app.exitCode === null)
      app.kill('SIGKILL')
    await app?.exited
    await model.server.stop(true)
    await decision.server.stop(true)
    await bot.stop()
    rmSync(source, { force: true, recursive: true })
    removeHome(home)
  }
})
