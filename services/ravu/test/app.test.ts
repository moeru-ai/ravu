import type { Reply } from './model'

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { attachmentRef, attachmentsDirectory, createAttachmentStore } from '@ravu/core'
import { createSqliteJournal } from '@ravu/journal/sqlite'
import { afterAll, describe, expect, it, vi } from 'vitest'

import { createFakeBotApi } from '../../../services/ravugram/test/helpers'
import { runningPid } from '../src/service/pid'
import { characterFolder, makeHome, removeHome, runRavu, startRavu, writeCharacter, writeConfig, writePlugin, writeRavugramConfig } from './helpers'
import { createDecisionModel, createScriptedModel } from './model'

describe.concurrent('the whole host', () => {
  const apps: ReturnType<typeof Bun.spawn>[] = []

  afterAll(async () => {
    await Promise.all(apps.map(async (app) => {
      if (app.exitCode === null)
        app.kill('SIGKILL')
      await app.exited
    }))
    apps.length = 0
  })

  it('reaches her once across a SIGKILL, and her send reaches the Bot API once', async () => {
    const home = makeHome()
    const bot = createFakeBotApi()
    const never = Promise.withResolvers<Reply>()
    const decision = createDecisionModel()
    const model = createScriptedModel([
      {
        calls: [
          [
            'telegram__open',
            'open-1',
            JSON.stringify({ chat_id: 1 }),
          ],
        ],
      },
      {
        calls: [
          [
            'telegram__send',
            'send-1',
            JSON.stringify({ text: 'got it' }),
          ],
        ],
      },
      async () => never.promise,
    ])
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

      const startApp = (): ReturnType<typeof Bun.spawn> => {
        const app = startRavu(home)
        apps.push(app)
        return app
      }

      mkdirSync(join(characterFolder(home), 'references', 'from-card'), { recursive: true })
      writeFileSync(join(characterFolder(home), 'references', 'from-card', 'SKILL.md'), '---\nname: from-card\ndescription: From her card.\n---\n')

      const first = startApp()
      bot.push({
        chatId: 1,
        messageId: 840,
        senderId: 1,
        senderName: 'RAVU',
        text: 'hello host',
      })
      await vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(1), { timeout: 30_000 })
      expect(JSON.stringify(model.requests[0].input)).toContain('hello host')
      expect(existsSync(join(home, 'workspace', 'skills', 'from-card', 'SKILL.md'))).toBe(true)
      const toolNames = (model.requests[0].tools ?? []).map(tool => tool.name)
      expect(toolNames).toContain('telegram__send')
      await vi.waitFor(() => expect(bot.sent).toHaveLength(1), { timeout: 30_000 })
      expect(bot.sent[0]).toMatchObject({ chat_id: 1, text: 'got it' })
      expect(decision.requests).toHaveLength(1)
      expect(JSON.stringify(decision.requests[0])).toContain('friendly teasing do not count.')

      first.kill('SIGKILL')
      await first.exited
      const before = model.requests.length

      model.setScript([
        { text: 'done' },
      ])
      const restarted = startApp()
      await vi.waitFor(() => expect(model.requests.length).toBeGreaterThan(before), { timeout: 30_000 })
      expect(JSON.stringify(model.requests.at(-1)!.input).match(/chat=1 #840/g)).toHaveLength(1)
      expect(bot.sent).toHaveLength(1)

      restarted.kill('SIGKILL')
      await restarted.exited

      const journal = createSqliteJournal({
        path: join(home, 'ravu.db'),
      })
      const entries = await journal.query() as unknown as { data: unknown, kind: string }[]
      await journal.close()
      const events = entries.filter(entry => entry.kind === 'event' && JSON.stringify(entry.data).includes('hello host'))
      expect(events).toHaveLength(1)
      expect(events[0].data).toMatchObject({
        capability: 'telegram',
        eventId: '1',
        eventName: 'message',
        text: '[notification] chat=1 #840 "RAVU" user=1 owner: hello host',
      })
    }
    finally {
      await model.server.stop(true)
      await decision.server.stop(true)
      await bot.stop()
      removeHome(home)
    }
  })

  it('answers on a fallback model when the main one refuses the key, and status names it', async () => {
    const home = makeHome()
    const bot = createFakeBotApi()
    const broken = createScriptedModel(Array.from({ length: 20 }, () => ({ failure: 401 })))
    const model = createScriptedModel([
      {
        calls: [
          [
            'telegram__send',
            'send-1',
            JSON.stringify({ chat_id: 1, text: 'still here' }),
          ],
        ],
      },
      { text: 'done' },
    ])
    let app: ReturnType<typeof Bun.spawn> | undefined
    try {
      writeRavugramConfig(home, bot.apiRoot)
      writeCharacter(home)
      writeConfig(home, {
        fallbackModels: [
          {
            apiKey: 'test-key',
            baseURL: `${model.url.origin}/v1/`,
            model: 'scripted',
          },
        ],
        model: {
          apiKey: 'broken-key',
          baseURL: `${broken.url.origin}/v1/`,
          model: 'broken',
        },
        plugins: { shell: false },
        timeZone: 'UTC',
      })

      app = startRavu(home)
      apps.push(app)
      bot.push({
        chatId: 1,
        messageId: 1,
        senderId: 1,
        senderName: 'RAVU',
        text: 'are you there',
      })

      await vi.waitFor(() => expect(bot.sent).toHaveLength(1), { timeout: 30_000 })
      expect(bot.sent[0]).toMatchObject({ chat_id: 1, text: 'still here' })
      expect(broken.requests.length).toBeGreaterThanOrEqual(1)

      const log = Bun.file(join(home, 'serve.log'))
      await vi.waitFor(async () => expect(await log.text()).toContain('[ravu/model] broken failed (HTTP 401:'), { timeout: 30_000 })

      const status = await runRavu(home, ['status'])
      expect(status.code).toBe(0)
      expect(status.stdout).toContain('FALLBACK: broken failed (HTTP 401: {"error":{"message":"down"}}); answering on scripted')
    }
    finally {
      if (app !== undefined && app.exitCode === null)
        app.kill('SIGKILL')
      await app?.exited
      await broken.server.stop(true)
      await model.server.stop(true)
      await bot.stop()
      removeHome(home)
    }
  })

  it.skipIf(Bun.which('bwrap') === null)('appends context after the events delivered in the same step, in plugin name order', async () => {
    const home = makeHome()
    const bot = createFakeBotApi()
    const decision = createDecisionModel({
      'broken promise': 0.1,
      'help': 0.1,
      'kindness': 0.1,
      'shared fun': 0.1,
      'slight': 0.9,
    })
    const model = createScriptedModel([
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
        plugins: { 'memory-baseline': false },
        timeZone: 'UTC',
      })
      await writePlugin(home, 'recall-test', { plugin: 'provider.js' }, {
        'provider.js': `export default ({ provide }) => provide({ key: '@ravu/plugin-memory/provider' }, {
  build: () => ({
    ingest: async () => {},
    ingestedThrough: async () => 0,
    search: async () => [{ type: 'derived', sourceIds: [], text: 'The kettle remembers.' }],
  }),
  dependsOn: {},
})
`,
      })
      mkdirSync(join(home, 'workspace'), { recursive: true })
      writeFileSync(join(home, 'workspace', 'MEMORY.md'), 'The kettle is blue.')

      app = startRavu(home)
      bot.push({
        chatId: 1,
        messageId: 1,
        senderId: 1,
        senderName: 'RAVU',
        text: 'order please',
      })

      await vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(1), { timeout: 30_000 })
      const messages = model.requests[0].input.map(message => typeof message.content === 'string'
        ? message.content
        : '')
      const event = messages.findIndex(content => content.includes('order please'))
      const memory = messages.findIndex(content => content.includes('<system note="memory">'))
      const feelings = messages.findIndex(content => content.includes('<system note="feelings">'))
      expect(event).toBeGreaterThanOrEqual(0)
      const recall = messages.findIndex(content => content.startsWith('<context source="ravu/recall">'))
      expect(feelings).toBeGreaterThan(event)
      expect(memory).toBeGreaterThan(feelings)
      expect(recall).toBeGreaterThan(memory)
      expect(messages[memory]).toContain('MEMORY.md in your workspace is always shown to you.')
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

  it('extends every request byte for byte across a restart and a hot add of a plugin with no tools', async () => {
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
      {
        calls: [
          ['idle', 'idle-4'],
        ],
      },
      {
        calls: [
          ['idle', 'idle-5'],
        ],
      },
    ])
    const marker = join(home, 'context-marker')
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
      app = startRavu(home, { RAVU_CONTEXT_MARKER: marker })

      bot.push({
        chatId: 1,
        messageId: 1,
        senderId: 1,
        senderName: 'RAVU',
        text: 'first',
      })
      await vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(1), { timeout: 30_000 })
      app.kill('SIGKILL')
      await app.exited

      app = startRavu(home, { RAVU_CONTEXT_MARKER: marker })
      bot.push({
        chatId: 1,
        messageId: 2,
        senderId: 1,
        senderName: 'RAVU',
        text: 'second',
      })
      await vi.waitFor(() => expect(model.requests.length).toBeGreaterThanOrEqual(2), { timeout: 30_000 })
      expect(model.requests[1].tools).toEqual(model.requests[0].tools)
      expect(model.requests[1].input.slice(0, model.requests[0].input.length)).toEqual(model.requests[0].input)

      await writePlugin(home, 'context-only', { plugin: 'plugin.js' }, {
        'plugin.js': `import { appendFileSync } from 'node:fs'

export default ({ provide }) => {
  provide('context-only/plugin', {
    dependsOn: {},
    build: () => ({
      context: () => 'A quiet fact.',
      name: 'context-only',
      setup: () => appendFileSync(process.env.RAVU_CONTEXT_MARKER, 'setup\\n'),
    }),
  })
}
`,
      })
      await vi.waitFor(() => expect(existsSync(marker)).toBe(true), { timeout: 30_000 })

      bot.push({
        chatId: 1,
        messageId: 3,
        senderId: 1,
        senderName: 'RAVU',
        text: 'third',
      })
      await vi.waitFor(() => expect(JSON.stringify(model.requests.at(-1)!.input)).toContain('A quiet fact.'), { timeout: 30_000 })
      const at = model.requests.findIndex(request => JSON.stringify(request.input).includes('A quiet fact.'))
      expect(at).toBeGreaterThanOrEqual(2)
      expect(model.requests[at].tools).toEqual(model.requests[at - 1].tools)
      expect(model.requests[at].input.slice(0, model.requests[at - 1].input.length)).toEqual(model.requests[at - 1].input)
      expect(model.requests[at].input.slice(model.requests[at - 1].input.length)).toContainEqual({
        content: '<context source="context-only">\nA quiet fact.\n</context>',
        role: 'user',
        type: 'message',
      })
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

  it('sends an attachment:<id> through telegram__send and no file outside the attachments', async () => {
    const home = makeHome()
    const bot = createFakeBotApi()
    const decision = createDecisionModel()
    const bytes = new TextEncoder().encode('OggS voice')
    const attachment = createAttachmentStore(attachmentsDirectory(home)).put(bytes, 'audio/ogg')
    const outside = join(home, 'outside.txt')
    writeFileSync(outside, 'not an attachment')
    const model = createScriptedModel([
      {
        calls: [
          [
            'telegram__send',
            'send-outside',
            JSON.stringify({
              chat_id: 1,
              text: pathToFileURL(outside).href,
            }),
          ],
          [
            'telegram__send',
            'send-voice',
            JSON.stringify({
              chat_id: 1,
              text: attachmentRef(attachment.id),
            }),
          ],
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

      app = startRavu(home)
      apps.push(app)
      bot.push({
        chatId: 1,
        messageId: 1,
        senderId: 1,
        senderName: 'RAVU',
        text: 'say something',
      })

      await vi.waitFor(() => expect(bot.voiceFiles).toHaveLength(1), { timeout: 30_000 })
      expect(bot.methods).toContain('sendVoice')
      expect(new Uint8Array(bot.voiceFiles[0].bytes)).toEqual(bytes)
      expect(bot.methods).not.toContain('sendDocument')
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

  it('stops cleanly on SIGTERM', async () => {
    const home = makeHome()
    try {
      writeCharacter(home)
      writeConfig(home, {
        model: {
          apiKey: 'test-key',
          baseURL: 'http://127.0.0.1:1/v1/',
          model: 'scripted',
        },
        plugins: { shell: false, telegram: false },
        timeZone: 'UTC',
      })
      const app = startRavu(home)
      apps.push(app)

      await vi.waitFor(() => expect(runningPid(home)).toBe(app.pid), { timeout: 30_000 })
      app.kill('SIGTERM')
      expect(await app.exited).toBe(0)
    }
    finally {
      removeHome(home)
    }
  })
})
