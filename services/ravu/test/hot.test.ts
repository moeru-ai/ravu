import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, it, vi } from 'vitest'

import { createFakeBotApi } from '../../../services/ravugram/test/helpers'
import { makeHome, removeHome, runRavu, startRavu, writeCharacter, writeConfig, writeRavugramConfig } from './helpers'
import { createDecisionModel, createScriptedModel } from './model'

const writeSource = (): string => {
  const source = mkdtempSync(join(tmpdir(), 'ravu-hot-source-'))
  mkdirSync(source, { recursive: true })
  writeFileSync(join(source, 'package.json'), JSON.stringify({
    name: 'hot-plugin',
    ravu: { plugin: 'plugin.js' },
    type: 'module',
    version: '1.0.0',
  }))
  writeFileSync(join(source, 'plugin.js'), `import { appendFileSync } from 'node:fs'

export default ({ provide }) => {
  provide('hot/plugin', {
    dependsOn: {},
    build: () => ({
      name: 'hot',
      setup: () => {
        appendFileSync(process.env.RAVU_HOT_MARKER, 'setup\\n')
        return () => appendFileSync(process.env.RAVU_HOT_MARKER, 'cleanup\\n')
      },
      tools: () => [
        {
          description: 'A plugin added while she ran.',
          execute: () => 'hot tool ran',
          inputSchema: { type: 'object' },
          name: 'hot_tool',
        },
      ],
    }),
  })
}
`)
  return source
}

it.concurrent('adds a plugin to a running serve, ignores an identical index write, and asks for a restart to upgrade', async () => {
  const home = makeHome()
  const source = writeSource()
  const marker = join(home, 'hot-marker')
  const bot = createFakeBotApi()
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
      plugins: { workspace: false },
      timeZone: 'UTC',
    })
    app = startRavu(home, { RAVU_HOT_MARKER: marker })

    bot.push({
      chatId: 1,
      messageId: 1,
      senderId: 1,
      senderName: 'RAVU',
      text: 'first',
    })
    await vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(1), { timeout: 10_000 })

    const plugins = join(home, 'plugins')
    const installing = Bun.spawn(['bun', 'add', `file:${source}`], { cwd: plugins, stderr: 'ignore', stdout: 'ignore' })
    expect(await installing.exited).toBe(0)
    writeFileSync(join(plugins, 'dist', 'mid-install'), '')
    await Bun.sleep(500)

    const added = await runRavu(home, ['plugin', 'add', `file:${source}`])
    expect(added.code).toBe(0)
    await vi.waitFor(() => expect(existsSync(marker)).toBe(true), { timeout: 10_000 })

    bot.push({
      chatId: 1,
      messageId: 2,
      senderId: 1,
      senderName: 'RAVU',
      text: 'second',
    })
    await vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(2), { timeout: 10_000 })
    const toolNames = (model.requests[1].tools ?? []).map(tool => tool.name)
    expect(toolNames).toContain('hot_tool')

    const index = join(home, 'plugins', 'dist', 'index.json')
    writeFileSync(index, readFileSync(index, 'utf8'))

    const manifest = join(source, 'package.json')
    writeFileSync(manifest, readFileSync(manifest, 'utf8').replace('1.0.0', '2.0.0'))
    expect((await runRavu(home, ['plugin', 'add', `file:${source}`])).code).toBe(0)
    await vi.waitFor(() => expect(readFileSync(join(home, 'serve.log'), 'utf8')).toContain('restart RAVU to use the new version of \'hot-plugin\''), { timeout: 10_000 })
    expect(readFileSync(marker, 'utf8').trim().split('\n')).toEqual(['setup'])
    expect(model.requests).toHaveLength(2)
  }
  finally {
    if (app !== undefined && app.exitCode === null) {
      app.kill('SIGTERM')
      await app.exited
    }
    await model.server.stop(true)
    await decision.server.stop(true)
    await bot.stop()
    removeHome(home)
    rmSync(source, { force: true, recursive: true })
  }
})

