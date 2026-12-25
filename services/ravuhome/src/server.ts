import type { RavuhomeClient } from './client'
import type { RavuhomeConfig } from './config'
import type { RavuhomeStore } from './store'

import { stderr } from 'node:process'

import { McpServer } from '@modelcontextprotocol/server'
import { errorMessageFrom } from '@moeru/std/error'
import { parseSkill } from '@ravu/core'
import { registerEvents, serveMcp } from '@ravu/mcp-events'

import skill from './skill.md' with { type: 'text' }

import { createRavuhomeClient } from './client'
import { readRavuhomeConfig } from './config'
import { createRavuhomeStore } from './store'
import { registerTools } from './tools'
import { createHomeWatcher } from './watcher'

export interface RavuhomeOptions {
  host?: string
  port?: number
  readOnly?: boolean
  transport?: 'http' | 'stdio'
}

const instructions = parseSkill(skill, 'ravuhome').body

export const createRavuhomeServer = ({
  client,
  config,
  readOnly = false,
  store,
}: {
  client: RavuhomeClient
  config: RavuhomeConfig
  readOnly?: boolean
  store: RavuhomeStore
}): McpServer => {
  const server = new McpServer(
    { name: 'ravuhome', version: '0.0.0' },
    {
      capabilities: { tools: {} },
      instructions,
    },
  )
  registerTools(server, client, config, readOnly)
  registerEvents(server.server, {
    events: [
      {
        check: ({ cursor }) => store.checkEvents(cursor),
        description: 'A watched Home Assistant entity changed state.',
        name: 'home',
      },
    ],
  })
  return server
}

export const startRavuhome = async (options: RavuhomeOptions = {}): Promise<void> => {
  const { config, databasePath, token } = readRavuhomeConfig()
  const client = createRavuhomeClient({
    baseUrl: config.url,
    requestTimeoutMs: config.requestTimeoutMs,
    token,
  })
  const store = createRavuhomeStore(databasePath)
  const watcher = createHomeWatcher({
    config,
    store,
    token,
  })
  watcher.start()
  try {
    await serveMcp({
      close: async () => {
        watcher.stop()
        store.close()
      },
      createServer: () => createRavuhomeServer({
        client,
        config,
        readOnly: options.readOnly === true,
        store,
      }),
      host: options.host,
      name: 'ravuhome',
      port: options.port,
      transport: options.transport ?? 'stdio',
    })
  }
  catch (error) {
    stderr.write(`ravuhome: ${errorMessageFrom(error)}\n`)
    watcher.stop()
    store.close()
    throw error
  }
}
