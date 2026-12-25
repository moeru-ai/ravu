import { stderr } from 'node:process'

import { McpServer } from '@modelcontextprotocol/server'
import { parseSkill } from '@ravu/core'
import { registerEvents, serveMcp } from '@ravu/mcp-events'

import skill from './skill.md' with { type: 'text' }

import { readRavuchatConfig } from './config'
import { openDatabase } from './database'
import { createInbox } from './inbox'
import { createMessaging } from './messaging'
import { createPlatform } from './platform'
import { createPlatforms } from './platforms'
import { registerTools } from './tools'

export interface RavuchatOptions {
  host?: string
  port?: number
  readOnly?: boolean
  transport?: 'http' | 'stdio'
}

const instructions = parseSkill(skill, 'ravuchat').body

export const startRavuchat = async (options: RavuchatOptions = {}): Promise<void> => {
  const { config, databasePath, dataDirectory, keys } = readRavuchatConfig()
  const { platforms, reports } = createPlatforms(Object.keys(config.platforms), keys)
  for (const report of reports)
    stderr.write(`ravuchat: ${report}\n`)
  if (platforms.length === 0)
    stderr.write('ravuchat: no platform is running\n')

  const db = openDatabase(databasePath)
  const inbox = createInbox(db, config.platforms)
  const platform = await createPlatform({
    access: config.platforms,
    db,
    inbox,
    platforms,
  })

  const createServer = (): McpServer => {
    const server = new McpServer(
      { name: 'ravuchat', version: '0.0.0' },
      {
        capabilities: { tools: {} },
        instructions,
      },
    )
    registerTools(server, {
      access: config.platforms,
      config,
      dataDirectory,
      inbox,
      messaging: createMessaging(platforms.map(platform => platform.adapter), { timeoutMs: config.sendTimeoutMs }),
    }, options.readOnly === true)
    registerEvents(server.server, {
      events: [
        {
          check: ({ cursor }) => inbox.checkEvents(cursor),
          description: 'A direct message, or a mention in a channel.',
          name: 'message',
        },
      ],
    })
    return server
  }

  await serveMcp({
    close: async () => {
      await platform.close()
      db.close()
    },
    createServer,
    host: options.host,
    name: 'ravuchat',
    port: options.port,
    transport: options.transport ?? 'stdio',
  })

  for (const forwarder of platform.forwarders)
    stderr.write(`ravuchat: forwarding ${forwarder.name} events to ${forwarder.url}\n`)

  platform.start()
}
