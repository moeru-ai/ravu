import { stderr } from 'node:process'

import { McpServer } from '@modelcontextprotocol/server'
import { errorMessageFrom } from '@moeru/std/error'
import { registerEvents, serveMcp } from '@ravu/mcp-events'
import { Bot } from 'grammy'

import skill from './skill.md' with { type: 'text' }

import { readRavugramConfig } from './config'
import { createMedia } from './media'
import { createSpeech } from './send'
import { createRavugramStore } from './store'
import { registerTools } from './tools'
import { runUpdates } from './updates'

export interface RavugramOptions {
  /** When set, `send` takes `file://` URLs only for files directly in this directory. */
  fileRoot?: string
  host?: string
  ownerId?: number
  port?: number
  readOnly?: boolean
  token?: string
  transport?: 'http' | 'stdio'
}

const instructions = skill.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n)*/, '')

export const startRavugram = async (options: RavugramOptions = {}): Promise<void> => {
  const { config, databasePath, token } = readRavugramConfig({
    ...(options.ownerId !== undefined && { ownerId: options.ownerId }),
    ...(options.token !== undefined && { token: options.token }),
  })
  if (token === undefined || token === '')
    throw new Error('ravugram needs a bot token: pass --token, set TELEGRAM_BOT_TOKEN, or put it in ravugram/secrets.env')
  const store = createRavugramStore({
    chatIdleCloseMs: config.chatIdleCloseMs,
    databasePath,
    ownerUserId: config.ownerUserId,
    quietWindowCapMs: config.quietWindowCapMs,
    quietWindowMs: config.quietWindowMs,
  })
  const bot = new Bot(token, {
    client: { apiRoot: config.apiRoot },
  })
  const speech = createSpeech({
    api: bot.api,
    config,
    fileRoot: options.fileRoot,
    store,
  })
  const media = createMedia({
    api: bot.api,
    apiRoot: config.apiRoot,
    store,
    token,
  })

  const createServer = (): McpServer => {
    const server = new McpServer(
      { name: 'ravugram', version: '0.0.0' },
      {
        capabilities: { tools: {} },
        instructions,
      },
    )
    registerTools(server, {
      api: bot.api,
      config,
      media,
      speech,
      store,
    }, options.readOnly === true)
    registerEvents(server.server, {
      events: [
        {
          check: ({ cursor }) => store.events.checkEvents(cursor, 'message'),
          description: 'A message in a private chat or an allowed group, or a ping in a group.',
          name: 'message',
        },
        {
          check: ({ cursor }) => store.events.checkEvents(cursor, 'preview'),
          description: 'A message in a followed group that does not ping you.',
          name: 'preview',
        },
      ],
      pollMs: config.pollIntervalMs,
    })
    return server
  }

  const close = await serveMcp({
    close: () => store.close(),
    createServer,
    host: options.host,
    name: 'ravugram',
    port: options.port,
    transport: options.transport ?? 'stdio',
  })

  void runUpdates({
    api: bot.api,
    config,
    media,
    store,
  }).catch((error: unknown) => {
    stderr.write(`ravugram: getUpdates stopped: ${errorMessageFrom(error)}\n`)
    void close(1)
  })
}