it.concurrent('connects an MCP server added on disk and drops its tools when it leaves', async () => {
  const home = makeHome()
  const marker = join(home, 'mcp-marker')
  const bot = createFakeBotApi()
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
    {
      calls: [
        ['idle', 'idle-3'],
      ],
    },
  ])
  const fixture = join(import.meta.dirname, '../../../packages/core/test/mcp/fixtures/fake-mcp-server.ts')
  const base = {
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
    plugins: { workspace: false },
    timeZone: 'UTC',
  }
  let app: ReturnType<typeof Bun.spawn> | undefined
  try {
    writeRavugramConfig(home, bot.apiRoot)
    writeCharacter(home)
    writeConfig(home, base)
    app = startRavu(home)

    bot.push({
      chatId: 1,
      messageId: 1,
      senderId: 1,
      senderName: 'RAVU',
      text: 'first',
    })
    await vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(1), { timeout: 10_000 })

    writeConfig(home, {
      ...base,
      mcpServers: {
        world: {
          args: [fixture],
          command: process.execPath,
          env: {
            FAKE_MARKER: marker,
            FAKE_TOOLS: JSON.stringify([
              { name: 'echo', result: 'pong' },
            ]),
          },
        },
      },
    })
    await Bun.sleep(1_000)

    bot.push({
      chatId: 1,
      messageId: 2,
      senderId: 1,
      senderName: 'RAVU',
      text: 'second',
    })
    await vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(2), { timeout: 10_000 })
    let toolNames = (model.requests[1].tools ?? []).map(tool => tool.name)
    expect(toolNames).toContain('world__echo')

    writeConfig(home, base)
    await Bun.sleep(1_000)

    bot.push({
      chatId: 1,
      messageId: 3,
      senderId: 1,
      senderName: 'RAVU',
      text: 'third',
    })
    await vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(3), { timeout: 10_000 })
    toolNames = (model.requests[2].tools ?? []).map(tool => tool.name)
    expect(toolNames).not.toContain('world__echo')
  }
  finally {
    if (app !== undefined && app.exitCode === null) {
      app.kill('SIGTERM')
      await app.exited
    }
    await model.server.stop(true)
    await decision.server.stop(true)
    await bot.stop()
    removeHome(home)
  }
})

it.concurrent('adds and removes a built-in plugin while she runs', async () => {
  const home = makeHome()
  const bot = createFakeBotApi()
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
    {
      calls: [
        ['idle', 'idle-3'],
      ],
    },
  ])
  const base = {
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
    plugins: { wakes: false, workspace: false },
    timeZone: 'UTC',
  }
  let app: ReturnType<typeof Bun.spawn> | undefined
  try {
    writeRavugramConfig(home, bot.apiRoot)
    writeCharacter(home)
    writeConfig(home, base)
    app = startRavu(home)

    bot.push({
      chatId: 1,
      messageId: 1,
      senderId: 1,
      senderName: 'RAVU',
      text: 'first',
    })
    await vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(1), { timeout: 10_000 })
    expect((model.requests[0].tools ?? []).map(tool => tool.name)).not.toContain('wake_create')

    writeConfig(home, {
      ...base,
      plugins: { workspace: false },
    })
    await Bun.sleep(1_000)

    bot.push({
      chatId: 1,
      messageId: 2,
      senderId: 1,
      senderName: 'RAVU',
      text: 'second',
    })
    await vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(2), { timeout: 10_000 })
    expect((model.requests[1].tools ?? []).map(tool => tool.name)).toContain('wake_create')

    writeConfig(home, base)
    await Bun.sleep(1_000)

    bot.push({
      chatId: 1,
      messageId: 3,
      senderId: 1,
      senderName: 'RAVU',
      text: 'third',
    })
    await vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(3), { timeout: 10_000 })
    expect((model.requests[2].tools ?? []).map(tool => tool.name)).not.toContain('wake_create')
  }
  finally {
    if (app !== undefined && app.exitCode === null) {
      app.kill('SIGTERM')
      await app.exited
    }
    await model.server.stop(true)
    await decision.server.stop(true)
    await bot.stop()
    removeHome(home)
  }
})
